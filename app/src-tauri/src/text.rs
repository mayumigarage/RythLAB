//! 曲名・アーティスト名の表記を寄せる処理。db/import/count_artists.py の norm と同じ結果にする。
use sha1::{Digest, Sha1};
use unicode_normalization::UnicodeNormalization;

pub fn fold(s: &str) -> String {
    caseless::default_case_fold_str(&s.nfkc().collect::<String>())
}

pub fn norm(s: &str) -> String {
    let t: String = s.nfkc().filter(|c| !c.is_whitespace()).collect();
    caseless::default_case_fold_str(&t)
}

/// 曲の ID。build_app_db.py の song_key と同じ計算。
pub fn song_key(title: &str, artist: &str) -> String {
    let hash = Sha1::digest(format!("{}|{}", norm(artist), norm(title)).as_bytes());
    hash.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn python_と同じ_id() {
        // raw_local/likes.json（試作が Python で計算した ID）から
        assert_eq!(super::song_key("My Addiction", "DJ Noriken"), "0e8bb6b6835f01b3");
        assert_eq!(super::song_key("My  addiction", "ＤＪ Noriken"), "0e8bb6b6835f01b3");
    }
}
