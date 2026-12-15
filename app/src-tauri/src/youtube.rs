//! yt-dlp で曲の動画を探し、音声URLを取る。
use crate::db::{err, now, Db, Res, Song, Video};
use crate::pick::{self, Entry, PICK_VERSION};
use serde_json::Value;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;

const SEARCH_COUNT: usize = 10; // 検索結果の上位何件から選ぶか
const TRY_VIDEOS: usize = 3; // 選んだ動画が非公開などのとき、候補を何件まで試すか
const HEAD_SKIP: f64 = 0.10; // heatmap の冒頭・末尾は偏って山になるので外す（2026-12-10 決定）
const TAIL_SKIP: f64 = 0.05;
const PEAK_GAP: f64 = 15.0; // 山どうしをこの秒数以上離す
const MAX_PEAKS: usize = 3;
const URL_MARGIN: i64 = 600; // 音声URLの失効までこの秒数を切ったら取り直す
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
// Mac の WebView は webm より AAC (m4a) のほうが確実に鳴らせる
const AUDIO_FORMAT: &str = if cfg!(target_os = "macos") { "bestaudio[ext=m4a]/bestaudio" } else { "bestaudio" };

#[derive(Clone)]
pub struct Stream {
    pub url: String,
    pub headers: Vec<(String, String)>,
    expire: i64,
}

pub struct YouTube {
    streams: Mutex<HashMap<String, Stream>>,
    busy: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>, // 同じ曲を同時に調べない
    slots: tokio::sync::Semaphore,
}

/// 外部コマンドを、黒い画面を出さずに実行する。(成功したか, 標準出力, エラー出力)
pub async fn run(program: &str, args: &[&str], timeout: u64) -> Res<(bool, String, String)> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).env("PYTHONIOENCODING", "utf-8").kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(Duration::from_secs(timeout), cmd.output())
        .await
        .map_err(|_| format!("{program} が {timeout} 秒たっても終わりません"))?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("{program} が見つかりません"),
            _ => format!("{program} を実行できません: {e}"),
        })?;
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    Ok((out.status.success(), text(&out.stdout), text(&out.stderr)))
}

/// 時間のかかるコマンドを、出力を1行ずつ line に渡しながら実行する。終わるのを待ち、最後の行を返す。
pub async fn run_lines(program: &str, args: &[&str], timeout: u64, mut line: impl FnMut(&str)) -> Res<String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).env("PYTHONIOENCODING", "utf-8").kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd.spawn().map_err(|e| format!("{program} を実行できません: {e}"))?;
    let (Some(out), Some(mut errors)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(format!("{program} の出力を読めません"));
    };
    let work = async {
        let mut lines = BufReader::new(out).lines();
        let mut last = String::new();
        let mut stderr = vec![];
        let read = async {
            while let Some(l) = lines.next_line().await.map_err(err)? {
                line(&l);
                last = l;
            }
            Ok::<_, String>(())
        };
        let (read, _) = tokio::join!(read, errors.read_to_end(&mut stderr));
        read?;
        match child.wait().await.map_err(err)?.success() {
            true => Ok(last),
            false => Err(String::from_utf8_lossy(&stderr).trim().lines().last().unwrap_or("理由は分かりません").to_string()),
        }
    };
    tokio::time::timeout(Duration::from_secs(timeout), work).await.map_err(|_| format!("{program} が {timeout} 秒たっても終わりません"))?
}

async fn ytdlp(args: &[&str]) -> Res<Value> {
    let (ok, stdout, stderr) = run("yt-dlp", args, 90).await?;
    let line = stdout.lines().next().unwrap_or("");
    if !ok || line.is_empty() {
        return Err(stderr.trim().lines().last().unwrap_or("yt-dlp が結果を返しませんでした").into());
    }
    serde_json::from_str(line).map_err(err)
}

/// もう一度試しても変わらない失敗（非公開・削除・年齢制限など）か。通信の失敗やボット判定は含めない。
fn is_permanent(message: &str) -> bool {
    let m = message.to_lowercase();
    !m.contains("http error 5")
        && ["not available", "unavailable", "private video", "removed", "terminated", "confirm your age", "members-only", "copyright"]
            .iter()
            .any(|w| m.contains(w))
}

/// heatmap の山（前後より高い区間）を高い順に、PEAK_GAP 以上離して最大 MAX_PEAKS 個。
fn peaks_of(points: &[(f64, f64)], duration: f64) -> Vec<f64> {
    let (lo, hi) = (duration * HEAD_SKIP, duration * (1.0 - TAIL_SKIP));
    let pts: Vec<_> = points.iter().filter(|p| lo <= p.0 && p.0 <= hi).collect();
    let mut local: Vec<_> = (0..pts.len())
        .filter(|&i| (i == 0 || pts[i].1 >= pts[i - 1].1) && (i + 1 == pts.len() || pts[i].1 >= pts[i + 1].1))
        .map(|i| pts[i])
        .collect();
    local.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut chosen: Vec<f64> = vec![];
    for p in local {
        if chosen.len() < MAX_PEAKS && chosen.iter().all(|c| (p.0 - c).abs() >= PEAK_GAP) {
            chosen.push((p.0 * 10.0).round() / 10.0);
        }
    }
    chosen
}

fn expire_of(url: &str) -> i64 {
    url.split(['?', '&'])
        .find_map(|p| p.strip_prefix("expire="))
        .and_then(|v| v.parse().ok())
        .unwrap_or_else(|| now() + 3600)
}

