//! Spotify: 曲の検索（Web API）と、公式の再生プログラム Soloist の起動。
//! prototype/shorts/spotify_source.py の移植。再生の操作は画面側（ui/js/spotify.js）が WebSocket で行う。
//!
//! - 設定はリポジトリ直下の .env。そろっていなければ Spotify は使わず、YouTube だけで鳴らす。
//! - 検索は再生する曲を1曲ずつ行い、保存するのは URI と長さだけ。
//! - 検索結果の中身はコンソールやログに出さない（docs/decisions.md 2026-12-11）。
//! - プレイリストの書き出し（利用者のアカウントに書き込む）は spotify/export.rs。
mod export;

use crate::db::{err, now, Db, Res, Song};
use crate::pick::{match_key, names_of};
use fancy_regex::Regex;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const DEVICE_NAME: &str = "RythLAB";
const MARKET: &str = "JP";
const MATCH_VERSION: i64 = 2; // 曲の照合の仕方を変えたら上げる（調べ済みの曲も調べ直す）
const PAIR_TIMEOUT: u64 = 180;
const KEYS: [&str; 4] = ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "SPOTIFY_SOLOIST_KEY", "SOLOIST_PATH"];

/// 同じ音源を指す副題。これ以外の副題（Remix など）が違えば別の曲とみなす
static SAME_VERSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*(?:-\s*original(?: mix)?|[(（\[]original(?: mix)?[)）\]])\s*$").unwrap()
});

#[derive(Default)]
struct Session {
    token: String,
    token_expire: i64,
    blocked_until: i64, // 回数制限がかかったら、この時刻まで検索しない
    user_token: String, // 書き出し用（利用者としてログインした分）
    user_expire: i64,
}

pub struct Spotify {
    env: HashMap<String, String>,
    http: reqwest::Client,
    session: Mutex<Session>,
    process: tokio::sync::Mutex<Option<Child>>,
    exporting: tokio::sync::Mutex<()>,
}

fn load_env(path: &Path) -> HashMap<String, String> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut env: HashMap<String, String> = text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.trim().to_string(), v.trim().trim_matches(['"', '\'']).to_string()))
        .collect();
    if let (Some(p), Some(dir)) = (env.get("SOLOIST_PATH").filter(|p| !p.is_empty()).cloned(), path.parent()) {
        env.insert("SOLOIST_PATH".into(), dir.join(p).to_string_lossy().into()); // 相対パスは .env のあるフォルダから
    }
    env
}

/// ログイン情報が入るので、リポジトリの外に置く（試作と同じ場所）
fn data_dir() -> PathBuf {
    let var = |name: &str| PathBuf::from(std::env::var_os(name).unwrap_or_default());
    let base = if cfg!(target_os = "macos") { var("HOME").join("Library").join("Application Support") } else { var("LOCALAPPDATA") };
    base.join("RythLAB").join("soloist")
}

/// 客演の表記。Spotify は曲名に (feat. X) を付けるが、曲データではアーティスト欄にあることが多い
static FEATURING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*(?:[(（\[]\s*(?:feat\.?|ft\.)[^)）\]]*[)）\]]|\s(?:-\s*)?(?:feat\.|ft\.)\s[^(（\[]*?(?=\s*(?:$|[(（\[]|-\s)))").unwrap()
});

fn without_version(title: &str) -> String {
    let title = FEATURING.replace_all(title, "");
    match_key(&SAME_VERSION.replace(&title, ""))
}

/// 検索結果（順位順）から、曲名が同じでアーティストが重なる曲を選ぶ。
/// 違う曲を流すより YouTube に回すほうがよいので、曲名は完全一致にする。
fn pick_track<'a>(items: &'a [Value], title: &str, artist: &str) -> Option<&'a Value> {
    let want = without_version(title);
    let names: Vec<String> = names_of(artist).iter().map(|n| match_key(n)).collect();
    let long = |s: &str| s.chars().count() >= 4;
    items.iter().find(|item| {
        item["is_playable"] != Value::Bool(false)
            && without_version(item["name"].as_str().unwrap_or("")) == want
            && item["artists"].as_array().into_iter().flatten().any(|a| {
                let found = match_key(a["name"].as_str().unwrap_or(""));
                names.iter().any(|n| *n == found || (long(n) && found.contains(n.as_str())) || (long(&found) && n.contains(&found)))
            })
    })
}

impl Spotify {
    pub fn new(env_path: &Path, http: reqwest::Client) -> Self {
        Spotify { env: load_env(env_path), http, session: Default::default(), process: Default::default(), exporting: Default::default() }
    }

