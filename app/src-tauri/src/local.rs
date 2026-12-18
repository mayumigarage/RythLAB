//! 自分で持っている音源。raw_local/local_music/ の「アーティスト - 曲名.mp3」を曲に対応づける。
//! ファイルは読むだけで、移動・書き換えはしない。
use crate::db::Song;
use crate::text::{norm, song_key};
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

/// 機種ごとに指定したフォルダ。その機種の曲を、ファイル名の曲名（「アーティスト - 曲名」でも「曲名」だけでも）で対応づける。
/// 曲名が同じ曲が機種内に複数あるときは、「アーティスト - 曲名」のときだけアーティストで決める。
pub fn scan_game(folder: &Path, songs: &[Song]) -> HashMap<String, LocalFile> {
    let mut by_title: HashMap<String, Vec<&Song>> = HashMap::new();
    for s in songs {
        by_title.entry(norm(&s.title)).or_default().push(s);
    }
    // 曲名（と分かればアーティスト）から曲を決める。同じ曲名が複数あるときは、アーティストが合うものだけ。
    let pick = |title: &str, artist: Option<&str>| -> Option<&Song> {
        let c = by_title.get(&norm(title.trim()))?;
        let by_artist = artist.and_then(|a| c.iter().find(|s| norm(&s.artist) == norm(a.trim())));
        by_artist.or(c.first().filter(|_| c.len() == 1)).or(artist.is_none().then(|| c.first()).flatten()).copied()
    };
    let mut found = HashMap::new();
    for path in audio_files(folder) {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        // ファイル名 →（合わなければ）タグの曲名・アーティスト。曲番号つきの名前は、番号を外した形も試す
        // （「7 Days」のような曲名のため、元の形が先）
        let by_name = [stem.trim(), strip_track_number(&stem)].into_iter().find_map(|stem| {
            stem.split_once(" - ").and_then(|(artist, title)| pick(title, Some(artist))).or_else(|| pick(stem, None))
        });
        let hit = by_name.or_else(|| {
            let (title, artist) = read_tags(&path)?;
            pick(&title, artist.as_deref())
        });
        if let Some(song) = hit {
            found.entry(song.key.clone()).or_insert(LocalFile { path, song: song.clone() });
        }
    }
    found
}

/// ファイルのタグ（ID3・Vorbis コメントなど）の曲名とアーティスト。
fn read_tags(path: &Path) -> Option<(String, Option<String>)> {
    use lofty::{file::TaggedFileExt, probe::Probe, tag::Accessor};
    let file = Probe::open(path).ok()?.read().ok()?;
    let tag = file.primary_tag().or_else(|| file.first_tag())?;
    let title = tag.title()?.trim().to_string();
    (!title.is_empty()).then(|| (title, tag.artist().map(|a| a.trim().to_string()).filter(|a| !a.is_empty())))
}

/// 「01 曲名」「01. 曲名」「01-曲名」のような曲番号を外す。
fn strip_track_number(stem: &str) -> &str {
    let rest = stem.trim_start_matches(|c: char| c.is_ascii_digit());
    if rest.len() == stem.len() || rest.len() + 3 < stem.len() {
        return stem.trim();
    }
    let t = rest.trim_start_matches(['.', '-', '_', ' ', '　']);
    if t.is_empty() { stem.trim() } else { t.trim() }
}

fn audio_files(folder: &Path) -> Vec<PathBuf> {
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
    paths
}

/// サブフォルダも含めて探す。同じ曲が複数あるときは、パス順で最初の1つ。
pub fn scan(folder: &Path) -> HashMap<String, LocalFile> {
    let mut found = HashMap::new();
    for path in audio_files(folder) {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn song(title: &str, artist: &str) -> Song {
        Song { key: song_key(title, artist), title: title.into(), artist: artist.into() }
    }

    #[test]
    fn 機種のフォルダを曲名で対応づける() {
        let dir = std::env::temp_dir().join(format!("rythlab_local_test_{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        for name in ["Camellia - Exit This Earth's Atomosphere.mp3", "01 7 Days.mp3", "02. Ｓｕｎ.flac", "sub/Other - Same.ogg", "memo.txt"] {
            std::fs::write(dir.join(name), b"").unwrap();
        }
        let songs = [
            song("Exit This Earth's Atomosphere", "Camellia"), song("7 Days", "A"), song("Sun", "B"),
            song("Same", "X"), song("Same", "Other"), song("None", "N"),
        ];
        let found = scan_game(&dir, &songs);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(found.len(), 4);
        assert!(found.contains_key(&songs[0].key) && found.contains_key(&songs[1].key) && found.contains_key(&songs[2].key));
        assert!(found.contains_key(&songs[4].key), "同名の曲はアーティストで決める");
        assert!(!found.contains_key(&songs[5].key));
    }

    /// ID3v2.3（UTF-16）のタイトルとアーティストだけを持つ mp3 を作る。
    fn tagged_mp3(title: &str, artist: &str) -> Vec<u8> {
        let frame = |id: &str, text: &str| {
            let mut body = vec![1u8, 0xff, 0xfe];
            for u in text.encode_utf16() {
                body.extend(u.to_le_bytes());
            }
            let mut f = id.as_bytes().to_vec();
            f.extend((body.len() as u32).to_be_bytes());
            f.extend([0, 0]);
            f.extend(body);
            f
        };
        let frames = [frame("TIT2", title), frame("TPE1", artist)].concat();
        let n = frames.len();
        let mut out = b"ID3\x03\x00\x00".to_vec();
        out.extend([(n >> 21) as u8 & 0x7f, (n >> 14) as u8 & 0x7f, (n >> 7) as u8 & 0x7f, n as u8 & 0x7f]);
        out.extend(frames);
        for _ in 0..8 {
            out.extend([0xff, 0xfb, 0x90, 0x00]);
            out.extend([0u8; 413]);
        }
        out
    }

    #[test]
    fn ファイル名が曲名でなくてもタグから対応づける() {
        let dir = std::env::temp_dir().join(format!("rythlab_tag_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("0001_albida_muryo.mp3"), tagged_mp3("ALBIDA Powerless Mix", "無力P")).unwrap();
        std::fs::write(dir.join("0002_x.mp3"), tagged_mp3("Same", "Other")).unwrap();
        let songs = [song("ALBIDA Powerless Mix", "無力P"), song("Same", "X"), song("Same", "Other")];
        let found = scan_game(&dir, &songs);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(found.contains_key(&songs[0].key));
        assert!(found.contains_key(&songs[2].key) && !found.contains_key(&songs[1].key), "同名はタグのアーティストで決める");
    }
}
