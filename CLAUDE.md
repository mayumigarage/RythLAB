# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## プロジェクト

RythLAB Win版は、個人で使う Windows アプリ（音ゲー曲と、そのアーティストの曲を聴く）。卒制の Android 版（別リポジトリ `25cm0109-OD/RythLAB`）とは別物で、Win版で仕様を固めてから卒制版に持ち帰る。ドキュメント・コメント・コミットメッセージは日本語。

アプリ本体は `app/`（Tauri v2）。ほかに曲データの取得・集計スクリプト（`db/import/`）、企画文書（`docs/`）、ショート再生の試作（`prototype/shorts/`。アプリに移植済み）がある。lint の仕組みはまだない。

文書中の `db/schema.sql`、`db-design.md`、`feature-list.md`、`generate_import_sql.py` などは卒制版リポジトリのもので、ここには存在しない。

## コマンド

Python は標準ライブラリのみ。取得には外部コマンドの `curl` を使う。文書は `python3` と書いているが、Windows では `python` の場合がある。

```
python db/import/fetch_other_games.py                # 公式サイトから: 太鼓・SDVX・DDR・jubeat・WACCA・グルコス
python db/import/fetch_other_games.py ddr            # 1機種だけ取得 (taiko | sdvx | ddr | jubeat | wacca | gc)
python db/import/fetch_unofficial_games.py           # 非公式データから: iidx | prsk | musedash | arcaea | phigros | cytus2 | deemo | bof | osu
python db/import/fetch_unofficial_games.py bof       # BOF (BMS OF FIGHTERS) の曲だけ。BMS Search の API から、約5分
python db/import/fetch_unofficial_games.py osu       # osu! の Featured Artist（オリジナル曲のみ）だけ。約10分
python db/import/count_artists.py                    # 18タイトルのアーティスト別曲数を集計
python db/import/build_song_browser.py               # 機種ごとのジャンル・曲リストを見る HTML を raw_local/song_browser.html に出力
python db/import/build_album_browser.py             # 同人アルバムのジャケット付き一覧を raw_local/album_browser.html に出力
python db/import/find_new_albums.py ids             # 確定アーティストの Apple の ID を db/import/apple_artists.json に追記
python db/import/find_new_albums.py albums          # 参加アルバム (Various Artists) の候補を raw_local/new_albums.md に出力
python db/import/find_circle_albums.py labels       # 同人レーベル (circle_sources.json) の MusicBrainz ID を決める
python db/import/find_circle_albums.py artists      # 確定アーティストの MusicBrainz ID を mb_artists.json に追記
python db/import/find_circle_albums.py albums       # 同人レーベル・企画盤のアルバムを raw_local/circle_albums.md に出力 (--max で曲目取得数、--from で経路。参加アルバムは既定で除く)
python db/import/build_app_db.py                    # アプリが読む曲 DB raw_local/catalog.db を作る（取得済みの JSON から。ネットには出ない）
python db/import/fetch_artist.py "t+pazolite"        # 1組の全曲を Apple と MusicBrainz から取り、catalog.db に足す（2〜3分。アプリがアーティストを開いたときに呼ぶ）
python db/import/fetch_artist.py --find "名前"       # 手動で追加するときの候補だけを出す。選んだ ID は --apple・--mb で渡す
python db/import/similar_artists.py "t+pazolite"     # 似ているアーティストを ListenBrainz から取る（おすすめ用。アプリが呼ぶ）
python prototype/shorts/server.py                   # ショート再生の試作。http://localhost:8765/ を開く（曲一覧は /songs。yt-dlp が要る）
```

アプリ（`app/` で実行。Rust・Node.js・VS の C++ ツール・yt-dlp が要る）:

```
npm install            # 初回だけ
npm run dev            # 開発用に起動
npm run build          # app/src-tauri/target/release/rythlab.exe を作る
cd src-tauri && cargo test            # 全テスト。1つだけなら cargo test <名前の一部>
```

