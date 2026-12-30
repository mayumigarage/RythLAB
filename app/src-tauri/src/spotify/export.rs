//! いいね・プレイリストを、利用者の Spotify の非公開プレイリストに書き出す。
//!
//! - 再生や検索と違い、利用者としてのログイン（OAuth の PKCE）が要る。初回だけブラウザで許可する。
//! - 開発者ダッシュボードのアプリの Redirect URIs に REDIRECT_EXAMPLE の登録が要る（ポートは毎回違ってよい）。
//! - 更新用のトークンはリポジトリの外に保存する。約180日で切れるので、切れたらもう一度ログインする。
use super::{data_dir, Spotify};
use crate::db::{err, now, Db, Res, Song};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Method, Url};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const SCOPES: &str = "playlist-modify-private playlist-read-private";
const REDIRECT_EXAMPLE: &str = "http://127.0.0.1:8888/callback";
const LOGIN_TIMEOUT: u64 = 180;
const BATCH: usize = 100; // 1回の命令で入れられる曲数
const MAX_WAIT: i64 = 60; // 回数制限の待ち時間がこれより長ければ、やめる

fn token_file() -> PathBuf {
    data_dir().with_file_name("spotify_token.json")
}

fn random() -> Res<String> {
    let mut bytes = [0u8; 48];
    getrandom::fill(&mut bytes).map_err(err)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// ブラウザから戻ってきた要求の1行目を読む。自分が始めたログインの戻りでなければ None。
fn callback(request: &str, state: &str) -> Option<Res<String>> {
    let target = request.split_whitespace().nth(1)?;
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    let get = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if url.path() != "/callback" || get("state").as_deref() != Some(state) {
        return None;
    }
    Some(get("code").ok_or_else(|| format!("許可されませんでした（{}）", get("error").unwrap_or_default())))
}

impl Spotify {
    /// scope（'likes' かプレイリストの id）の曲を書き出す。
    /// 返すのは {url, count, updated, missing: Spotify に無かった曲}。
    pub async fn export(
        &self,
        db: &Db,
        scope: &str,
        name: &str,
        songs: &[Song],
        open: impl Fn(&str) -> Res<()>,
        progress: impl Fn(String),
    ) -> Res<Value> {
        let _running = self.exporting.try_lock().map_err(|_| "ほかの書き出しが終わってから、もう一度押してください")?;
        if self.env("SPOTIFY_CLIENT_ID").is_empty() || self.env("SPOTIFY_CLIENT_SECRET").is_empty() {
            return Err(".env に SPOTIFY_CLIENT_ID と SPOTIFY_CLIENT_SECRET が要ります".into());
        }
        // 曲を調べるのは時間がかかるので、ログインを先に済ませる
        self.user_token(&open, &progress).await?;

        let (mut uris, mut missing, mut seen) = (vec![], vec![], HashSet::new());
        for (i, song) in songs.iter().enumerate() {
            progress(format!("Spotify で曲を探しています {} / {}", i + 1, songs.len()));
            match self.lookup_patiently(db, song).await? {
                Some(uri) => {
                    if seen.insert(uri.clone()) {
                        uris.push(uri);
                    }
                }
                None => missing.push(song.clone()),
            }
        }
        if uris.is_empty() {
            return Err("Spotify にある曲が1つもありません".into());
        }

        progress("プレイリストに入れています".into());
        self.user_token(&open, &progress).await?; // 探している間に期限が切れていたら更新する
        let existing = match db.spotify_export(scope) {
            Some(id) if self.owns(&id).await? => Some(id),
            _ => None,
        };
        let updated = existing.is_some();
        let id = match existing {
            Some(id) => {
                self.user_api(Method::PUT, &format!("playlists/{id}"), Some(json!({"name": name}))).await?;
                id
            }
            None => {
                let body = json!({"name": name, "public": false, "description": "RythLAB から書き出し"});
                let made = self.user_api(Method::POST, "me/playlists", Some(body)).await?;
                let id = made["id"].as_str().ok_or("応答の形が違います")?.to_string();
                db.set_spotify_export(scope, &id)?; // 曲を入れる途中で失敗しても、次は同じ所に入れる
                id
            }
        };
        for (i, batch) in uris.chunks(BATCH).enumerate() {
            // 最初の1回は置き換え（前の中身を消す）、残りは後ろに足す
            let method = if i == 0 { Method::PUT } else { Method::POST };
            self.user_api(method, &format!("playlists/{id}/items"), Some(json!({"uris": batch}))).await?;
        }
        Ok(json!({"url": format!("https://open.spotify.com/playlist/{id}"), "count": uris.len(), "updated": updated, "missing": missing}))
    }

    /// 曲の URI。短い回数制限なら待って続ける。調べた分は保存されるので、途中でやめても次は早い。
    async fn lookup_patiently(&self, db: &Db, song: &Song) -> Res<Option<String>> {
        let mut tries = 0;
        loop {
            match self.lookup(db, song).await {
                Ok(hit) => return Ok(hit.map(|h| h.0)),
                Err(e) => {
                    let wait = self.session.lock().unwrap().blocked_until.saturating_sub(now());
                    if tries >= 3 || !(1..=MAX_WAIT).contains(&wait) {
                        return Err(format!("曲を調べられませんでした（{e}）。時間をおいてもう一度押すと、続きから調べます"));
                    }
                    tries += 1;
                    tokio::time::sleep(Duration::from_secs(wait as u64)).await;
                }
            }
        }
    }

    /// 前に書き出したプレイリストが、まだ自分の一覧にあるか（Spotify で消したら作り直す）。
    async fn owns(&self, id: &str) -> Res<bool> {
        for page in 0.. {
            let found = self.user_api(Method::GET, &format!("me/playlists?limit=50&offset={}", page * 50), None).await?;
            let items = found["items"].as_array().ok_or("応答の形が違います")?;
            if items.iter().any(|p| p["id"].as_str() == Some(id)) {
                return Ok(true);
            }
            if found["next"].is_null() {
                break;
            }
        }
        Ok(false)
    }

    async fn user_api(&self, method: Method, path: &str, body: Option<Value>) -> Res<Value> {
        for attempt in 0.. {
            let token = self.session.lock().unwrap().user_token.clone();
            let mut req = self
                .http
                .request(method.clone(), format!("https://api.spotify.com/v1/{path}"))
                .bearer_auth(token)
                .timeout(Duration::from_secs(30));
            if let Some(body) = &body {
                req = req.json(body);
            }
            let res = req.send().await.map_err(|_| "Spotify と通信できません")?;
            let status = res.status().as_u16();
            if res.status().is_success() {
                return Ok(res.json().await.unwrap_or(Value::Null)); // 中身の無い応答もある
            }
            if status == 429 && attempt < 3 {
                let wait = res.headers().get("Retry-After").and_then(|v| v.to_str().ok()?.parse::<i64>().ok()).unwrap_or(5);
                if wait <= MAX_WAIT {
                    tokio::time::sleep(Duration::from_secs(wait.max(1) as u64)).await;
                    continue;
                }
            }
            if status == 401 {
                self.session.lock().unwrap().user_expire = 0;
            }
            return Err(match status {
                403 => "Spotify に断られました。ログインしたアカウントが、開発者ダッシュボードのアプリの持ち主か User Management に登録した人か確認してください".into(),
                _ => format!("Spotify の操作に失敗しました（HTTP {status}）"),
            });
        }
        unreachable!()
    }

    /// 利用者のトークンを使える状態にする。保存した更新用トークンが無いか切れていたら、ブラウザでログインする。
    async fn user_token(&self, open: &impl Fn(&str) -> Res<()>, progress: &impl Fn(String)) -> Res<()> {
        if now() < self.session.lock().unwrap().user_expire {
            return Ok(());
        }
        let saved: Option<String> = std::fs::read_to_string(token_file())
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v["refresh_token"].as_str().map(String::from));
        if let Some(refresh) = saved {
            if self.token(&[("grant_type", "refresh_token"), ("refresh_token", &refresh)]).await? {
                return Ok(());
            }
            let _ = std::fs::remove_file(token_file());
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(err)?;
        let redirect = format!("http://127.0.0.1:{}/callback", listener.local_addr().map_err(err)?.port());
        let (verifier, state) = (random()?, random()?);
        let url = Url::parse_with_params(
            "https://accounts.spotify.com/authorize",
            &[
                ("client_id", self.env("SPOTIFY_CLIENT_ID")),
                ("response_type", "code"),
                ("redirect_uri", &redirect),
                ("scope", SCOPES),
                ("state", &state),
                ("code_challenge_method", "S256"),
                ("code_challenge", &challenge(&verifier)),
            ],
        )
        .map_err(err)?;
        progress("ブラウザで Spotify へのアクセスを許可してください".into());
        open(url.as_str())?;
        let code = tokio::time::timeout(Duration::from_secs(LOGIN_TIMEOUT), wait_for_code(&listener, &state)).await.map_err(|_| {
            format!("ログインされませんでした。ブラウザに「redirect_uri」のエラーが出た場合は、開発者ダッシュボードのアプリの Redirect URIs に {REDIRECT_EXAMPLE} を登録してください")
        })??;
        let form = [("grant_type", "authorization_code"), ("code", &code), ("redirect_uri", &redirect), ("code_verifier", &verifier)];
        if !self.token(&form).await? {
            return Err("ログインできませんでした。もう一度押してください".into());
        }
        Ok(())
    }

    /// トークンを受け取って保存する。渡した許可が無効（期限切れ・取り消し）なら false。
    async fn token(&self, form: &[(&str, &str)]) -> Res<bool> {
        let mut form = form.to_vec();
        form.push(("client_id", self.env("SPOTIFY_CLIENT_ID")));
        let res = self
            .http
            .post("https://accounts.spotify.com/api/token")
            .form(&form)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| "ログインの通信ができません")?;
        let status = res.status().as_u16();
        let j: Value = res.json().await.unwrap_or(Value::Null);
        if j["error"] == "invalid_grant" {
            return Ok(false);
        }
        let Some(access) = j["access_token"].as_str() else { return Err(format!("ログインできません（HTTP {status}）")) };
        if let Some(refresh) = j["refresh_token"].as_str() {
            let file = token_file();
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir).map_err(err)?;
            }
            std::fs::write(file, json!({"refresh_token": refresh}).to_string()).map_err(err)?;
        }
        let mut s = self.session.lock().unwrap();
        s.user_token = access.to_string();
        s.user_expire = now() + j["expires_in"].as_i64().unwrap_or(3600) - 60;
        Ok(true)
    }
}

