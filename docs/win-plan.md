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
| 曲DB | ロリポップ MySQL + API(PHP) | **ロリポップ MySQL を使う**（2026-12-02 決定。接続情報は `.env` に置き、リポジトリに入れない） |
| 曲データの取得方法 | 楽曲情報API（reiwa.f5.si）の JSON のみ | **JSON に限らず、スクレイピングなど何でも使ってよい**（個人用のため。2026-12-02 決定） |
| YouTube 動画の紐付け | 未定 | **yt-dlp を使う**（2026-12-02 決定） |
| 品質・UI | 発表できる品質 | 動けばよい。試すこと優先 |

- 変えないこと: 営利利用・配布・公開をしない。相手サイトに負荷をかけない（リクエストは間隔をあけ、取得は1日1回程度にする）。
- **Win版のDBは卒制版とは分ける**（2026-12-02 決定）。卒制版のDBに画像・BPMを入れないため（`CLAUDE.md`）。Win版用のDBを別に用意する（ロリポップのプランで作れるDB数は未確認）。

## 0. 準備
- [ ] GitHub `mayumigarage` アカウントで `RythLAB` リポジトリを作成（public / private を決める。画像等を扱うなら private 推奨）
- [ ] Mac・Windows それぞれで SSH 鍵・git の名前とメールを設定し、`RythLAB-win` としてクローン（上の「開発環境」参照）
- [ ] Mac・Windows それぞれに開発ツールを入れる
- [ ] Tauri で YouTube 再生できるか確認して技術スタックを確定する（下の「技術スタック」参照）
- [ ] README と最低限のフォルダ構成を作る

## 1. 曲データ
- [ ] 曲データを取得して**ロリポップ MySQL**に入れる
  - まず reiwa.f5.si の JSON（CHUNITHM / オンゲキ / maimai）を使う
  - JSON で足りない情報（公式サイト由来の項目、他機種、譜面定数など）は、**スクレイピング等の他の方法で補ってよい**（個人用。負荷をかけないよう間隔をあける）
  - このリポジトリの `db/schema.sql` と `db/import/generate_import_sql.py` の考え方（機種横断の `songs` + 機種ごとの `game_songs` + `charts`）を流用する
  - Win版では画像キー・BPMも入れてよい
- [ ] 取得方法ごとの結果（取れた項目・手間・不安定さ）を記録する（卒制版の曲データ取得の判断材料）
- [ ] Win版からロリポップ MySQL へどうつなぐか決める（API(PHP) 経由か、取り込みスクリプトから直接か）
- [ ] 曲一覧・検索（曲名・機種・ジャンル・レベル）
- [ ] 曲詳細（機種・ジャンル・難易度・ジャケット）

## 2. 曲と YouTube 動画の紐付け（一番の課題）
- [ ] 曲ごとに `youtube_video_id` を付ける方法を試す
  - **yt-dlp を使う**（方針）。検索（`ytsearch:曲名 機種名`）や公式チャンネル・再生リストの一括取得で、動画ID・タイトル・長さなどのメタデータを取り、`youtube_video_id` に入れる
    - API キー不要で、YouTube Data API のクォータ（1日約100曲）に縛られない
    - 検索結果の1位が正しいとは限らないので、タイトル・長さで絞り込み、怪しいものは手動で確認するUIを用意する
    - 大量に叩かない（間隔をあける・1日の件数を決める）
  - YouTube Data API の検索（1回100ユニット・1日1万ユニット → 1日約100曲が上限）は、yt-dlp がダメなときの代わり
  - 手動で貼り付けるUI（yt-dlp の結果を直す用）
- [ ] yt-dlp を Win版からどう呼ぶか決める（Tauri から外部コマンドとして実行する／取り込み用の別スクリプト（Python等）で事前に実行してDBに入れる）
- [ ] 再生は IFrame Player API（埋め込み）のままにする。yt-dlp で取った動画ファイルやストリームURLを再生に使うかは別途検討（まずは動画IDの取得だけに使う）
- [ ] 埋め込み再生できない動画（埋め込み禁止・削除済み）の扱いを確認

