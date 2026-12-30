# Win版（mayumigarage/RythLAB）やることリスト

2026-12-02 作成。

## 位置づけ
- **卒制とは関係なく作る個人用の Windows アプリ**。卒制のスケジュール・レビュー・Issue管理には含めない。
- 個人利用が前提なので、卒制版ほど規約に厳しくしなくてよい（ただし配布・公開・営利利用はしない）。
- 流れ: **Win版で作りながら仕様を固める → ある程度決まったら卒制版（Android）を作る**。
- GitHub: アカウント `mayumigarage` に、リポジトリ `RythLAB` を作る（`mayumigarage/RythLAB`）。
- 作業場所: **家（Windows）と学校（Mac）の両方で作業する**。どちらも自分のPCなので、両方に mayumigarage の鍵・ログインを置いてよい。

## 開発環境（Mac と Windows の両方）
- ローカルのフォルダは卒制（`25cm0109-OD/RythLAB`、Mac では `Documents/GitHub/RizzLab(仮)`）と分ける。リポジトリ名が同じなので、Win版は `Documents/GitHub/RythLAB-win` のように別名でクローンする。
- 2台の間は GitHub で同期する（作業の終わりに push、始めに pull）。
- Mac・Windows それぞれで、Win版のリポジトリにだけ設定すること:
  - コミットの名前・メール（`git config user.name mayumigarage`、メールは GitHub の noreply アドレス）。何もしないと学校アカウントの名前で記録される。
  - push 用の SSH 鍵を mayumigarage 用に作り、`~/.ssh/config` でホスト名を分ける（例: `github-mayumi`）。リモートは `git@github-mayumi:mayumigarage/RythLAB.git`。
- 必要なもの:
  - 共通: Node.js、Rust（rustup）
  - Mac: Xcode Command Line Tools
  - Windows: Visual Studio Build Tools（C++）、WebView2（Windows 11 なら最初から入っている）
- Mac で開発したものは、Windows でも動作確認する（中身のブラウザが違うため）。exe のビルドは Windows で行う。

## Win版でゆるめてよいこと（卒制版との違い）
| 項目 | 卒制版 | Win版 |
|---|---|---|
| ジャケット画像（JSONの `img`） | 使わない（SEGAの権利物） | 個人で見るだけなら使ってよい |
| BPM | 取り込まない | 使ってもよい（並び替え・フィルタ等） |
| 曲DB | ロリポップ MySQL + API(PHP) | **とりあえずローカルDB（SQLite）を使う**（2026-12-14 決定。~~ロリポップ MySQL~~ から変更） |
| 曲データの取得方法 | 楽曲情報API（reiwa.f5.si）の JSON のみ | **JSON に限らず、スクレイピングなど何でも使ってよい**（個人用のため。2026-12-02 決定） |
| YouTube 動画の紐付け | 未定 | **yt-dlp を使う**（2026-12-02 決定） |
| 再生 | 未定 | **Spotify が基本、無い曲は yt-dlp の音声を自前プレーヤーで再生**（2026-12-11 決定） |
| 品質・UI | 発表できる品質 | 動けばよい。試すこと優先 |

- 変えないこと: 営利利用・配布・公開をしない。相手サイトに負荷をかけない（リクエストは間隔をあける。~~取得は1日1回程度にする~~ → 2026-12-04 に外した）。
- **Win版のDBは卒制版とは分ける**（2026-12-02 決定）。卒制版のDBに画像・BPMを入れないため（`CLAUDE.md`）。Win版は手元の SQLite なので、すでに分かれている（2026-12-14）。

## 0. 準備
- [x] GitHub `mayumigarage` アカウントで `RythLAB` リポジトリを作成（private。2026-12-04 決定）
- [ ] Mac・Windows それぞれで SSH 鍵・git の名前とメールを設定し、`RythLAB-win` としてクローン（上の「開発環境」参照）
- [ ] Mac・Windows それぞれに開発ツールを入れる
- [x] Tauri で yt-dlp の音声を再生できるか確認して技術スタックを確定する（2026-12-14 に Tauri で確定）（下の「技術スタック」参照）
- [ ] README と最低限のフォルダ構成を作る

## 1. 曲データ
- [x] 曲データを取得して**ローカルDB（SQLite）**に入れる（`build_app_db.py` が `catalog.db` を作る。譜面定数などは未対応）
  - まず reiwa.f5.si の JSON（CHUNITHM / オンゲキ / maimai）を使う
  - JSON で足りない情報（公式サイト由来の項目、他機種、譜面定数など）は、**スクレイピング等の他の方法で補ってよい**（個人用。負荷をかけないよう間隔をあける）
  - このリポジトリの `db/schema.sql` と `db/import/generate_import_sql.py` の考え方（機種横断の `songs` + 機種ごとの `game_songs` + `charts`）を流用する
  - Win版では画像キー・BPMも入れてよい