/// 戻りの要求が来るまで待つ。ほかの要求（favicon など）は読み飛ばす。
async fn wait_for_code(listener: &TcpListener, state: &str) -> Res<String> {
    loop {
        let (mut socket, _) = listener.accept().await.map_err(err)?;
        let mut buf = [0u8; 4096];
        // 何も送ってこない接続（ブラウザの先読み）で止まらないようにする
        let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(5), socket.read(&mut buf)).await else { continue };
        let found = callback(&String::from_utf8_lossy(&buf[..n]), state);
        let (status, text) = match &found {
            Some(Ok(_)) => ("200 OK", "許可しました。この画面を閉じて、RythLAB に戻ってください。"),
            Some(Err(_)) => ("200 OK", "許可されませんでした。"),
            None => ("404 Not Found", ""),
        };
        let body = format!("<!doctype html><meta charset=\"utf-8\"><title>RythLAB</title><p>{text}</p>");
        let head = format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        let _ = socket.write_all((head + &body).as_bytes()).await;
        if let Some(result) = found {
            return result;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 自分が始めたログインの戻りだけ受け取る() {
        assert_eq!(callback("GET /callback?code=abc&state=s HTTP/1.1", "s"), Some(Ok("abc".into())));
        assert!(callback("GET /callback?error=access_denied&state=s HTTP/1.1", "s").unwrap().is_err());
        assert_eq!(callback("GET /callback?code=abc&state=other HTTP/1.1", "s"), None);
        assert_eq!(callback("GET /favicon.ico HTTP/1.1", "s"), None);
    }

    #[test]
    fn pkceの確認値() {
        // RFC 7636 付録 B の例
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }
}
