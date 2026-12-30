//! 音声を <audio> に渡す。画面からは http://stream.localhost/yt/<key> と /local/<key> で開く。
//! YouTube の音声URLは直接開かせず、ここで Range 付きで中継する（期限が切れていたら取り直す）。
use crate::db::{err, Res};
use crate::local;
use crate::App;
use std::io::{Read, Seek, SeekFrom};
use tauri::http::{header, Request, Response, StatusCode};

const CHUNK: u64 = 1024 * 1024; // 1回に返す大きさ。続きは <audio> が次の Range で取りに来る

/// "bytes=10-20" → (10, Some(20))。指定が無いときは先頭から。
fn parse_range(v: Option<&str>) -> (u64, Option<u64>) {
    let Some((a, b)) = v.and_then(|v| v.strip_prefix("bytes=")).and_then(|v| v.split_once('-')) else { return (0, None) };
    (a.parse().unwrap_or(0), b.parse().ok())
}

fn partial(body: Vec<u8>, kind: &str, content_range: String) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::PARTIAL_CONTENT)
        .header(header::CONTENT_TYPE, kind)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_RANGE, content_range)
        .header(header::CONTENT_LENGTH, body.len())
        .body(body)
        .unwrap()
}

pub async fn handle(app: &App, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let range = parse_range(req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()));
    let path = req.uri().path().trim_start_matches('/').to_string();
    let result = match path.split_once('/') {
        Some(("yt", key)) => youtube(app, key, range).await,
        Some(("local", key)) => local_file(app, key, range),
        _ => Err("not found".into()),
    };
    let mut res = result.unwrap_or_else(|e| {
        let status = if e == "range" { StatusCode::RANGE_NOT_SATISFIABLE } else { StatusCode::BAD_GATEWAY };
        Response::builder().status(status).body(e.into_bytes()).unwrap()
    });
    // 画面と別オリジンなので、これが無いと Web Audio（EQ・エフェクト）に音を渡せない
    res.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, header::HeaderValue::from_static("*"));
    res
}

async fn youtube(app: &App, key: &str, (start, end): (u64, Option<u64>)) -> Res<Response<Vec<u8>>> {
    let song = app.find_song(key)?;
    let end = end.unwrap_or(u64::MAX).min(start + CHUNK - 1);
    for attempt in 0..2 {
        let (_, s) = app.youtube.resolve(&app.db, &song).await?;
        let mut req = app.http.get(&s.url);
        for (k, v) in &s.headers {
            req = req.header(k, v);
        }
        let res = req.header("Range", format!("bytes={start}-{end}")).send().await.map_err(err)?;
        match res.status().as_u16() {
            206 => {
                let head = |n: &str| res.headers().get(n).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                let (kind, content_range) = (head("content-type"), head("content-range"));
                return Ok(partial(res.bytes().await.map_err(err)?.to_vec(), &kind, content_range));
            }
            416 => return Err("range".into()),
            // 失効・IP違いなど。音声URLを取り直して、もう一度だけ試す
            403 | 404 | 410 if attempt == 0 => app.youtube.drop_stream(key),
            code => return Err(format!("音声の取得に失敗しました（{code}）")),
        }
    }
    Err("音声の取得に失敗しました".into())
}

fn local_file(app: &App, key: &str, (start, end): (u64, Option<u64>)) -> Res<Response<Vec<u8>>> {
    // 任意のパスは開かない
    let path = app.local.read().unwrap().files.get(key).map(|f| f.path.clone()).ok_or("ローカルファイルがありません")?;
    let mut f = std::fs::File::open(&path).map_err(err)?;
    let size = f.metadata().map_err(err)?.len();
    if start >= size {
        return Err("range".into());
    }
    let end = end.unwrap_or(u64::MAX).min(start + CHUNK - 1).min(size - 1);
    if end < start {
        return Err("range".into());
    }
    let mut body = vec![0; (end - start + 1) as usize];
    f.seek(SeekFrom::Start(start)).map_err(err)?;
    f.read_exact(&mut body).map_err(err)?;
    Ok(partial(body, local::content_type(&path), format!("bytes {start}-{end}/{size}")))
}

#[cfg(test)]
mod tests {
    #[test]
    fn range_を読む() {
        assert_eq!(super::parse_range(Some("bytes=10-20")), (10, Some(20)));
        assert_eq!(super::parse_range(Some("bytes=10-")), (10, None));
        assert_eq!(super::parse_range(None), (0, None));
    }
}