- [ ] 取得方法ごとの結果（取れた項目・手間・不安定さ）を記録する（卒制版の曲データ取得の判断材料）
- ~~Win版からロリポップ MySQL へどうつなぐか決める（API(PHP) 経由か、取り込みスクリプトから直接か）~~ → ローカルDBにしたので今は不要（2026-12-14）
- [x] 曲一覧・検索（曲名・機種・ジャンル。レベルでの絞り込みは未対応）
- [x] 曲詳細（機種・ジャンル・難易度・BPM。絵は YouTube のサムネと同人アルバムのジャケット）

## 2. 曲と YouTube 動画の紐付け（一番の課題）
- [x] 曲ごとに `youtube_video_id` を付ける方法を試す（再生するときに決めて `user.db` に保存）
  - **yt-dlp を使う**（方針）。検索（`ytsearch:曲名 機種名`）や公式チャンネル・再生リストの一括取得で、動画ID・タイトル・長さなどのメタデータを取り、`youtube_video_id` に入れる
    - API キー不要で、YouTube Data API のクォータ（1日約100曲）に縛られない
    - 検索結果の1位が正しいとは限らないので、タイトル・長さで絞り込み、怪しいものは手動で確認するUIを用意する
    - 大量に叩かない（間隔をあける・1日の件数を決める）
  - YouTube Data API の検索（1回100ユニット・1日1万ユニット → 1日約100曲が上限）は、yt-dlp がダメなときの代わり
  - 手動で貼り付けるUI（yt-dlp の結果を直す用）→ アプリの「動画を選び直す」
- [x] yt-dlp を Win版からどう呼ぶか決める（アプリから外部コマンドとして実行）（Tauri から外部コマンドとして実行する／取り込み用の別スクリプト（Python等）で事前に実行してDBに入れる）
- [x] 再生は **yt-dlp で取った音声（ストリームURLまたはキャッシュしたファイル）を `<audio>` で鳴らす**（2026-12-09 決定。~~IFrame Player API の埋め込み~~ は使わない）
  - 音声URLは数時間で失効する。再生のたびに引くか、ファイルにキャッシュするかを決める
  - yt-dlp は YouTube 側の変更で壊れるので、更新の手順（Tauri の sidecar なら同梱版の差し替え）を決める
  - 映像（MV・PV）も見たいなら `<video>` で映像付きストリームを取る（必要になってから）
- [ ] 削除済み・非公開・地域制限の動画の扱いを確認（埋め込み禁止は関係なくなる）

### Spotify（基本の再生元。2026-12-11 決定）
- Spotify にある曲は Spotify、無い曲は yt-dlp。Premium が前提。規約に反することは承知の上（`decisions.md`）
- [x] 再生方式を選ぶ → 公式の Spotify Soloist（別プログラムを起動して、ローカルの WebSocket で操作する）
- [x] 試作に組み込む（`prototype/shorts/spotify_source.py`・`spotify_player.js`。ダミーでの確認まで）
- [ ] 開発者アプリと Soloist の API キーを作り、`soloist.exe` を入れて、実際に鳴るか確認する
- [ ] 同人曲などが Spotify にどれくらいあるかを、使いながら確認する
- [ ] 曲に Spotify の URI を持たせる（`spotify_uri`。試作は `raw_local/spotify_cache.json`）
- [x] 曲一覧の画面も Spotify で再生できるようにする（本物の Spotify では未確認）
- [ ] 再生中の表示を整える（Developer Policy はジャケット・曲情報・Spotify の表記を求めている）

## 3. ショート再生
アプリに移植済み（`app/ui/js/shorts.js`。2026-12-14）。以下は試作のときの記録。

試作: `prototype/shorts/`（`python prototype/shorts/server.py` → http://localhost:8765/）。Tauri ができたら画面（`index.html`）を移し、サーバーの API を Tauri のコマンドに置き換える。チェックは試作で動いたもの（2026-12-10）。
- [x] 縦スワイプの代わりに **マウスホイール / ↑↓キー** で次の曲へ
- [x] サビ位置（`chorus_start_sec`）から再生（試作では `raw_local/chorus_marks.json` の記録位置から）
- [x] **よく聴かれる所から再生**（2026-12-10 決定。サビとは限らない）
  - yt-dlp で動画IDを取るときに、`heatmap` の山の位置も保存する（冒頭10%・末尾5%は除く）
  - ボタンで山の数秒前へ飛び、もう一度押すと次の山へ移る
  - `heatmap` が無い曲はボタンを押せなくする（音声解析は作らない）