    fn env(&self, key: &str) -> &str {
        self.env.get(key).map(String::as_str).unwrap_or("")
    }

    /// Spotify を使えない理由。使えるなら None。
    pub fn unavailable_reason(&self) -> Option<String> {
        let missing: Vec<&str> = KEYS.into_iter().filter(|k| self.env(k).is_empty()).collect();
        if !missing.is_empty() {
            return Some(format!(".env に {} がありません", missing.join(", ")));
        }
        (!Path::new(self.env("SOLOIST_PATH")).is_file()).then(|| "SOLOIST_PATH の場所に Soloist がありません".into())
    }

    // ---- 曲の検索 ----

    /// 曲の (URI, 長さ)。Spotify に無いときと、今は調べられないときは None。
    pub async fn find(&self, db: &Db, song: &Song) -> Option<(String, f64)> {
        if self.unavailable_reason().is_some() {
            return None;
        }
        self.lookup(db, song).await.unwrap_or_else(|e| {
            eprintln!("Spotify の検索に失敗: {e}"); // 検索結果の中身は含まれない
            None
        })
    }

    /// find と同じだが、「無い」(Ok(None)) と「今は調べられない」(Err) を分ける。Soloist が無くても使える。
    async fn lookup(&self, db: &Db, song: &Song) -> Res<Option<(String, f64)>> {
        if db.no_spotify(&song.key) {
            return Ok(None);
        }
        if let Some(known) = db.spotify(&song.key, MATCH_VERSION) {
            return Ok(known);
        }
        if now() < self.session.lock().unwrap().blocked_until {
            return Err("回数制限中です".into());
        }
        let hit = self.search(song).await?;
        let _ = db.save_spotify(&song.key, hit.as_ref(), MATCH_VERSION);
        Ok(hit)
    }

    async fn search(&self, song: &Song) -> Res<Option<(String, f64)>> {
        let name = names_of(&song.artist).remove(0);
        // 絞り込み検索で見つからなければ、ふつうの検索でもう一度
        for query in [format!("track:{} artist:{name}", song.title), format!("{} {name}", song.title)] {
            let query: String = query.chars().take(250).collect();
            let found = self.api(&[("q", query.as_str()), ("type", "track"), ("market", MARKET), ("limit", "10")]).await?;
            let items = found["tracks"]["items"].as_array().ok_or("応答の形が違います")?;
            if let Some(hit) = pick_track(items, &song.title, &song.artist) {
                let uri = hit["uri"].as_str().ok_or("応答の形が違います")?;
                return Ok(Some((uri.into(), hit["duration_ms"].as_f64().unwrap_or(0.0) / 1000.0)));
            }
        }
        Ok(None)
    }