`prototype/shorts/` は Tauri の環境ができるまでの試作（Python 標準ライブラリのサーバー + ショート再生の `index.html` + 曲一覧の `songs.html`）。曲リストは `count_artists.rows()` と `raw_local/circle_songs.json` を使い、動画情報を `raw_local/shorts_cache.json`、サビ記録を `raw_local/chorus_marks.json`、いいね（プレイリスト）を `raw_local/likes.json` に保存する。`.env` に `SPOTIFY_CLIENT_ID`・`SPOTIFY_CLIENT_SECRET`・`SPOTIFY_SOLOIST_KEY`・`SOLOIST_PATH` があると Spotify で再生する（曲との対応は `raw_local/spotify_cache.json`。初回は `server.py --pair` でログイン）。

`count_artists.py` は `raw_local/` に上の2つの取得スクリプトの JSON がすべてそろっていないと動かない。`raw_local/` はコミットしないので、クローン直後は先に取得が必要。`find_new_albums.py` は `count_artists.py` の出力と `docs/artist-candidates.md` の `[x]` を使う。

## アプリの構成（`app/`）

- `src-tauri/src/`: `main.rs`（画面から呼ぶコマンド）、`db.rs`（保存データ）、`youtube.rs`（yt-dlp）、`pick.rs`（動画選び）、`spotify.rs`（検索と Soloist の起動）と `spotify/export.rs`（いいね・プレイリストの書き出し。利用者のログインは PKCE）、`stream.rs`（音声の中継 `http://stream.localhost/yt/<key>`）、`local.rs`（ローカルファイル）、`text.rs`（表記寄せと曲の ID）。
- `ui/`: ビルド無しの素の HTML / CSS / ES モジュール。`store.js`（データと設定）、`player.js`（再生。ショートと通常再生で共用）、`shorts.js`、`songs.js`（曲の一覧とメニュー）、`filters.js`（くわしい絞り込み。条件の判定と小窓。一覧とショートで共用）、`views.js`（曲・アルバム・いいね・プレイリスト・履歴・設定）、`main.js`（全体）。要素は `dom.js` の `h()` で作り、`innerHTML` は使わない。
- ショートのジャンル・同人レーベルの切り替えと、複数アーティストのまぜ方は `feed.js`（画面に触らない。`node --test app/ui/test/feed.test.mjs`）。
- おすすめ: `recommend.js`（点数づけ。画面に触らない。`node --test app/ui/test/recommend.test.mjs`）と `recs.js`（いいね・プレイリストの下の欄）。除外は `user.db` の `rec_blocks`、似ている人の保存は `raw_local/similar_artists.json`。
- Mac（Apple Silicon）でもビルドする。画面は WebKit になるので、中継の URL は `convertFileSrc` で作り、修飾キーは ⌘ も受ける。OS で違う所は `cfg` で分ける（Python のコマンド名、yt-dlp の音声の形式、Soloist のデータの場所）。手順は `README.md` の「Mac で使う」。
- データは `raw_local/` の2つの SQLite。`catalog.db` は曲データ（`build_app_db.py` で作り直せる）、`user.db` はいいね・プレイリスト・サビ記録・動画の対応・履歴・設定・無効や削除にしたアーティスト（**作り直せないので消さない**）。`user.db` は初回起動時に試作の JSON を一度だけ取り込む。以後、試作とは共有しない。
- 曲の ID は `build_app_db.py` の `song_key` と `text.rs` の `song_key` で同じ計算。動画選びは `pick_video.py` と `pick.rs` が同じ判定。変えるときは両方直す。動画の選び方を変えたら `PICK_VERSION` も上げる。
- ローカルファイル: 設定で機種ごとにフォルダを指定でき（`user.db` の設定 `game_folders`）、`local.rs` の `scan_game` がその機種の曲とファイル名の曲名、合わなければタグ（lofty で読むタイトル・アーティスト）で対応づける。ローカルにある曲は再生元の設定に関わらず最優先で流す（無い曲だけ Spotify・YouTube）。
- 動作確認で自分のデータを使いたくないときは、環境変数 `RYTHLAB_DATA`（データの場所）・`RYTHLAB_ENV`（.env）で別の場所を指す。

## データの流れ

