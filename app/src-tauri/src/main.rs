//! RythLAB Win版。画面は ../ui、保存データは db/import/raw_local/ の catalog.db と user.db。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod local;
mod pick;
mod spotify;
mod stream;
mod text;
mod youtube;

use db::{err, Db, Res, Song};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const PYTHON: &str = if cfg!(windows) { "python" } else { "python3" };
const SAME_LENGTH: f64 = 3.0; // 長さの差がこの秒数以内なら、YouTube と Spotify の再生位置は同じとみなす

pub struct App {
    root: PathBuf,
    db: Db,
    http: reqwest::Client,
    youtube: youtube::YouTube,
    spotify: spotify::Spotify,
    local: RwLock<Local>,
}

/// 見つかったローカルファイル。files は曲の ID から、counts は機種ごとの数。
#[derive(Default)]
pub struct Local {
    files: HashMap<String, local::LocalFile>,
    counts: HashMap<String, usize>,
}

type Ctx<'a> = State<'a, Arc<App>>;

impl App {
    /// 個人用のアプリなので、ビルドしたリポジトリの中のデータをそのまま使う。
    /// 別の場所を使うときは RYTHLAB_ROOT（リポジトリ）・RYTHLAB_DATA（データ）・RYTHLAB_ENV（.env）で指定する。
    fn open() -> Res<App> {
        let path = |name: &str, default: PathBuf| std::env::var_os(name).map(PathBuf::from).unwrap_or(default);
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).unwrap_or(Path::new(".")).to_path_buf();
        let root = path("RYTHLAB_ROOT", repo);
        let data = path("RYTHLAB_DATA", root.join("db").join("import").join("raw_local"));
        let env = path("RYTHLAB_ENV", root.join(".env"));
        let http = reqwest::Client::builder().connect_timeout(std::time::Duration::from_secs(20)).build().map_err(err)?;
        let app = App {
            db: Db::open(&data)?,
            youtube: youtube::YouTube::new(),
            spotify: spotify::Spotify::new(&env, http.clone()),
            local: RwLock::default(),
            http,
            root,
        };
        app.rescan_local();
        Ok(app)
    }

    /// 機種ごとに指定したフォルダ（設定 game_folders）と、曲データのフォルダの local_music を読み直す。
    /// 同じ曲は、機種のフォルダを先にする。
    fn rescan_local(&self) {
        let mut found = Local::default();
        for (game, folder) in self.game_folders() {
            let files = local::scan_game(Path::new(&folder), &self.db.game_songs(&game));
            found.counts.insert(game, files.len());
            for (key, f) in files {
                found.files.entry(key).or_insert(f);
            }
        }
        for (key, f) in local::scan(&self.db.data_dir.join("local_music")) {
            found.files.entry(key).or_insert(f);
        }
        *self.local.write().unwrap() = found;
    }

    /// 機種名 -> フォルダ（並びは機種名順）
    fn game_folders(&self) -> std::collections::BTreeMap<String, String> {
        self.db.setting("game_folders").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    fn has_local(&self, key: &str) -> bool {
        self.local.read().unwrap().files.contains_key(key)
    }

    /// 画面に渡すローカルの状態: 曲・機種ごとのフォルダと見つかった数
    fn local_json(&self) -> Value {
        let l = self.local.read().unwrap();
        let songs: Vec<&Song> = l.files.values().map(|f| &f.song).collect();
        let folders: Vec<Value> = self.game_folders().into_iter()
            .map(|(game, path)| json!({"game": game, "path": path, "count": l.counts.get(&game).copied().unwrap_or(0)}))
            .collect();
        json!({"songs": songs, "folders": folders})
    }

    fn find_song(&self, key: &str) -> Res<Song> {
        self.db
            .find_song(key)
            .or_else(|| self.local.read().unwrap().files.get(key).map(|f| f.song.clone()))
            .ok_or_else(|| "曲が見つかりません".into())
    }

    /// 記録したサビ位置。別の音源で記録したものは、長さがほぼ同じときだけ使う（ずれるため）。
    fn chorus_for(&self, key: &str, source: &str, duration: f64) -> Option<f64> {
        let (sec, marked_on, length) = self.db.chorus(key)?;
        let same = length.is_some_and(|l| duration > 0.0 && (l - duration).abs() <= SAME_LENGTH);
        (marked_on == source || same).then_some(sec)
    }
}