    async fn api(&self, params: &[(&str, &str)]) -> Res<Value> {
        let token = self.access_token().await?;
        let res = self
            .http
            .get("https://api.spotify.com/v1/search")
            .query(params)
            .bearer_auth(token)
            .header("Accept-Language", "ja")
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| "通信できません")?;
        let status = res.status().as_u16();
        if status == 200 {
            return res.json().await.map_err(|_| "応答を読めません".into());
        }
        let wait = res.headers().get("Retry-After").and_then(|v| v.to_str().ok()?.parse::<i64>().ok()).unwrap_or(60);
        let body = if status == 429 { res.text().await.unwrap_or_default() } else { String::new() };
        let mut s = self.session.lock().unwrap();
        if status == 401 {
            s.token_expire = 0;
        }
        if status == 429 {
            // 利用枠切れは、アプリを起動し直すまで検索しない
            s.blocked_until = if body.contains("QUOTA_EXCEEDED") { i64::MAX } else { now() + wait };
        }
        Err(format!("HTTP {status}"))
    }

    async fn access_token(&self) -> Res<String> {
        {
            let s = self.session.lock().unwrap();
            if now() < s.token_expire {
                return Ok(s.token.clone());
            }
        }
        let res = self
            .http
            .post("https://accounts.spotify.com/api/token")
            .basic_auth(self.env("SPOTIFY_CLIENT_ID"), Some(self.env("SPOTIFY_CLIENT_SECRET")))
            .form(&[("grant_type", "client_credentials")])
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| "ログインの通信ができません")?;
        if !res.status().is_success() {
            return Err(format!("検索用のキーが使えません（HTTP {}）", res.status().as_u16()));
        }
        let j: Value = res.json().await.map_err(|_| "ログインの応答を読めません")?;
        let token = j["access_token"].as_str().ok_or("ログインの応答を読めません")?.to_string();
        let mut s = self.session.lock().unwrap();
        s.token = token.clone();
        s.token_expire = now() + j["expires_in"].as_i64().unwrap_or(3600) - 60;
        Ok(token)
    }

    // ---- 再生プログラム (Soloist) ----

    fn command(&self, args: &[&str]) -> Command {
        let mut c = Command::new(self.env("SOLOIST_PATH"));
        c.args(["--device-name", DEVICE_NAME, "--api-key", self.env("SPOTIFY_SOLOIST_KEY"), "--data-dir"])
            .arg(data_dir())
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000); // 黒い画面を出さない
        }
        c
    }

    /// Soloist を（止まっていれば）起動して、操作用の WebSocket の URL を返す。
    pub async fn player_url(&self) -> Res<String> {
        if let Some(reason) = self.unavailable_reason() {
            return Err(reason);
        }
        let mut process = self.process.lock().await;
        let port_file = data_dir().join("ws.port"); // Soloist が、空いていたポート番号をここに書く
        let running = matches!(process.as_mut().map(Child::try_wait), Some(Ok(None)));
        if !running {
            std::fs::create_dir_all(data_dir()).map_err(err)?;
            let _ = std::fs::remove_file(&port_file);
            let child = self.command(&["--ws", "127.0.0.1:0"]).spawn().map_err(|e| format!("Soloist を起動できません: {e}"))?;
            *process = Some(child);
        }
        for _ in 0..100 {
            if let Some(Ok(Some(status))) = process.as_mut().map(Child::try_wait) {
                return Err(match status.code() {
                    Some(1) => "Soloist を起動できません（別の Soloist が動いていないか確認してください）".into(),
                    Some(10) => "Soloist の期限が切れました。新しい版を入れ直してください".into(),
                    code => format!("Soloist が終了しました（コード {code:?}）"),
                });
            }
            if let Some(port) = std::fs::read_to_string(&port_file).ok().and_then(|s| s.trim().parse::<u16>().ok()) {
                return Ok(format!("ws://127.0.0.1:{port}"));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Err("Soloist の操作用ポートが開きません".into())
    }

    /// 初回のログイン。Spotify アプリの再生先の一覧から DEVICE_NAME を選ぶと終わる。
    pub async fn pair(&self) -> Res<()> {
        if let Some(reason) = self.unavailable_reason() {
            return Err(reason);
        }
        let mut process = self.process.lock().await;
        if let Some(mut old) = process.take() {
            let _ = old.kill();
            let _ = old.wait();
        }
        std::fs::create_dir_all(data_dir()).map_err(err)?;
        let mut child = self.command(&["--pair"]).spawn().map_err(|e| format!("Soloist を起動できません: {e}"))?;
        for _ in 0..PAIR_TIMEOUT * 2 {
            match child.try_wait() {
                Ok(Some(s)) if s.success() => return Ok(()),
                Ok(Some(s)) => return Err(format!("ログインできませんでした（コード {:?}）", s.code())),
                _ => tokio::time::sleep(Duration::from_millis(500)).await,
            }
        }
        let _ = child.kill();
        Err(format!("{PAIR_TIMEOUT} 秒たってもログインされませんでした"))
    }

    /// アプリを閉じるときに Soloist も終わらせる。
    pub fn close(&self) {
        if let Ok(mut p) = self.process.try_lock() {
            if let Some(mut child) = p.take() {
                let _ = child.kill();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 曲名が同じでアーティストが重なる曲だけ選ぶ() {
        let t = |uri: &str, name: &str, artist: &str| json!({"uri": uri, "name": name, "artists": [{"name": artist}]});
        let items = [t("1", "Song (Remix)", "Foo"), t("2", "Song", "Other"), t("3", "Song - Original Mix", "FOO"), t("4", "Song", "Foo")];
        assert_eq!(pick_track(&items, "Song", "Foo feat. Bar").unwrap()["uri"], "3");
        assert!(pick_track(&items, "Song", "Baz").is_none());
        let blocked = json!({"uri": "5", "name": "Song", "is_playable": false, "artists": [{"name": "Foo"}]});
        assert!(pick_track(&[blocked], "Song", "Foo").is_none());
    }

    #[test]
    fn 客演の表記の違いは同じ曲とみなす() {
        for name in ["Song (feat. Bar)", "Song [ft. Bar]", "Song feat. Bar", "Song - feat. Bar", "Song (feat. Bar) - Original Mix"] {
            assert_eq!(without_version(name), "song", "{name}");
        }
        assert_eq!(without_version("Song feat. Bar (Foo Remix)"), without_version("Song (Foo Remix)"));
        assert_ne!(without_version("Song (feat. Bar) [Remix]"), "song");
    }
}