impl YouTube {
    pub fn new() -> Self {
        YouTube { streams: Default::default(), busy: Default::default(), slots: tokio::sync::Semaphore::new(4) }
    }

    fn live_stream(&self, key: &str) -> Option<Stream> {
        self.streams.lock().unwrap().get(key).filter(|s| s.expire - now() > URL_MARGIN).cloned()
    }

    pub fn drop_stream(&self, key: &str) {
        self.streams.lock().unwrap().remove(key);
    }

    pub async fn search(&self, query: &str) -> Res<Vec<Entry>> {
        let target = format!("ytsearch{SEARCH_COUNT}:{query}");
        let _slot = self.slots.acquire().await.map_err(err)?;
        let v = ytdlp(&["-J", "--flat-playlist", "--no-warnings", &target]).await?;
        Ok(v["entries"].as_array().into_iter().flatten().filter_map(|e| serde_json::from_value(e.clone()).ok()).collect())
    }

    /// 動画の情報を取り、音声URLを覚える。
    async fn fetch(&self, key: &str, video_id: &str) -> Res<Video> {
        let url = format!("https://www.youtube.com/watch?v={video_id}");
        let _slot = self.slots.acquire().await.map_err(err)?;
        let j = ytdlp(&["-j", "--no-playlist", "--no-warnings", "-f", AUDIO_FORMAT, &url]).await?;
        let stream_url = j["url"].as_str().ok_or("音声URLがありません")?.to_string();
        let headers = j["http_headers"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
            .collect();
        let stream = Stream { expire: expire_of(&stream_url), url: stream_url, headers };
        self.streams.lock().unwrap().insert(key.into(), stream);
        let duration = j["duration"].as_f64().unwrap_or(0.0);
        let points: Vec<(f64, f64)> = j["heatmap"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|h| Some((h["start_time"].as_f64()?, h["value"].as_f64()?)))
            .collect();
        let text = |k: &str| j[k].as_str().unwrap_or("").to_string();
        Ok(Video {
            video_id: text("id"),
            title: text("title"),
            channel: text("channel"),
            duration,
            views: j["view_count"].as_i64(),
            peaks: peaks_of(&points, duration),
            heatmap: points.iter().map(|p| (p.1 * 1000.0).round() / 1000.0).collect(),
            error: None,
            pick_version: PICK_VERSION,
            pinned: false,
        })
    }

    /// 曲の動画と、有効な音声URL。動画が決まっていれば検索はしない。
    pub async fn resolve(&self, db: &Db, song: &Song) -> Res<(Video, Stream)> {
        let key = &song.key;
        let gate = self.busy.lock().unwrap().entry(key.clone()).or_default().clone();
        let _one = gate.lock().await;
        if let Some(v) = db.video(key).filter(|v| v.pinned || v.pick_version == PICK_VERSION) {
            if let Some(e) = v.error {
                return Err(e);
            }
            if let Some(s) = self.live_stream(key) {
                return Ok((v, s));
            }
            match self.fetch(key, &v.video_id).await {
                Ok(fresh) => return self.done(db, key, Video { pinned: v.pinned, ..fresh }),
                // 自分で選んだ動画は、勝手に別の動画へ変えない
                Err(e) if v.pinned || !is_permanent(&e) => return Err(e),
                Err(_) => {}
            }
        }
        let found = self.search(&format!("{} {}", song.artist, song.title)).await?;
        let mut reason = "音源の動画が見つからない（プレイ動画か別の曲だけ）".to_string();
        for e in pick::rank(&found, &song.title, &song.artist).iter().take(TRY_VIDEOS) {
            match self.fetch(key, &e.id).await {
                Ok(v) => return self.done(db, key, v),
                Err(e) if is_permanent(&e) => reason = e,
                Err(e) => return Err(e), // 通信の失敗などは覚えない（次に再生するとき、また試す）
            }
        }
        db.save_video(key, &Video { error: Some(reason.clone()), pick_version: PICK_VERSION, ..Default::default() })?;
        Err(reason)
    }

    fn done(&self, db: &Db, key: &str, v: Video) -> Res<(Video, Stream)> {
        db.save_video(key, &v)?;
        let s = self.live_stream(key).ok_or("音声URLの期限が切れています")?;
        Ok((v, s))
    }

    /// 自分で選んだ動画にする。
    pub async fn pin(&self, db: &Db, key: &str, video_id: &str) -> Res<()> {
        let v = self.fetch(key, video_id).await?;
        db.save_video(key, &Video { pinned: true, ..v })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 山は冒頭と末尾を除いて離れたものを選ぶ() {
        let mut pts: Vec<(f64, f64)> = (0..100).map(|i| (i as f64 * 2.0, 0.1)).collect();
        pts[0].1 = 1.0; // 冒頭
        pts[40].1 = 0.8; // 80秒
        pts[42].1 = 0.7; // 84秒（近すぎる）
        pts[70].1 = 0.9; // 140秒
        assert_eq!(peaks_of(&pts, 200.0)[..2], [140.0, 80.0]);
        assert!(peaks_of(&[], 200.0).is_empty());
    }

    #[test]
    fn 失敗の種類と期限() {
        assert!(is_permanent("ERROR: [youtube] x: This video is not available"));
        assert!(!is_permanent("ERROR: [youtube] x: Sign in to confirm you're not a bot"));
        assert!(!is_permanent("HTTP Error 503: Service Unavailable"));
        assert_eq!(expire_of("https://a/videoplayback?expire=123&x=1"), 123);
    }
}