// ---- 読み込み ----

/// 曲データ。全曲で十数MBになるので、別の命令に分けて一度だけ読む。
#[tauri::command(async)]
fn load_catalog(app: Ctx) -> Res<Value> {
    app.db.catalog_json()
}

#[tauri::command(async)]
fn load_user(app: Ctx) -> Res<Value> {
    Ok(json!({
        "settings": app.db.settings()?,
        "likes": app.db.likes()?,
        "playlists": app.db.playlists()?,
        "chorus": app.db.chorus_keys()?,
        "heard": app.db.heard()?,
        "videos": app.db.video_summaries()?,
        "on_spotify": app.db.spotify_lengths()?,
        "local": app.local_json(),
        "artist_states": app.db.artist_states()?,
        "rec_blocks": app.db.rec_blocks()?,
        "spotify_reason": app.spotify.unavailable_reason(),
    }))
}

#[tauri::command(async)]
fn set_setting(app: Ctx, name: String, value: String) -> Res<()> {
    app.db.set_setting(&name, &value)
}

#[tauri::command(async)]
fn song_detail(app: Ctx, key: String) -> Res<Value> {
    app.db.song_detail(&key)
}

// ---- 再生 ----

/// 再生に必要な情報。source は spotify（無い曲は YouTube）/ youtube / local。
#[tauri::command]
async fn resolve(app: Ctx<'_>, key: String, source: String) -> Res<Value> {
    let song = app.find_song(&key)?;
    // ローカルファイルがある曲は、再生元の設定に関わらずそれを使う（Spotify・YouTube は探さない）
    if app.has_local(&key) {
        return Ok(json!({"local": {"chorus": app.chorus_for(&key, "local", 0.0)}}));
    }
    if source == "local" {
        return Ok(json!({"error": "ローカルファイルがありません"}));
    }
    // Spotify の曲でも YouTube を調べる（よく聴かれる所と、再生に失敗したときの代わり）
    let spotify = async {
        match source.as_str() {
            "spotify" => app.spotify.find(&app.db, &song).await,
            _ => None,
        }
    };
    let (hit, video) = tokio::join!(spotify, app.youtube.resolve(&app.db, &song));
    let mut out = json!({});
    let mut peaks = (0.0, vec![], vec![]);
    match video {
        Ok((v, _)) => {
            out["youtube"] = json!({
                "video_id": v.video_id, "title": v.title, "channel": v.channel, "duration": v.duration, "views": v.views,
                "peaks": v.peaks, "heatmap": v.heatmap, "chorus": app.chorus_for(&key, "youtube", v.duration),
            });
            peaks = (v.duration, v.peaks, v.heatmap);
        }
        Err(e) => out["error"] = json!(e),
    }
    if let Some((uri, duration)) = hit {
        let same = peaks.0 > 0.0 && (peaks.0 - duration).abs() <= SAME_LENGTH;
        let (p, h) = if same { (peaks.1, peaks.2) } else { Default::default() };
        out["spotify"] = json!({"uri": uri, "duration": duration, "peaks": p, "heatmap": h,
                                "chorus": app.chorus_for(&key, "spotify", duration)});
    }
    Ok(out)
}

#[tauri::command]
async fn spotify_player(app: Ctx<'_>) -> Res<String> {
    app.spotify.player_url().await
}

#[tauri::command]
async fn spotify_pair(app: Ctx<'_>) -> Res<()> {
    app.spotify.pair().await
}

#[tauri::command(async)]
fn set_chorus(app: Ctx, key: String, sec: Option<f64>, source: String, duration: Option<f64>) -> Res<()> {
    app.db.set_chorus(&app.find_song(&key)?, sec, &source, duration)
}

#[tauri::command(async)]
fn set_like(app: Ctx, key: String, liked: bool) -> Res<()> {
    app.db.set_like(&app.find_song(&key)?, liked)
}

#[tauri::command(async)]
fn add_history(app: Ctx, key: String) -> Res<()> {
    app.db.add_history(&app.find_song(&key)?)
}

