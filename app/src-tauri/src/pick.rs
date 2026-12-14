//! YouTube の検索結果から、曲の音源らしい動画を選ぶ（プレイ動画・譜面確認は使わない）。
//! prototype/shorts/pick_video.py の移植。判定は動画のタイトル・チャンネル名・長さだけで行う。
use crate::text::fold;
use fancy_regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

/// 動画の選び方を変えたら上げる（保存済みの曲も選び直す）
pub const PICK_VERSION: i64 = 2;

/// プレイ動画・譜面動画の目印。1つでも当たった動画は使わない。
static GAMEPLAY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&[
        r"譜面|プレイ動画|プレー動画|手元|直撮り|外部出力|実況|フルコン|理論値|全良|初見|叩いてみた",
        r"hand ?cam|hand ?shot|game ?play|play ?through|chart ?(preview|view)|full ?combo|all ?perfect|all ?justice|all ?critical|played by",
        // 難易度名とレベル: MAXIMUM(15) [14+ DX]
        r"(?<![a-z])(maximum|exhaust|advanced|novice|infinite|ultima|re: ?master) ?[\[(]? ?\d{1,2}",
        r"[\[(【] ?1[0-5]\+?( ?(dx|st|でらっくす))? ?[\])】]",
        // クリア結果の略号
        r"(?<![a-z])(puc|uc|ap\+?|fc\+?|ajc?|mfc|pfc|sss\+?)(?![a-z])",
        // 精度（99.73%）と星の数（11★）
        r"\d{2,3}\.\d+ ?%|\d ?[★☆⭐]|[★☆⭐] ?\d",
        // かっこで囲んだ難易度名: [Insane] (MXM) [XCD 17]
        r"[\[(【](easy|normal|hard|expert|master|insane|another|extra|exh|mxm|adv|nov|inf|grv|hvn|vvd|xcd|ultima|re: ?master|ftr|byd|etr|future|beyond|eternal)[ +:]*(lv\.? ?)?\d{0,2}\+?[\])】]",
        // レベル表記
        r"(?<![a-z])(lv|level)\.? ?\d",
        r"(?<![a-z])(master|expert|future|beyond|eternal|ftr|byd|etr|mxm|exh|xcd|mas|exp) ?\d{1,2}\+?(?![\d.])",
        r"(?<![a-z])(spa|spl|sph|dpa|dpl)(?![a-z])|\d{1,2}k(hd|mx|nm)|osu!mania",
        r"達人 ?\d|名人 ?\d",
    ].join("|"))
    .unwrap()
});

/// 音源ではあるが別物のもの。曲名に同じ語があれば問題にしない。
const OTHER_VERSION: [&str; 16] = [
    "cover", "カバー", "歌ってみた", "弾いてみた", "remix", "bootleg", "nightcore", "instrumental",
    "クロスフェード", "crossfade", "xfd", "試聴", "耐久", "1 hour", "reaction", "amv",
];

static NAME_SPLIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*(?:feat\.?|ft\.|\bvs\.?|\bwith\b|[&+×,、/()（）])\s*").unwrap()
});
static SUBTITLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s*[(（\[【].*?[)）\]】]\s*|\s+[-~～].*$").unwrap());

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Entry {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub channel: Option<String>,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub view_count: Option<i64>,
}

/// 記号と空白を落として、表記の違いがあっても部分一致するようにする。
pub fn squash(s: &str) -> String {
    fold(s).chars().filter(|c| c.is_alphanumeric()).collect()
}

/// 比べるための形。記号だけの名前は、記号のまま比べる。
pub fn match_key(s: &str) -> String {
    let k = squash(s);
    if k.is_empty() { fold(s).trim().to_string() } else { k }
}

fn contains(haystack: &str, needle: &str) -> bool {
    let n = squash(needle);
    if n.is_empty() {
        let n = fold(needle).trim().to_string();
        return !n.is_empty() && fold(haystack).contains(&n);
    }
    squash(haystack).contains(&n)
}

/// 連名を分ける。どれか1人でも出てくればそのアーティストの動画とみなす。
pub fn names_of(artist: &str) -> Vec<String> {
    let mut parts = vec![];
    let mut last = 0;
    for m in NAME_SPLIT.find_iter(artist).flatten() {
        parts.push(&artist[last..m.start()]);
        last = m.end();
    }
    parts.push(&artist[last..]);
    let names: Vec<String> =
        parts.into_iter().filter(|p| squash(p).chars().count() >= 2).map(String::from).collect();
    if names.is_empty() { vec![artist.to_string()] } else { names }
}

