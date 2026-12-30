# RythLAB（Win版）

音ゲー曲と、そのアーティストの曲を聴くための、個人用の Windows アプリ。Mac でもビルドできる（下の「Mac で使う」）。

## 起動する（準備が済んでいるとき）

リポジトリの直下から PowerShell で実行する。

```powershell
cd app; npm run dev
```

毎回コマンドを打ちたくないときは、一度ビルドして `app/src-tauri/target/release/rythlab.exe` を直接起動する。

```powershell
cd app; npm run build
```

- exe は**ビルドしたリポジトリの中のデータ**（`db/import/raw_local/`）を読む。リポジトリを移動したら、ビルドし直す。
- 画面や Rust のコードを変えたときも、exe はビルドし直す。

## インストーラーを作る

スタートメニューから起動したいときは、インストーラーを作って実行する。

```powershell
cd app; npm run package
```

`app/src-tauri/target/release/bundle/nsis/` に `RythLAB_<バージョン>_x64-setup.exe` ができる（初回は NSIS を自動でダウンロードする）。

- **この PC 専用**。インストールしたアプリも、ビルドしたリポジトリの `db/import/raw_local/` と `.env` を読む。別の PC に持っていっても曲データは入っていない。
- アプリを直したら、インストーラーを作り直して入れ直す。

## 初回の準備

### 1. 必要なものを入れる

| 入れるもの | 用途 |
|---|---|
| [Rust](https://rustup.rs/) | アプリのビルド |
| Visual Studio の C++ ビルドツール（「C++ によるデスクトップ開発」） | Rust のビルドに必要 |
| [Node.js](https://nodejs.org/) | `npm` で Tauri を動かす |
| [Python 3](https://www.python.org/) | 曲データの取得と作成（`python` で実行できること） |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | YouTube の再生（PATH が通っていること） |

`curl` は Windows に最初から入っている。

### 2. 曲データを作る

曲データはコミットしていないので、クローンした直後は取得が必要。リポジトリの直下で順に実行する。

```powershell
python db/import/fetch_other_games.py
```

```powershell
python db/import/fetch_unofficial_games.py
```

```powershell
python db/import/build_app_db.py
```

- 取得は時間がかかる（`bof` だけで約5分、`osu` だけで約10分）。相手に負荷をかけないように、間隔をあけて取っている。
- 同人曲と関連曲は、対応する取得結果（`raw_local/` の `circle_songs.json`・`circle_albums.json`・`artist_songs.json`）がある分だけ入る。無くてもアプリは動く。
- 曲データの作り直しは、アプリの「設定」→「曲データ」の「作り直す」でもできる。

### 3. アプリの依存を入れて起動する

```powershell
cd app; npm install
```

そのあと `npm run dev`（または `npm run build`）。初回のビルドは数分かかる。

## Spotify で再生する（任意）

設定しなくても YouTube だけで使える。Spotify を使うには Premium が必要。

1. 公式の Spotify Soloist（`soloist.exe`）を `tools/` に置く。
2. リポジトリの直下に `.env` を作る。

   ```
   SPOTIFY_CLIENT_ID=開発者アプリのクライアント ID
   SPOTIFY_CLIENT_SECRET=開発者アプリのクライアントシークレット
   SPOTIFY_SOLOIST_KEY=Soloist の API キー
   SOLOIST_PATH=tools/soloist.exe
   ```

3. アプリを起動して、「設定」→「Spotify にログイン」の「ログイン」を押し、Spotify アプリの再生先で「RythLAB」を選ぶ。

`.env` はコミットしない。Soloist は90日で期限が切れるので、切れたら新しい版に入れ替える。

### いいね・プレイリストを Spotify に書き出す

1. 最初に一度だけ、[開発者ダッシュボード](https://developer.spotify.com/dashboard)のアプリの設定で、Redirect URIs に `http://127.0.0.1:8888/callback` を足して保存する。
2. いいねかプレイリストの画面の「⋯」→「Spotify に書き出す」。初回（と約180日ごと）はブラウザが開くので、アクセスを許可する。

非公開のプレイリストができる（いいねは「RythLAB いいね」）。もう一度書き出すと同じプレイリストの中身を置き換えるので、Spotify 側で足した曲は消える。Spotify に無い曲は入らず、一覧で知らせる。初めて調べる曲が多いと時間がかかる。使うのは `.env` の ID とシークレットだけで、Soloist は無くてもよい。

## Mac で使う

Apple Silicon の Mac（macOS 13 以降）向け。**Mac の実機ではまだ確認していない。** Mac 版のアプリは Mac でビルドする（Windows からは作れない）。

### 準備

```sh
xcode-select --install
```

[Rust](https://rustup.rs/) と [Homebrew](https://brew.sh/) を入れたあと:

```sh
brew install node python yt-dlp
```

### 曲データと自分のデータ

このリポジトリを Mac にクローンして、Windows の次のファイルを同じ場所にコピーする（コミットされないので、手で運ぶ）。

| コピーするもの | 中身 |
|---|---|
| `db/import/raw_local/` | 曲データ（`catalog.db`）、いいね・プレイリストなど（`user.db`）、ローカル音源 |
| `.env` | Spotify のキー（使う場合） |

- アプリを**閉じてから**コピーする（開いたままだと `user.db` の書き込みが残っていることがある）。
- `user.db` は2台で自動では同期しない。コピーで上書きすると、上書きされた側の記録は消える。
- 曲データだけを Mac で作り直すときは、上の「2. 曲データを作る」を `python3` で実行する。

### 起動する

```sh
cd app && npm install && npm run dev
```

アプリとして置くときは `npm run package`。`app/src-tauri/target/release/bundle/macos/RythLAB.app` ができるので、「アプリケーション」に移す。このアプリも、ビルドしたリポジトリの中のデータを読む。

### Spotify（任意）

1. [Soloist の配布ページ](https://developer.spotify.com/documentation/soloist/reference/downloads-and-updates) から macOS 版（`soloist_release_osx_arm64.tar.gz`）を取って、中の `soloist` を `tools/` に置く。
2. 実行できるようにする。

   ```sh
   chmod +x tools/soloist && xattr -d com.apple.quarantine tools/soloist
   ```

   （`No such xattr` と出た場合は、そのままでよい。）
3. `.env` の `SOLOIST_PATH` を `tools/soloist` にする。
4. 設定の「Spotify にログイン」でログインし直す（ログイン情報は PC ごと）。

yt-dlp の更新は `brew upgrade yt-dlp`（Homebrew で入れた場合、設定の「更新」ボタンは使えない）。

## 困ったとき

| 症状 | 対処 |
|---|---|
| 曲が1つも出ない | 「2. 曲データを作る」を実行する |
| YouTube が再生できない | 「設定」→「yt-dlp」の「更新」を押す |
| 「Spotify は使えません」と出る | 表示される理由に従って、`.env` と `tools/soloist.exe` を確認する |
| Soloist を起動できない | 別の Soloist が動いていないか、期限が切れていないかを確認する |

## ショート再生の試作

アプリに移植する前の試作（`prototype/shorts/`）は、次のコマンドで起動して http://localhost:8765/ を開く。

```powershell
python prototype/shorts/server.py
```

## データの置き場所

`db/import/raw_local/` の `user.db` に、いいね・プレイリスト・サビ記録・履歴・設定が入る。**作り直せないので消さない**。`catalog.db`（曲データ）は作り直せる。
