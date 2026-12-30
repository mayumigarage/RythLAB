//! 保存データ。曲は catalog.db（build_app_db.py が作る。読むだけ）、
//! いいね・プレイリスト・サビ記録・動画の対応などは user.db に置く。
use crate::text::{norm, song_key};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

pub type Res<T> = Result<T, String>;

pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS likes (key TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, liked_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS playlists (id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS playlist_songs (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  key TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY (playlist_id, key));
CREATE TABLE IF NOT EXISTS chorus (key TEXT PRIMARY KEY, sec REAL NOT NULL, source TEXT NOT NULL, duration REAL, title TEXT, artist TEXT);
CREATE TABLE IF NOT EXISTS videos (
  key TEXT PRIMARY KEY, video_id TEXT, title TEXT, channel TEXT, duration REAL, views INTEGER,
  peaks TEXT, heatmap TEXT, error TEXT, pick_version INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0);  -- pinned: 自分で選んだ動画
CREATE TABLE IF NOT EXISTS spotify (key TEXT PRIMARY KEY, uri TEXT, duration REAL, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS song_prefs (key TEXT PRIMARY KEY, no_spotify INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS artist_states (key TEXT PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL);  -- muted: 無効 / deleted: 削除
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, key TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, played_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS history_key ON history(key);
-- Spotify に書き出した先。scope は 'likes' / プレイリストの id（書き出し直すと同じ所を置き換える）
CREATE TABLE IF NOT EXISTS spotify_exports (scope TEXT PRIMARY KEY, playlist_id TEXT NOT NULL);
-- おすすめから除外した曲・アーティスト。scope は '': どこでも / 'likes' / プレイリストの id
CREATE TABLE IF NOT EXISTS rec_blocks (
  scope TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (scope, kind, key));
";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Song {
    pub key: String,
    pub title: String,
    pub artist: String,
}

#[derive(Debug, Clone, Default)]
pub struct Video {
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub duration: f64,
    pub views: Option<i64>,
    pub peaks: Vec<f64>,
    pub heatmap: Vec<f64>,
    pub error: Option<String>,
    pub pick_version: i64,
    pub pinned: bool,
}

pub struct Db {
    user: Mutex<Connection>,
    pub data_dir: PathBuf,
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(std::fs::read_to_string(path).ok()?.trim_start_matches('\u{feff}')).ok()
}

impl Db {
    pub fn open(data_dir: &Path) -> Res<Db> {
        std::fs::create_dir_all(data_dir).map_err(err)?;
        let con = Connection::open(data_dir.join("user.db")).map_err(err)?;
        con.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;").map_err(err)?;
        con.execute_batch(SCHEMA).map_err(err)?;
        let db = Db { user: Mutex::new(con), data_dir: data_dir.to_path_buf() };
        if db.setting("migrated").is_none() {
            db.import_prototype()?;
        }
        Ok(db)
    }

    fn con(&self) -> MutexGuard<'_, Connection> {
        self.user.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn catalog(&self) -> Option<Connection> {
        let con = Connection::open_with_flags(self.data_dir.join("catalog.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
        con.busy_timeout(std::time::Duration::from_secs(10)).ok()?;
        con.query_row("SELECT 1 FROM meta LIMIT 1", [], |_| Ok(())).ok()?;
        Some(con)
    }

    /// 初回だけ、ショート再生の試作が保存したデータ（JSON）を取り込む。元のファイルは変えない。
    fn import_prototype(&self) -> Res<()> {
        let dir = self.data_dir.clone();
        let mut con = self.con();
        let tx = con.transaction().map_err(err)?;
        let s = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_string();
        if let Some(Value::Object(likes)) = read_json(&dir.join("likes.json")) {
            for (i, (key, v)) in likes.iter().enumerate() {
                // いいねした日時は残っていないので、順番だけ保つ
                tx.execute("INSERT OR IGNORE INTO likes VALUES (?,?,?,?)", params![key, s(v, "title"), s(v, "artist"), i as i64])
                    .map_err(err)?;
            }
        }
        if let Some(Value::Object(marks)) = read_json(&dir.join("chorus_marks.json")) {
            for (key, v) in &marks {
                if let Some(sec) = v["sec"].as_f64() {
                    tx.execute(
                        "INSERT OR IGNORE INTO chorus VALUES (?,?,?,?,?,?)",
                        params![key, sec, v["source"].as_str().unwrap_or("youtube"), v["duration"].as_f64(), s(v, "title"), s(v, "artist")],
                    )
                    .map_err(err)?;
                }
            }
        }
        if let Some(Value::Object(cache)) = read_json(&dir.join("shorts_cache.json")) {
            for (key, v) in &cache {
                // 古い選び方の動画と、一時的な失敗は引き継がない（次に再生するとき調べ直す）
                let not_found = v["error"].as_str().is_some_and(|e| e.starts_with("音源の動画が見つからない"));
                let picked = v["video_id"].is_string() && v["pick"].as_i64() == Some(crate::pick::PICK_VERSION);
                if not_found || picked {
                    tx.execute(
                        "INSERT OR IGNORE INTO videos (key, video_id, title, duration, views, peaks, error, pick_version) VALUES (?,?,?,?,?,?,?,?)",
                        params![
                            key, v["video_id"].as_str(), v["video_title"].as_str(), v["duration"].as_f64(), v["views"].as_i64(),
                            v["peaks"].to_string(), v["error"].as_str(), crate::pick::PICK_VERSION
                        ],
                    )
                    .map_err(err)?;
                }
            }
        }
        if let Some(Value::Object(cache)) = read_json(&dir.join("spotify_cache.json")) {
            for (key, v) in &cache {
                tx.execute(
                    "INSERT OR IGNORE INTO spotify VALUES (?,?,?,?)",
                    params![key, v["uri"].as_str(), v["duration"].as_f64(), v["v"].as_i64().unwrap_or(0)],
                )
                .map_err(err)?;
            }
        }
        tx.execute("INSERT OR REPLACE INTO settings VALUES ('migrated', '1')", []).map_err(err)?;
        tx.commit().map_err(err)
    }

    // ---- 設定 ----

    pub fn setting(&self, name: &str) -> Option<String> {
        self.con().query_row("SELECT value FROM settings WHERE name=?", [name], |r| r.get(0)).ok()
    }

    pub fn settings(&self) -> Res<HashMap<String, String>> {
        let con = self.con();
        let mut q = con.prepare("SELECT name, value FROM settings").map_err(err)?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    pub fn set_setting(&self, name: &str, value: &str) -> Res<()> {
        self.con().execute("INSERT OR REPLACE INTO settings VALUES (?,?)", [name, value]).map(drop).map_err(err)
    }

    // ---- 曲 ----

    /// 画面用の全曲。9万曲を超えるので、機種名などは番号にして小さくする。曲データがまだ無ければ null。
    pub fn catalog_json(&self) -> Res<Value> {
        match self.catalog() {
            Some(con) => Self::read_catalog(&con).map_err(err),
            None => Ok(Value::Null),
        }
    }

    fn read_catalog(con: &Connection) -> rusqlite::Result<Value> {
        #[derive(Default)]
        struct Names(Vec<String>, HashMap<String, usize>);
        impl Names {
            fn id(&mut self, s: String) -> usize {
                if let Some(i) = self.1.get(&s) {
                    return *i;
                }
                self.0.push(s.clone());
                self.1.insert(s, self.0.len() - 1);
                self.0.len() - 1
            }
        }
        let (mut game_names, mut genre_names, mut label_names) = (Names::default(), Names::default(), Names::default());
        let mut games: HashMap<String, Vec<(usize, usize, Value)>> = HashMap::new();
        let mut q = con.prepare("SELECT key, game, coalesce(genre,''), charts FROM song_games ORDER BY rowid")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let charts = r.get::<_, Option<String>>(3)?.and_then(|c| serde_json::from_str(&c).ok()).unwrap_or(Value::Null);
            let entry = (game_names.id(r.get(1)?), genre_names.id(r.get(2)?), charts);
            games.entry(r.get(0)?).or_default().push(entry);
        }
        let mut labels: HashMap<String, Vec<usize>> = HashMap::new();
        let mut q = con.prepare("SELECT key, label FROM song_labels")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            labels.entry(r.get(0)?).or_default().push(label_names.id(r.get(1)?));
        }
        let mut album_of: HashMap<String, String> = HashMap::new();
        let mut tracks: HashMap<String, Vec<String>> = HashMap::new();
        let mut q = con.prepare("SELECT album_id, key FROM album_tracks ORDER BY album_id, pos")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let (album, key): (String, String) = (r.get(0)?, r.get(1)?);
            album_of.entry(key.clone()).or_insert_with(|| album.clone());
            tracks.entry(album).or_default().push(key);
        }
        let mut artist_names = Names::default();
        let mut artists: HashMap<String, Vec<usize>> = HashMap::new();
        let mut q = con.prepare("SELECT key, name FROM song_artists ORDER BY rowid")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            artists.entry(r.get(0)?).or_default().push(artist_names.id(r.get(1)?));
        }
        // 欄に名前は無いが、その人の曲（別名義など）。前に作った catalog.db には、この2つの表が無い
        let mut links: HashMap<String, Vec<usize>> = HashMap::new();
        let mut fetched = serde_json::Map::new();
        if let Ok(mut q) = con.prepare("SELECT key, name FROM artist_links") {
            let mut rows = q.query([])?;
            while let Some(r) = rows.next()? {
                links.entry(r.get(0)?).or_default().push(artist_names.id(r.get(1)?));
            }
            let mut q = con.prepare("SELECT name, fetched, coalesce(note,'') FROM artist_fetches")?;
            let mut rows = q.query([])?;
            while let Some(r) = rows.next()? {
                fetched.insert(r.get(0)?, json!([r.get::<_, String>(1)?, r.get::<_, String>(2)?]));
            }
        }
        let mut songs = vec![];
        let mut q = con.prepare("SELECT key, title, artist, kind, target, release, bpm FROM songs")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let key: String = r.get(0)?;
            let kind = match r.get::<_, String>(3)?.as_str() {
                "game" => 0,
                "circle" => 1,
                _ => 2,
            };
            songs.push(json!([
                key,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                kind,
                r.get::<_, i64>(4)?,
                r.get::<_, Option<String>>(5)?,
                games.remove(&key).unwrap_or_default(),
                labels.remove(&key).unwrap_or_default(),
                album_of.remove(&key),
                r.get::<_, Option<f64>>(6)?,
                artists.remove(&key).unwrap_or_default(),
                links.remove(&key).unwrap_or_default(),
            ]));
        }
        let mut albums = vec![];
        let mut q = con.prepare("SELECT id, title, date, labels FROM albums")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            albums.push(json!({
                "tracks": tracks.remove(&id).unwrap_or_default(), "id": id, "title": r.get::<_, String>(1)?,
                "date": r.get::<_, Option<String>>(2)?, "labels": r.get::<_, Option<String>>(3)?,
            }));
        }
        let built: Option<String> =
            con.query_row("SELECT value FROM meta WHERE name='built_at'", [], |r| r.get(0)).optional()?;
        Ok(json!({"games": game_names.0, "genres": genre_names.0, "labels": label_names.0, "artists": artist_names.0, "fetched": fetched,
                  "songs": songs, "albums": albums, "built_at": built}))
    }

    pub fn find_song(&self, key: &str) -> Option<Song> {
        self.find_songs(&[key.to_string()]).pop()
    }

    /// その機種に収録されている曲（ローカルのフォルダの曲名合わせ用）。
    pub fn game_songs(&self, game: &str) -> Vec<Song> {
        let Some(con) = self.catalog() else { return vec![] };
        let Ok(mut q) = con.prepare("SELECT s.key, s.title, s.artist FROM songs s JOIN song_games g ON g.key = s.key WHERE g.game = ?") else {
            return vec![];
        };
        let rows = q.query_map([game], |r| Ok(Song { key: r.get(0)?, title: r.get(1)?, artist: r.get(2)? }));
        rows.map(|r| r.flatten().collect()).unwrap_or_default()
    }

    /// 曲データに無くても、いいね・プレイリスト・履歴に残っている曲は見つける。
    pub fn find_songs(&self, keys: &[String]) -> Vec<Song> {
        let row = |r: &rusqlite::Row| Ok(Song { key: r.get(0)?, title: r.get(1)?, artist: r.get(2)? });
        let catalog = self.catalog();
        let mut from_catalog = catalog.as_ref().and_then(|c| c.prepare("SELECT key, title, artist FROM songs WHERE key=?").ok());
        let con = self.con();
        let mut from_user = con
            .prepare(
                "SELECT key, title, artist FROM likes WHERE key=?1 UNION ALL
                 SELECT key, title, artist FROM playlist_songs WHERE key=?1 UNION ALL
                 SELECT key, title, artist FROM history WHERE key=?1 LIMIT 1",
            )
            .ok();
        keys.iter()
            .filter_map(|k| {
                from_catalog
                    .as_mut()
                    .and_then(|q| q.query_row([k], row).ok())
                    .or_else(|| from_user.as_mut().and_then(|q| q.query_row([k], row).ok()))
            })
            .collect()
    }

    pub fn song_detail(&self, key: &str) -> Res<Value> {
        let mut out = json!({"bpm": null, "games": [], "artists": [], "albums": []});
        if let Some(con) = self.catalog() {
            Self::catalog_detail(&con, key, &mut out).map_err(err)?;
        }
        if let Some(v) = self.video(key) {
            out["video"] = json!({"id": v.video_id, "title": v.title, "channel": v.channel, "views": v.views,
                                  "duration": v.duration, "pinned": v.pinned, "error": v.error});
        }
        out["no_spotify"] = json!(self.no_spotify(key));
        let plays: i64 = self.con().query_row("SELECT count(*) FROM history WHERE key=?", [key], |r| r.get(0)).map_err(err)?;
        out["plays"] = json!(plays);
        Ok(out)
    }

    fn catalog_detail(con: &Connection, key: &str, out: &mut Value) -> rusqlite::Result<()> {
        let bpm: Option<Option<f64>> = con.query_row("SELECT bpm FROM songs WHERE key=?", [key], |r| r.get(0)).optional()?;
        out["bpm"] = json!(bpm.flatten());
        let mut q = con.prepare("SELECT game, genre, charts FROM song_games WHERE key=?")?;
        let games = q.query_map([key], |r| {
            let charts: Option<String> = r.get(2)?;
            Ok(json!({"game": r.get::<_, String>(0)?, "genre": r.get::<_, Option<String>>(1)?,
                      "charts": charts.and_then(|c| serde_json::from_str::<Value>(&c).ok())}))
        })?;
        out["games"] = Value::Array(games.collect::<Result<_, _>>()?);
        let mut q = con.prepare("SELECT name FROM song_artists WHERE key=?")?;
        let artists = q.query_map([key], |r| r.get::<_, String>(0).map(Value::from))?;
        out["artists"] = Value::Array(artists.collect::<Result<_, _>>()?);
        let mut q = con.prepare("SELECT DISTINCT a.id, a.title FROM album_tracks t JOIN albums a ON a.id=t.album_id WHERE t.key=?")?;
        let albums = q.query_map([key], |r| Ok(json!({"id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?})))?;
        out["albums"] = Value::Array(albums.collect::<Result<_, _>>()?);
        Ok(())
    }

    // ---- いいね・サビ・履歴 ----

    fn songs_of<P: rusqlite::Params>(&self, sql: &str, p: P) -> Res<Vec<Song>> {
        let con = self.con();
        let mut q = con.prepare(sql).map_err(err)?;
        let rows = q.query_map(p, |r| Ok(Song { key: r.get(0)?, title: r.get(1)?, artist: r.get(2)? })).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    fn keys_of(&self, sql: &str) -> Res<Vec<String>> {
        let con = self.con();
        let mut q = con.prepare(sql).map_err(err)?;
        let rows = q.query_map([], |r| r.get(0)).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    pub fn likes(&self) -> Res<Vec<Song>> {
        self.songs_of("SELECT key, title, artist FROM likes ORDER BY liked_at, rowid", [])
    }

    pub fn set_like(&self, song: &Song, liked: bool) -> Res<()> {
        let con = self.con();
        if liked {
            con.execute("INSERT OR IGNORE INTO likes VALUES (?,?,?,?)", params![song.key, song.title, song.artist, now()])
        } else {
            con.execute("DELETE FROM likes WHERE key=?", [&song.key])
        }
        .map(drop)
        .map_err(err)
    }

    /// サビ位置: (秒, 記録したときの再生元, そのときの曲の長さ)
    pub fn chorus(&self, key: &str) -> Option<(f64, String, Option<f64>)> {
        self.con()
            .query_row("SELECT sec, source, duration FROM chorus WHERE key=?", [key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .ok()
    }

    pub fn chorus_keys(&self) -> Res<Vec<String>> {
        self.keys_of("SELECT key FROM chorus")
    }

    pub fn set_chorus(&self, song: &Song, sec: Option<f64>, source: &str, duration: Option<f64>) -> Res<()> {
        let con = self.con();
        match sec {
            Some(sec) => con.execute(
                "INSERT OR REPLACE INTO chorus VALUES (?,?,?,?,?,?)",
                params![song.key, (sec * 10.0).round() / 10.0, source, duration, song.title, song.artist],
            ),
            None => con.execute("DELETE FROM chorus WHERE key=?", [&song.key]),
        }
        .map(drop)
        .map_err(err)
    }

    pub fn add_history(&self, song: &Song) -> Res<()> {
        self.con()
            .execute(
                "INSERT INTO history (key, title, artist, played_at) VALUES (?,?,?,?)",
                params![song.key, song.title, song.artist, now()],
            )
            .map(drop)
            .map_err(err)
    }

    /// 最近聴いた曲（同じ曲は最後の1回だけ）。
    pub fn history(&self) -> Res<Vec<Value>> {
        let con = self.con();
        let mut q = con
            .prepare("SELECT key, title, artist, max(played_at), count(*) FROM history GROUP BY key ORDER BY max(id) DESC LIMIT 500")
            .map_err(err)?;
        let rows = q
            .query_map([], |r| {
                Ok(json!({"key": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?, "artist": r.get::<_, String>(2)?,
                          "played_at": r.get::<_, i64>(3)?, "plays": r.get::<_, i64>(4)?}))
            })
            .map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    /// 一度でも聴いた曲: key -> [回数, 最後に聴いた日時]（「おまかせ」から外すのと、絞り込みに使う）
    pub fn heard(&self) -> Res<Value> {
        let con = self.con();
        let mut q = con.prepare("SELECT key, count(*), max(played_at) FROM history GROUP BY key").map_err(err)?;
        let rows = q
            .query_map([], |r| Ok((r.get::<_, String>(0)?, json!([r.get::<_, i64>(1)?, r.get::<_, i64>(2)?]))))
            .map_err(err)?;
        Ok(Value::Object(rows.collect::<Result<_, _>>().map_err(err)?))
    }

    pub fn clear_history(&self) -> Res<()> {
        self.con().execute("DELETE FROM history", []).map(drop).map_err(err)
    }

    // ---- 無効・削除にしたアーティスト ----

    /// [[名前, muted か deleted]]。曲データからは消さず、画面で出さないだけ（元に戻せる。作り直しても残る）。
    pub fn artist_states(&self) -> Res<Vec<(String, String)>> {
        let con = self.con();
        let mut q = con.prepare("SELECT name, state FROM artist_states ORDER BY name").map_err(err)?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    pub fn set_artist_state(&self, name: &str, state: Option<&str>) -> Res<()> {
        let (con, key) = (self.con(), norm(name));
        match state {
            Some(s @ ("muted" | "deleted")) => con.execute("INSERT OR REPLACE INTO artist_states VALUES (?,?,?)", [&*key, name, s]),
            Some(_) => return Err("アーティストの状態が正しくありません".into()),
            None => con.execute("DELETE FROM artist_states WHERE key=?", [&key]),
        }
        .map(drop)
        .map_err(err)
    }

    // ---- おすすめの除外 ----

    /// [[scope, kind, key, name]]（kind は song か artist。新しい順）
    pub fn rec_blocks(&self) -> Res<Vec<(String, String, String, String)>> {
        let con = self.con();
        let mut q = con.prepare("SELECT scope, kind, key, name FROM rec_blocks ORDER BY rowid DESC").map_err(err)?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    pub fn set_rec_block(&self, scope: &str, kind: &str, key: &str, name: &str, on: bool) -> Res<()> {
        if !matches!(kind, "song" | "artist") {
            return Err("除外の種類が正しくありません".into());
        }
        let con = self.con();
        if on {
            con.execute("INSERT OR REPLACE INTO rec_blocks VALUES (?,?,?,?)", [scope, kind, key, name])
        } else {
            con.execute("DELETE FROM rec_blocks WHERE scope=? AND kind=? AND key=?", [scope, kind, key])
        }
        .map(drop)
        .map_err(err)
    }

    // ---- プレイリスト ----

    pub fn playlists(&self) -> Res<Vec<Value>> {
        let heads: Vec<(i64, String)> = {
            let con = self.con();
            let mut q = con.prepare("SELECT id, name FROM playlists ORDER BY created_at, id").map_err(err)?;
            let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
            rows.collect::<Result<_, _>>().map_err(err)?
        };
        heads.into_iter().map(|(id, name)| Ok(json!({"id": id, "name": name, "songs": self.playlist_songs(id)?}))).collect()
    }

    pub fn playlist_songs(&self, id: i64) -> Res<Vec<Song>> {
        self.songs_of("SELECT key, title, artist FROM playlist_songs WHERE playlist_id=? ORDER BY pos", [id])
    }

    pub fn playlist_name(&self, id: i64) -> Res<String> {
        self.con()
            .query_row("SELECT name FROM playlists WHERE id=?", [id], |r| r.get(0))
            .map_err(|_| "プレイリストがありません".into())
    }

    /// プレイリストを作って、曲まで一度に入れる（途中で失敗したら何も残さない）。
    pub fn create_playlist(&self, name: &str, songs: &[Song]) -> Res<i64> {
        let mut con = self.con();
        let tx = con.transaction().map_err(err)?;
        tx.execute("INSERT INTO playlists (name, created_at, updated_at) VALUES (?1,?2,?2)", params![name, now()]).map_err(err)?;
        let id = tx.last_insert_rowid();
        Self::write_songs(&tx, id, songs)?;
        tx.commit().map_err(err)?;
        Ok(id)
    }

    fn write_songs(tx: &rusqlite::Transaction, id: i64, songs: &[Song]) -> Res<()> {
        tx.execute("DELETE FROM playlist_songs WHERE playlist_id=?", [id]).map_err(err)?;
        let mut q = tx.prepare("INSERT OR IGNORE INTO playlist_songs VALUES (?,?,?,?,?)").map_err(err)?;
        for (i, s) in songs.iter().enumerate() {
            q.execute(params![id, s.key, s.title, s.artist, i as i64]).map_err(err)?;
        }
        tx.execute("UPDATE playlists SET updated_at=? WHERE id=?", params![now(), id]).map(drop).map_err(err)
    }

    pub fn rename_playlist(&self, id: i64, name: &str) -> Res<()> {
        self.con()
            .execute("UPDATE playlists SET name=?, updated_at=? WHERE id=?", params![name, now(), id])
            .map(drop)
            .map_err(err)
    }

    pub fn delete_playlist(&self, id: i64) -> Res<()> {
        let con = self.con();
        // id は使い回されることがあるので、このリストだけの除外も消す
        con.execute("DELETE FROM rec_blocks WHERE scope=?", [id.to_string()]).map_err(err)?;
        con.execute("DELETE FROM spotify_exports WHERE scope=?", [id.to_string()]).map_err(err)?;
        con.execute("DELETE FROM playlists WHERE id=?", [id]).map(drop).map_err(err)
    }

    /// 末尾に足す。もう入っている曲は足さない。足した数を返す。
    pub fn add_to_playlist(&self, id: i64, keys: &[String]) -> Res<usize> {
        self.playlist_name(id)?;
        let mut songs = self.playlist_songs(id)?;
        let before = songs.len();
        let mut have: HashSet<String> = songs.iter().map(|s| s.key.clone()).collect();
        songs.extend(self.find_songs(keys).into_iter().filter(|s| have.insert(s.key.clone())));
        self.replace_songs(id, &songs)?;
        Ok(songs.len() - before)
    }

    /// 並び替えと削除。keys の順に並べ、keys に無い曲は外す。
    pub fn arrange_playlist(&self, id: i64, keys: &[String]) -> Res<()> {
        let mut have: HashMap<String, Song> = self.playlist_songs(id)?.into_iter().map(|s| (s.key.clone(), s)).collect();
        let songs: Vec<Song> = keys.iter().filter_map(|k| have.remove(k)).collect();
        self.replace_songs(id, &songs)
    }

    fn replace_songs(&self, id: i64, songs: &[Song]) -> Res<()> {
        let mut con = self.con();
        let tx = con.transaction().map_err(err)?;
        Self::write_songs(&tx, id, songs)?;
        tx.commit().map_err(err)
    }

    /// 書き出したファイルの中身からプレイリストを作る。曲の ID は曲名とアーティストから計算し直す。
    pub fn import_playlist(&self, text: &str) -> Res<(i64, usize)> {
        let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| "JSON ファイルとして読めません".to_string())?;
        let list = v["songs"].as_array().ok_or("プレイリストのファイルではありません（songs がない）")?;
        let songs: Vec<Song> = list
            .iter()
            .filter_map(|s| {
                let (title, artist) = (s["title"].as_str()?.trim(), s["artist"].as_str()?.trim());
                (!title.is_empty() && !artist.is_empty())
                    .then(|| Song { key: song_key(title, artist), title: title.into(), artist: artist.into() })
            })
            .collect();
        if songs.is_empty() {
            return Err("読み込める曲がありません".into());
        }
        let name = v["name"].as_str().map(str::trim).filter(|n| !n.is_empty()).unwrap_or("読み込んだプレイリスト");
        Ok((self.create_playlist(name, &songs)?, songs.len()))
    }

    pub fn export_playlist(name: &str, songs: &[Song]) -> String {
        let list: Vec<Value> = songs.iter().map(|s| json!({"title": s.title, "artist": s.artist})).collect();
        serde_json::to_string_pretty(&json!({"app": "RythLAB", "version": 1, "name": name, "songs": list})).unwrap_or_default()
    }

    // ---- Spotify への書き出し先 ----

    pub fn spotify_export(&self, scope: &str) -> Option<String> {
        self.con().query_row("SELECT playlist_id FROM spotify_exports WHERE scope=?", [scope], |r| r.get(0)).ok()
    }

    pub fn set_spotify_export(&self, scope: &str, playlist_id: &str) -> Res<()> {
        self.con().execute("INSERT OR REPLACE INTO spotify_exports VALUES (?,?)", [scope, playlist_id]).map(drop).map_err(err)
    }

    // ---- 動画 ----

    pub fn video(&self, key: &str) -> Option<Video> {
        let list = |s: Option<String>| s.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        self.con()
            .query_row(
                "SELECT video_id, title, channel, duration, views, peaks, heatmap, error, pick_version, pinned FROM videos WHERE key=?",
                [key],
                |r| {
                    Ok(Video {
                        video_id: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                        title: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                        channel: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                        duration: r.get::<_, Option<f64>>(3)?.unwrap_or(0.0),
                        views: r.get(4)?,
                        peaks: list(r.get(5)?),
                        heatmap: list(r.get(6)?),
                        error: r.get(7)?,
                        pick_version: r.get(8)?,
                        pinned: r.get(9)?,
                    })
                },
            )
            .ok()
    }

    pub fn save_video(&self, key: &str, v: &Video) -> Res<()> {
        let id = (!v.video_id.is_empty()).then_some(&v.video_id);
        self.con()
            .execute(
                "INSERT OR REPLACE INTO videos (key, video_id, title, channel, duration, views, peaks, heatmap, error, pick_version, pinned)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                params![
                    key, id, v.title, v.channel, v.duration, v.views, json!(v.peaks).to_string(), json!(v.heatmap).to_string(),
                    v.error, v.pick_version, v.pinned
                ],
            )
            .map(drop)
            .map_err(err)
    }

    pub fn forget_video(&self, key: &str) -> Res<()> {
        self.con().execute("DELETE FROM videos WHERE key=?", [key]).map(drop).map_err(err)
    }

    /// 一覧に出す分だけ: key -> [動画ID, 長さ, 再生回数, エラー]
    pub fn video_summaries(&self) -> Res<Value> {
        let con = self.con();
        let mut q = con.prepare("SELECT key, video_id, duration, views, error FROM videos").map_err(err)?;
        let rows = q
            .query_map([], |r| {
                let summary = json!([
                    r.get::<_, Option<String>>(1)?, r.get::<_, Option<f64>>(2)?, r.get::<_, Option<i64>>(3)?, r.get::<_, Option<String>>(4)?
                ]);
                Ok((r.get::<_, String>(0)?, summary))
            })
            .map_err(err)?;
        Ok(Value::Object(rows.collect::<Result<_, _>>().map_err(err)?))
    }

    // ---- Spotify との対応 ----

    /// None: まだ調べていない / Some(None): Spotify に無い
    pub fn spotify(&self, key: &str, version: i64) -> Option<Option<(String, f64)>> {
        self.con()
            .query_row("SELECT uri, duration FROM spotify WHERE key=? AND version=?", params![key, version], |r| {
                Ok(r.get::<_, Option<String>>(0)?.zip(r.get::<_, Option<f64>>(1)?))
            })
            .ok()
    }

    pub fn save_spotify(&self, key: &str, hit: Option<&(String, f64)>, version: i64) -> Res<()> {
        self.con()
            .execute("INSERT OR REPLACE INTO spotify VALUES (?,?,?,?)", params![key, hit.map(|h| &h.0), hit.map(|h| h.1), version])
            .map(drop)
            .map_err(err)
    }

    /// Spotify にあると分かっている曲（YouTube で見つからなくても流せる）: key -> 長さ
    pub fn spotify_lengths(&self) -> Res<HashMap<String, Option<f64>>> {
        let con = self.con();
        let mut q = con.prepare("SELECT key, duration FROM spotify WHERE uri IS NOT NULL").map_err(err)?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    pub fn no_spotify(&self, key: &str) -> bool {
        self.con().query_row("SELECT no_spotify FROM song_prefs WHERE key=?", [key], |r| r.get(0)).unwrap_or(false)
    }

    pub fn set_no_spotify(&self, key: &str, on: bool) -> Res<()> {
        self.con().execute("INSERT OR REPLACE INTO song_prefs VALUES (?,?)", params![key, on]).map(drop).map_err(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(n: &str) -> Song {
        Song { key: song_key(n, "A"), title: n.into(), artist: "A".into() }
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rythlab-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn プレイリストの追加_並び替え_書き出し() {
        let db = Db::open(&temp("playlist")).unwrap();
        let (a, b, c) = (song("a"), song("b"), song("c"));
        for s in [&a, &b, &c] {
            db.set_like(s, true).unwrap(); // 曲データが無いときは、いいねから曲名を引く
        }
        let id = db.create_playlist("夜", &[a.clone()]).unwrap();
        let keys = [&a, &b, &c, &b].map(|s| s.key.clone());
        assert_eq!(db.add_to_playlist(id, &keys).unwrap(), 2);
        db.arrange_playlist(id, &[c.key.clone(), a.key.clone()]).unwrap();
        let titles = |id| db.playlist_songs(id).unwrap().into_iter().map(|s| s.title).collect::<Vec<_>>();
        assert_eq!(titles(id), ["c", "a"]);
        let text = Db::export_playlist("夜", &db.playlist_songs(id).unwrap());
        let (copy, n) = db.import_playlist(&text).unwrap();
        assert_eq!((n, titles(copy), db.playlist_name(copy).unwrap()), (2, titles(id), "夜".into()));
        db.delete_playlist(id).unwrap();
        assert!(db.playlist_songs(id).unwrap().is_empty());
        assert!(db.import_playlist("{}").is_err());
    }

    #[test]
    fn 聴いた曲は履歴を消すまで残る() {
        let dir = temp("heard");
        let db = Db::open(&dir).unwrap();
        for s in [song("a"), song("b"), song("a")] {
            db.add_history(&s).unwrap();
        }
        drop(db);
        let db = Db::open(&dir).unwrap();
        let heard = db.heard().unwrap();
        assert_eq!((&heard[&song("a").key][0], &heard[&song("b").key][0]), (&json!(2), &json!(1)));
        db.clear_history().unwrap();
        assert_eq!(db.heard().unwrap(), json!({}));
    }

    #[test]
    fn アーティストの状態は表記が違っても1つ() {
        let db = Db::open(&temp("artist-state")).unwrap();
        db.set_artist_state("DJ Noriken", Some("muted")).unwrap();
        db.set_artist_state("ＤＪ noriken", Some("deleted")).unwrap();
        assert_eq!(db.artist_states().unwrap(), [("ＤＪ noriken".to_string(), "deleted".to_string())]);
        assert!(db.set_artist_state("x", Some("?")).is_err());
        db.set_artist_state("DJ Noriken", None).unwrap();
        assert!(db.artist_states().unwrap().is_empty());
    }

    #[test]
    fn おすすめの除外は範囲ごとに残り_プレイリストと一緒に消える() {
        let dir = temp("rec-blocks");
        let db = Db::open(&dir).unwrap();
        let id = db.create_playlist("夜", &[]).unwrap();
        db.set_rec_block("", "artist", "a", "A", true).unwrap();
        db.set_rec_block(&id.to_string(), "song", "k", "曲", true).unwrap();
        assert!(db.set_rec_block("", "?", "k", "x", true).is_err());
        drop(db);
        let db = Db::open(&dir).unwrap();
        assert_eq!(db.rec_blocks().unwrap().len(), 2);
        db.delete_playlist(id).unwrap();
        assert_eq!(db.rec_blocks().unwrap().len(), 1);
        db.set_rec_block("", "artist", "a", "A", false).unwrap();
        assert!(db.rec_blocks().unwrap().is_empty());
    }

    #[test]
    fn 試作のデータを一度だけ取り込む() {
        let dir = temp("migrate");
        std::fs::write(dir.join("likes.json"), r#"{"z":{"title":"1","artist":"x"},"a":{"title":"2","artist":"y"}}"#).unwrap();
        let db = Db::open(&dir).unwrap();
        assert_eq!(db.likes().unwrap().iter().map(|s| s.key.as_str()).collect::<Vec<_>>(), ["z", "a"]);
        db.set_like(&db.find_song("z").unwrap(), false).unwrap();
        drop(db);
        assert_eq!(Db::open(&dir).unwrap().likes().unwrap().len(), 1); // 外したいいねは戻らない
    }
}
