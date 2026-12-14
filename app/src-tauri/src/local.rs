//! 自分で持っている音源。raw_local/local_music/ の「アーティスト - 曲名.mp3」を曲に対応づける。
//! ファイルは読むだけで、移動・書き換えはしない。
use crate::db::Song;
use crate::text::song_key;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub struct LocalFile {
    pub path: PathBuf,
    pub song: Song,
}

pub fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        _ => "",
    }
}

/// サブフォルダも含めて探す。同じ曲が複数あるときは、パス順で最初の1つ。
pub fn scan(folder: &Path) -> HashMap<String, LocalFile> {
    let mut paths = vec![];
    let mut dirs = vec![folder.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => dirs.push(e.path()),
                Ok(t) if t.is_file() && !content_type(&e.path()).is_empty() => paths.push(e.path()),
                _ => {}
            }
        }
    }
    paths.sort();
    let mut found = HashMap::new();
    for path in paths {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let Some((artist, title)) = stem.split_once(" - ").map(|(a, t)| (a.trim(), t.trim())) else { continue };
        if artist.is_empty() || title.is_empty() {
            continue;
        }
        let key = song_key(title, artist);
        let song = Song { key: key.clone(), title: title.into(), artist: artist.into() };
        found.entry(key).or_insert(LocalFile { path, song });
    }
    found
}