#[tauri::command(async)]
fn load_history(app: Ctx) -> Res<Vec<Value>> {
    app.db.history()
}

#[tauri::command(async)]
fn clear_history(app: Ctx) -> Res<()> {
    app.db.clear_history()
}

// ---- 動画の選び直し ----

#[tauri::command]
async fn search_videos(app: Ctx<'_>, key: String, query: String) -> Res<Value> {
    let song = app.find_song(&key)?;
    let query = if query.trim().is_empty() { format!("{} {}", song.artist, song.title) } else { query };
    let list = app.youtube.search(&query).await?;
    Ok(list
        .iter()
        .map(|e| json!({"id": e.id, "title": e.title, "channel": e.channel, "duration": e.duration, "views": e.view_count,
                        "gameplay": pick::is_gameplay(e.title.as_deref().unwrap_or(""), &song.title, &song.artist)}))
        .collect())
}

#[tauri::command]
async fn pin_video(app: Ctx<'_>, key: String, video_id: String) -> Res<()> {
    let ok = video_id.len() == 11 && video_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err("動画の URL か ID が正しくありません".into());
    }
    app.youtube.pin(&app.db, &app.find_song(&key)?.key, &video_id).await
}

/// 保存した動画を忘れて、次に再生するとき探し直す。
#[tauri::command(async)]
fn forget_video(app: Ctx, key: String) -> Res<()> {
    app.youtube.drop_stream(&key);
    app.db.forget_video(&key)
}

#[tauri::command(async)]
fn set_no_spotify(app: Ctx, key: String, on: bool) -> Res<()> {
    app.db.set_no_spotify(&key, on)
}

// ---- プレイリスト ----

#[tauri::command(async)]
fn create_playlist(app: Ctx, name: String, keys: Vec<String>) -> Res<i64> {
    let id = app.db.create_playlist(&name, &[])?;
    add_songs(&app, id, &keys)?;
    Ok(id)
}

fn add_songs(app: &App, id: i64, keys: &[String]) -> Res<usize> {
    app.db.add_to_playlist(id, keys)
}

#[tauri::command(async)]
fn add_to_playlist(app: Ctx, id: i64, keys: Vec<String>) -> Res<usize> {
    add_songs(&app, id, &keys)
}

#[tauri::command(async)]
fn arrange_playlist(app: Ctx, id: i64, keys: Vec<String>) -> Res<()> {
    app.db.arrange_playlist(id, &keys)
}

#[tauri::command(async)]
fn rename_playlist(app: Ctx, id: i64, name: String) -> Res<()> {
    app.db.rename_playlist(id, &name)
}

#[tauri::command(async)]
fn delete_playlist(app: Ctx, id: i64) -> Res<()> {
    app.db.delete_playlist(id)
}

#[tauri::command(async)]
fn load_playlists(app: Ctx) -> Res<Vec<Value>> {
    app.db.playlists()
}

/// id が無いときは「いいね」を書き出す。保存したら true、やめたら false。
#[tauri::command]
async fn export_playlist(handle: tauri::AppHandle, app: Ctx<'_>, id: Option<i64>) -> Res<bool> {
    let (name, songs) = match id {
        Some(id) => (app.db.playlist_name(id)?, app.db.playlist_songs(id)?),
        None => ("いいね".to_string(), app.db.likes()?),
    };
    let file_name: String = name.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let picked = handle
        .dialog()
        .file()
        .set_file_name(format!("{file_name}.json"))
        .add_filter("プレイリスト", &["json"])
        .blocking_save_file();
    let Some(path) = picked else { return Ok(false) };
    std::fs::write(path.into_path().map_err(err)?, Db::export_playlist(&name, &songs)).map_err(err)?;
    Ok(true)
}

/// id が無いときは「いいね」を、Spotify の非公開プレイリストにする。前に書き出した先があれば中身を置き換える。
#[tauri::command]
async fn export_spotify(handle: tauri::AppHandle, app: Ctx<'_>, id: Option<i64>, progress: tauri::ipc::Channel<String>) -> Res<Value> {
    let (scope, name, songs) = match id {
        Some(id) => (id.to_string(), app.db.playlist_name(id)?, app.db.playlist_songs(id)?),
        None => {
            let mut likes = app.db.likes()?;
            likes.reverse(); // 画面と同じ、新しい順
            ("likes".into(), "RythLAB いいね".into(), likes)
        }
    };
    let open = |url: &str| handle.opener().open_url(url, None::<&str>).map_err(err);
    let report = |text: String| drop(progress.send(text));
    app.spotify.export(&app.db, &scope, &name, &songs, open, report).await
}