pub fn is_gameplay(video_title: &str, title: &str, artist: &str) -> bool {
    let mut rest = fold(video_title);
    for known in [title.to_string(), artist.to_string()].into_iter().chain(names_of(artist)) {
        let k = fold(&known);
        if k.trim().chars().count() >= 2 {
            rest = rest.replace(k.trim(), " ");
        }
    }
    GAMEPLAY.is_match(&rest).unwrap_or(false)
}

/// 使えない動画は None。使える動画は点が高いほど音源らしい。
pub fn score(e: &Entry, title: &str, artist: &str) -> Option<i32> {
    let video_title = e.title.as_deref().unwrap_or("");
    let channel = e.channel.as_deref().unwrap_or("");
    if is_gameplay(video_title, title, artist) {
        return None;
    }
    // "(Short ver.)" "-Grande-" "～上海紅茶館" のような副題を外した曲名
    let base = SUBTITLE.replace_all(title, " ").trim().to_string();
    let base = if base.is_empty() { title } else { &base };
    let by_artist = names_of(artist).iter().any(|n| contains(video_title, n) || contains(channel, n));
    let mut s = if contains(video_title, title) {
        10
    } else if contains(video_title, base) {
        8
    } else if by_artist && !title.is_ascii() {
        3 // 漢字などの曲名は、動画側が英題のことがある
    } else {
        return None; // 別の曲・無関係な動画
    };
    let exact_title = s > 3;
    let (v, t) = (fold(video_title), fold(title));
    if by_artist {
        s += 4;
    }
    if channel.ends_with(" - Topic") {
        s += 4; // YouTube が自動で作る公式音源
    }
    if v.contains("official") || v.contains("公式") {
        s += 2;
    }
    if v.contains("音源") || v.contains("audio") {
        s += 2;
    }
    s -= 5 * OTHER_VERSION.iter().filter(|w| v.contains(**w) && !t.contains(**w)).count() as i32;
    if v.contains("autoplay") {
        s -= 2; // BMS のオートプレイは音はきれいなので、他に無ければ使う
    }
    let duration = e.duration.unwrap_or(0.0);
    if duration > 0.0 && duration < 60.0 {
        s -= 6;
    }
    if duration > 600.0 {
        s -= 8;
    }
    if !exact_title && s < 7 {
        return None; // 曲名が出てこない動画は、減点があれば使わない
    }
    Some(s)
}

/// 検索結果（上位順）を、使える動画だけ良い順に並べる。
pub fn rank(entries: &[Entry], title: &str, artist: &str) -> Vec<Entry> {
    let mut scored: Vec<(f64, usize)> = entries
        .iter()
        .enumerate()
        .filter_map(|(i, e)| score(e, title, artist).map(|s| (s as f64 - 0.3 * i as f64, i)))
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    scored.into_iter().map(|(_, i)| entries[i].clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(id: &str, title: &str, channel: &str, duration: f64) -> Entry {
        Entry { id: id.into(), title: Some(title.into()), channel: Some(channel.into()), duration: Some(duration), view_count: None }
    }

    #[test]
    fn プレイ動画を外して音源を選ぶ() {
        let list = [
            e("play", "【CHUNITHM】B.B.K.K.B.K.K. MASTER 12 AJC 手元", "someone", 130.0),
            e("cover", "nora2r - B.B.K.K.B.K.K. (piano cover)", "pianist", 200.0),
            e("topic", "B.B.K.K.B.K.K.", "nora2r - Topic", 240.0),
        ];
        let ids: Vec<_> = rank(&list, "B.B.K.K.B.K.K.", "nora2r").into_iter().map(|e| e.id).collect();
        assert_eq!(ids, ["topic", "cover"]);
    }

    #[test]
    fn 別の曲だけなら選ばない() {
        assert!(rank(&[e("x", "Something Else", "Other", 200.0)], "Wind Again", "Srav3R").is_empty());
    }

    /// Python 版と同じ判定か。PICK_CASES に [[動画名, チャンネル, 長さ, 曲名, アーティスト, 点か null], ...] の JSON を渡す。
    #[test]
    #[ignore]
    fn python_版と同じ点() {
        let path = std::env::var("PICK_CASES").unwrap();
        let cases: Vec<(String, String, f64, String, String, Option<i32>)> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let bad: Vec<_> = cases.iter()
            .filter(|c| score(&e("", &c.0, &c.1, c.2), &c.3, &c.4) != c.5)
            .collect();
        assert!(bad.is_empty(), "{} / {} 件が違う: {:?}", bad.len(), cases.len(), &bad[..bad.len().min(5)]);
    }
}