1. `db/import/raw/` (コミット済み): CHUNITHM (`chunirec`) / maimai / オンゲキの JSON。UTF-8 BOM 付き (`utf-8-sig` で読む)。曲は `meta` と `data` (譜面) を持つ。
2. `db/import/raw_local/` (gitignore): `fetch_other_games.py`（公式サイト）と `fetch_unofficial_games.py`（非公式データ）が取得する `{title, artist, genres}` の JSON と、集計結果の `artist_counts.csv`。
3. `count_artists.py`: 両方を読み、連名を分割し、表記を NFKC + 空白除去 + casefold で寄せて集計する。別名義（かめりあ / Camellia など）は統合しない。
4. `build_app_db.py`: 機種収録曲・同人曲・関連曲（`artist_songs.json` の「曲名一致」だけ）、アプリで選んだアーティストの全曲（`raw_local/artist_full/`。`fetch_artist.py` が作る。ある人は `artist_songs.json` の代わりに使う）を1つにまとめ、アプリ用の `catalog.db` を作る。
5. `docs/artist-candidates*.md`: 集計結果をもとに**人が確認して** `[x]` を付ける候補表。確定欄を勝手に変えない。

「対象曲」は、ポップス系・ボカロ系のジャンルの曲を除いた曲（オリジナル系のジャンルも持つ曲は残す。ジャンル情報が無いタイトルは全曲が対象。2026-12-09 決定）。機種ごとの除外ジャンルは `count_artists.py` の `EXCLUDE_GENRES`・`KEEP_GENRES` にある。変えるときは `docs/decisions.md` と `docs/artist-candidates-all.md` の記述も合わせる。

## 制約

- 曲データは公式サイトのスクレイピングも可だが、相手に負荷をかけない（`WAIT` の間隔を縮めない）。
- Win版は個人利用が原則なので、取得元の利用規約は気にしなくてよい（2026-12-09 決定）。ただし robots.txt で拒否されている取得元（remywiki.com、v-archive.net の `/db/` `/api/`）は従来どおり使わない。
- BMS（BGA付きの自作譜面）は全曲ではなく、BOF（BMS OF FIGHTERS）の曲だけを対象にする（2026-12-11 決定）。G2R2014・G2R2018・大血戦は含め、FOON 部門や前哨戦などのおまけ企画は含めない。
- osu! も対象タイトルに含めるが、オリジナル曲のみ。osu! の Featured Artist（osu! 公認のオリジナル曲）だけを取り、一般の譜面（ライセンス曲・カバー）は取らない（2026-12-09 決定）。
- 取得した曲リスト（`raw_local/`）はコミットしない。
- 営利利用・配布・公開はしない。ジャケット画像と BPM は Win版では使ってよいが、卒制版の DB には入れない。
- 接続情報やキーは `.env` に置く。

## 構成の決定事項

- Tauri **v2**（v1 の書き方を混ぜない）。yt-dlp の音声の再生・途中から再生・自動再生を Windows 上の Tauri で確認済み（2026-12-14）なので、Electron にはしない。
- 曲 DB は、とりあえずローカルの SQLite（上記）を使う（2026-12-14 決定。ロリポップ MySQL に移すかは未定。卒制版の DB とは分ける）。`artists` テーブルで表記ゆれを束ね、「機種収録曲」と「関連曲」を区別する。
- YouTube の動画 ID と音声は yt-dlp で取得し、アプリ自身のプレーヤーで再生する（埋め込みは使わない。2026-12-09 決定）。再生は Spotify が基本で、無い曲を yt-dlp にする（2026-12-11 決定。公式の Spotify Soloist + Web API。Premium が前提。規約に反することは承知の上）。Spotify が止められても YouTube だけで使える状態を保つ。Spotify の検索結果の中身は AI に読ませない（コンソール・ログに出さない）。

## 文書

作業前に確認し、状況が変わったら更新する。

- `docs/decisions.md`: 決定事項と理由、未決定の項目。取り消した決定は打ち消し線で残す。理由が分からないものは「未記入」とし、推測で埋めない。
- `docs/progress.md`: 済んだことと次にやること。
- `docs/win-plan.md`: Win版のやることリスト。
- `docs/rhythm-game-catalog.md`: 対象機種の候補と曲リストの取得元の調査。