#[tauri::command(async)]
fn import_playlist(app: Ctx, text: String) -> Res<Value> {
    let (id, count) = app.db.import_playlist(&text)?;
    Ok(json!({"id": id, "count": count}))
}

// ---- 道具 ----

#[tauri::command]
async fn tool_status(app: Ctx<'_>) -> Res<Value> {
    let ytdlp = youtube::run("yt-dlp", &["--version"], 30).await.map(|r| r.1.trim().to_string());
    Ok(json!({
        "ytdlp": ytdlp.as_ref().ok(), "ytdlp_error": ytdlp.as_ref().err(),
        "data_dir": app.db.data_dir.to_string_lossy(), "local": app.local.read().unwrap().files.len(),
    }))
}

#[tauri::command]
async fn update_ytdlp() -> Res<String> {
    let (ok, out, e) = youtube::run("yt-dlp", &["-U"], 300).await?;
    let text = if ok { out } else { e };
    let last = text.trim().lines().last().unwrap_or("").to_string();
    if ok { Ok(last) } else { Err(last) }
}

/// 取得済みの曲リストから catalog.db を作り直す（ネットからは取らない）。
#[tauri::command]
async fn rebuild_catalog(app: Ctx<'_>) -> Res<String> {
    let script = app.root.join("db").join("import").join("build_app_db.py");
    let out = app.db.data_dir.join("catalog.db");
    let args = [script.to_string_lossy().into_owned(), "--out".into(), out.to_string_lossy().into_owned()];
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (ok, stdout, stderr) = youtube::run(PYTHON, &args, 300).await?;
    let last = |s: &str| s.trim().lines().last().unwrap_or("").to_string();
    if ok { Ok(last(&stdout)) } else { Err(format!("曲データを作れませんでした: {}", last(&stderr))) }
}

/// 1組のアーティストの全曲を取って、曲データに足す（1〜3分かかる）。progress に途中経過を送り、その人の曲を返す。
/// apple・mb は人が選んだ ID（カンマ区切り）。無ければ曲名の一致で本人を決める。
#[tauri::command]
async fn fetch_artist(app: Ctx<'_>, name: String, apple: Option<String>, mb: Option<String>, auto_apple: Option<bool>, progress: tauri::ipc::Channel<String>) -> Res<Value> {
    let (apple, mb) = (apple.unwrap_or_default(), mb.unwrap_or_default());
    let mut args = vec!["--apple", apple.as_str(), "--mb", mb.as_str()];
    if auto_apple == Some(true) {
        args.push("--auto-apple");
    }
    args.extend(["--", name.as_str()]);
    run_script(&app, "fetch_artist.py", &args, progress).await
}

/// 手動で追加するときの候補（同名の別人がいるので、本人は人が選ぶ）。
#[tauri::command]
async fn find_artists(app: Ctx<'_>, name: String, progress: tauri::ipc::Channel<String>) -> Res<Value> {
    run_script(&app, "fetch_artist.py", &["--find", "--", &name], progress).await
}

#[tauri::command(async)]
fn set_artist_state(app: Ctx, name: String, state: Option<String>) -> Res<()> {
    app.db.set_artist_state(&name, state.as_deref())
}

/// おすすめ用: names に似ているアーティストを返す（取得済みの分は保存してある結果を使う）。
#[tauri::command]
async fn similar_artists(app: Ctx<'_>, names: Vec<String>, progress: tauri::ipc::Channel<String>) -> Res<Value> {
    let mut args = vec!["--"];
    args.extend(names.iter().map(String::as_str));
    run_script(&app, "similar_artists.py", &args, progress).await
}

#[tauri::command(async)]
fn set_rec_block(app: Ctx, scope: String, kind: String, key: String, name: String, on: bool) -> Res<()> {
    app.db.set_rec_block(&scope, &kind, &key, &name, on)
}