- [x] **サビ位置を記録するUI**（再生中にボタン/キーで「ここがサビ」を保存）→ 自分で使いながら計測データを貯める
- [x] 再生できないときの処理（試作は自動でスキップ。音声URLの失効は取り直す）
- [ ] 次に流す曲の選び方（ランダム・機種・新曲など）を試す（試作は機種の絞り込み＋ランダム、サビ記録済みだけ、のみ）
- [ ] 一定秒数で次へ進む長さ（試作は 15/30/60秒/しない から選べる。既定30秒）を使いながら決める

## 4. プレイリスト
- [x] 作成・名前変更・削除
- [x] 曲の追加・並び替え・順番に再生
- [x] エクスポート／インポート（JSONファイル。共有方法の検討材料にする）

## 5. 同期再生（余裕があれば）
- [ ] 同期用サービスを1つ選んで試す（Firebase Realtime Database / Firestore / Supabase Realtime など）
- [ ] 卒制で決めた方式（入室時に再生位置を取得、曲が変わるたびに送信）がどれくらいズレるか確認
- [ ] PC 2台、または PC + 別ウィンドウで動作確認

## 技術スタック（2026-12-02 方針）
**Tauri v2 を第一候補にする。** 軽いのが理由。最初に yt-dlp の音声再生だけを確認し、ダメなら Electron にする（2026-12-09 に、確認する対象を YouTube 埋め込みから yt-dlp の音声に変更）。

### 最初にやる確認
- [x] Tauri v2 で空のアプリを作る
- [x] **Windows 上で** yt-dlp を呼べる（sidecar として同梱、または外部コマンド）ことを確認する
- [x] yt-dlp で取った音声URL（またはキャッシュしたファイル）が `<audio>` で再生できるか確認する
- [x] `currentTime` の指定で途中（サビ位置）から再生できるか確認する
- [x] 自動再生（クリックなしで次の曲を流す）ができるか確認する
- OK → Tauri に決定。NG で回避できない → Electron にする。
- 参考（埋め込みをやめたので不要になった確認）: IFrame Player API の `seekTo`・自動再生・Error 153

### Tauri で気をつけること
- ~~**YouTube 埋め込みのエラー**~~（2026-12-09 に埋め込みをやめたので対象外。以下は当時の記録）: Tauri の画面は `tauri://localhost` / `http://tauri.localhost` という独自URLで表示される。YouTube は埋め込み元（Referer/Origin）を見るため、再生エラー（Error 153 など）になる可能性がある。回避策は localhost プラグイン（ローカルサーバーから画面を出す）など。Electron ならヘッダー書き換えで回避しやすい。
- **Mac と Windows で挙動が違う**: 中身のブラウザが OS 標準（Windows = WebView2、Mac = WebKit）。Mac で動いても Windows で確認する。特に自動再生。
- **Windows 用 exe は Windows でビルドする**: Mac からは作りにくい。家の Windows か GitHub Actions でビルドする。
- **v1 と v2 の違い**: 2024年に v2 で書き方が大きく変わった。ネット記事や AI が v1 の書き方を出すことがあるので、AI には「Tauri v2 で」と必ず指定する。
- **Rust**: 裏側は Rust だが、DB（~~ロリポップ MySQL へは API 経由~~ → 2026-12-14 にローカルの SQLite に変更。Rust 側で読み書きする）・Firebase・再生は画面側の JavaScript/TypeScript から使えるので、Rust はほぼ書かない想定。初回ビルドは数分かかる。ただし yt-dlp の呼び出し（sidecar）と、librespot を使う場合は Rust 側の作業が増える。

### 他の候補（参考）
- Electron: 情報が多く、YouTube 埋め込みの問題も回避しやすい。ただし重い（アプリサイズ100MB以上）。Tauri がダメだったときの代わり。
- Compose Multiplatform（Desktop）: 卒制版と同じ Kotlin / Compose だが、YouTube 再生に WebView（JCEF 等）が必要で手間がかかるので見送り。

## 要決定
- ~~yt-dlp の実行場所（Tauri アプリ内から呼ぶか、事前取り込みスクリプトにするか）~~ → アプリ内から呼ぶ（2026-12-14）
- ~~曲 DB をロリポップ MySQL に移すか、手元の SQLite のままにするか~~ → とりあえず手元の SQLite を使う（2026-12-14）

## 卒制版に持ち帰ること
Win版で使ってみて、以下が決まったら卒制版（Android）に着手する。
- [ ] サビ位置の取り方（手動計測で回るか、何曲分あれば足りるか）
- [ ] 曲と動画の紐付け方法と、その運用の手間
- [ ] ショート再生で流す曲の選び方
- [ ] プレイリストのデータ構造と共有方法
- [ ] 同期再生に使うサービスと、ズレの実測結果
- [ ] 実際に使って「いらなかった機能／必要だった機能」（`feature-list.md` に反映）