## 3. ショート再生
- [ ] 縦スワイプの代わりに **マウスホイール / ↑↓キー** で次の曲へ
- [ ] サビ位置（`chorus_start_sec`）から再生
- [ ] **サビ位置を記録するUI**（再生中にボタン/キーで「ここがサビ」を保存）→ 自分で使いながら計測データを貯める
- [ ] 再生できないときの処理（スキップ／再読み込み）
- [ ] 次に流す曲の選び方（ランダム・機種・新曲など）を試す

## 4. プレイリスト
- [ ] 作成・名前変更・削除
- [ ] 曲の追加・並び替え・順番に再生
- [ ] エクスポート／インポート（JSONファイル等。共有方法の検討材料にする）

## 5. 同期再生（余裕があれば）
- [ ] 同期用サービスを1つ選んで試す（Firebase Realtime Database / Firestore / Supabase Realtime など）
- [ ] 卒制で決めた方式（入室時に再生位置を取得、曲が変わるたびに送信）がどれくらいズレるか確認
- [ ] PC 2台、または PC + 別ウィンドウで動作確認

## 技術スタック（2026-12-02 方針）
**Tauri v2 を第一候補にする。** 軽いのが理由。最初に YouTube の埋め込み再生だけを確認し、ダメなら Electron にする。

### 最初にやる確認
- [ ] Tauri v2 で空のアプリを作る
- [ ] **Windows 上で** YouTube の埋め込み（IFrame Player API）が再生できるか確認する
- [ ] `seekTo` で途中（サビ位置）から再生できるか確認する
- [ ] 自動再生（クリックなしで次の曲を流す）ができるか確認する
- OK → Tauri に決定。NG で回避できない → Electron にする。

### Tauri で気をつけること
- **YouTube 埋め込みのエラー**: Tauri の画面は `tauri://localhost` / `http://tauri.localhost` という独自URLで表示される。YouTube は埋め込み元（Referer/Origin）を見るため、再生エラー（Error 153 など）になる可能性がある。回避策は localhost プラグイン（ローカルサーバーから画面を出す）など。Electron ならヘッダー書き換えで回避しやすい。
- **Mac と Windows で挙動が違う**: 中身のブラウザが OS 標準（Windows = WebView2、Mac = WebKit）。Mac で動いても Windows で確認する。特に自動再生。
- **Windows 用 exe は Windows でビルドする**: Mac からは作りにくい。家の Windows か GitHub Actions でビルドする。
- **v1 と v2 の違い**: 2024年に v2 で書き方が大きく変わった。ネット記事や AI が v1 の書き方を出すことがあるので、AI には「Tauri v2 で」と必ず指定する。
- **Rust**: 裏側は Rust だが、DB（ロリポップ MySQL へは API 経由。ローカルキャッシュが要るなら SQLite プラグイン）・Firebase・YouTube 再生は画面側の JavaScript/TypeScript から使えるので、Rust はほぼ書かない想定。初回ビルドは数分かかる。

### 他の候補（参考）
- Electron: 情報が多く、YouTube 埋め込みの問題も回避しやすい。ただし重い（アプリサイズ100MB以上）。Tauri がダメだったときの代わり。
- Compose Multiplatform（Desktop）: 卒制版と同じ Kotlin / Compose だが、YouTube 再生に WebView（JCEF 等）が必要で手間がかかるので見送り。

## 要決定
- リポジトリを public にするか private にするか
- yt-dlp の実行場所（Tauri アプリ内から呼ぶか、事前取り込みスクリプトにするか）

## 卒制版に持ち帰ること
Win版で使ってみて、以下が決まったら卒制版（Android）に着手する。
- [ ] サビ位置の取り方（手動計測で回るか、何曲分あれば足りるか）
- [ ] 曲と動画の紐付け方法と、その運用の手間
- [ ] ショート再生で流す曲の選び方
- [ ] プレイリストのデータ構造と共有方法
- [ ] 同期再生に使うサービスと、ズレの実測結果
- [ ] 実際に使って「いらなかった機能／必要だった機能」（`feature-list.md` に反映）