/// db/import のスクリプトを動かし、途中の行は progress に送って、最後の行の JSON を返す。
async fn run_script(app: &App, file: &str, args: &[&str], progress: tauri::ipc::Channel<String>) -> Res<Value> {
    let script = app.root.join("db").join("import").join(file);
    let (script, data) = (script.to_string_lossy(), app.db.data_dir.to_string_lossy());
    let last = youtube::run_lines(PYTHON, &[&[&*script, "--data", &*data], args].concat(), 1800, |l| {
        if !l.starts_with('{') {
            let _ = progress.send(l.to_string());
        }
    })
    .await?;
    serde_json::from_str(&last).map_err(|_| "取得の結果を読めませんでした".into())
}

#[tauri::command(async)]
fn open_url(handle: tauri::AppHandle, url: String) -> Res<()> {
    if !url.starts_with("https://") {
        return Err("開けない URL です".into());
    }
    handle.opener().open_url(url, None::<&str>).map_err(err)
}

/// 機種のフォルダを選んで保存し、読み直す。選ばなかったら false。
#[tauri::command]
async fn pick_game_folder(handle: tauri::AppHandle, app: Ctx<'_>, game: String) -> Res<bool> {
    let Some(path) = handle.dialog().file().set_title(format!("{game} の音楽フォルダ")).blocking_pick_folder() else { return Ok(false) };
    let path = path.into_path().map_err(err)?;
    let mut folders = app.game_folders();
    folders.insert(game, path.to_string_lossy().into_owned());
    app.db.set_setting("game_folders", &serde_json::to_string(&folders).map_err(err)?)?;
    app.rescan_local();
    Ok(true)
}

/// フォルダの指定を外す（ファイルには触らない）。
#[tauri::command(async)]
fn clear_game_folder(app: Ctx, game: String) -> Res<()> {
    let mut folders = app.game_folders();
    folders.remove(&game);
    app.db.set_setting("game_folders", &serde_json::to_string(&folders).map_err(err)?)?;
    app.rescan_local();
    Ok(())
}

/// フォルダの中身が変わったときに読み直す。
#[tauri::command(async)]
fn rescan_local(app: Ctx) -> Value {
    app.rescan_local();
    app.local_json()
}

#[tauri::command(async)]
fn local_state(app: Ctx) -> Value {
    app.local_json()
}

#[tauri::command(async)]
fn open_data_dir(handle: tauri::AppHandle, app: Ctx) -> Res<()> {
    handle.opener().open_path(app.db.data_dir.to_string_lossy(), None::<&str>).map_err(err)
}

/// Mac で Finder から起動したアプリにはシェルの PATH が渡らないので、yt-dlp と python3 の置き場所を足す。
#[cfg(target_os = "macos")]
fn extend_path() {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let mut dirs = vec![PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin"), home.join(".local/bin")];
    dirs.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()));
    if let Ok(path) = std::env::join_paths(dirs) {
        std::env::set_var("PATH", path);
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    extend_path();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|handle| {
            handle.manage(Arc::new(App::open()?));
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("stream", |ctx, request, responder| {
            let app = ctx.app_handle().state::<Arc<App>>().inner().clone();
            tauri::async_runtime::spawn(async move { responder.respond(stream::handle(&app, request).await) });
        })
        .invoke_handler(tauri::generate_handler![
            load_catalog, load_user, set_setting, song_detail, resolve, spotify_player, spotify_pair, set_chorus, set_like,
            add_history, load_history, clear_history, search_videos, pin_video, forget_video, set_no_spotify,
            create_playlist, add_to_playlist, arrange_playlist, rename_playlist, delete_playlist, load_playlists,
            export_playlist, export_spotify, import_playlist, tool_status, update_ytdlp, rebuild_catalog, fetch_artist, find_artists, set_artist_state, similar_artists, set_rec_block, open_url, open_data_dir,
            pick_game_folder, clear_game_folder, rescan_local, local_state,
        ])
        .build(tauri::generate_context!())
        .expect("RythLAB を起動できません")
        .run(|handle, event| {
            if let tauri::RunEvent::Exit = event {
                handle.state::<Arc<App>>().spotify.close();
            }
        });
}
