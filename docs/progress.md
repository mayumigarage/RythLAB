# 進捗（Win版）

最終更新: 2026-12-14

- **デスクトップアプリ `app/`（Tauri v2）を作成**。ショート再生（YouTube ショート風）、曲一覧（97,429曲。検索・絞り込み・並べ替え）、アルバム、いいね、プレイリスト（作成・名前変更・削除・並び替え・書き出し／読み込み）、履歴、再生リスト、曲の詳細、動画の選び直し、設定。試作のいいねなどは初回起動時に取り込む（2026-12-14）
  - 確認したこと（release 版を実際に操作）: yt-dlp の音声の再生・途中から再生・自動で次へ、ホイールと↑↓の曲送り、サビ記録、検索、プレイリストの作成・並び替え・削除と取り消し、再生できない曲のスキップ、曲データの作り直し、ライトテーマと狭い幅
  - **本物の Spotify では未確認**（にせの Soloist で、再生・移動・一時停止・YouTube への切り替えだけ確認）。ファイルの保存画面、yt-dlp の更新ボタン、メディアキーも未確認
- 開発環境: この Windows PC に Rust（rustup、`~/.cargo`）を入れた（2026-12-14）
- 次: アプリで Spotify にログインして実際に鳴らす。使いながら、いらない機能・足りない機能を書き出す

- 決定: Spotify を基本の再生元にし、無い曲は yt-dlp にする。規約に反することは承知の上（`decisions.md`。2026-12-11）
- ショート再生の試作に Spotify 再生（Spotify Soloist）を組み込んだ。`.env` に設定が無ければ今まで通り YouTube だけで動く。にせの Soloist を使ったブラウザのテストで、曲の再生・開始位置への移動・YouTube への切り替え・曲送りを確認。**本物の Spotify では未確認**（2026-12-11）
- 次: `.env` に `SPOTIFY_CLIENT_ID`・`SPOTIFY_CLIENT_SECRET`・`SPOTIFY_SOLOIST_KEY`・`SOLOIST_PATH` を書き、`python prototype/shorts/server.py --pair` でログインして実際に鳴らす

- 試作に曲一覧の画面（`prototype/shorts/songs.html`、`http://localhost:8765/songs`）を追加。曲名・アーティストの検索、列見出しでの並べ替え（曲名・アーティスト・収録機種数・長さ・再生回数。長さと再生回数は一度再生した曲だけ分かる）、絞り込み（機種・同人レーベル・対象曲・いいね・サビ記録済み・再生できない曲を隠す）、行をクリックしてそのまま再生（一覧の順に次の曲へ、シャッフル、いいね）。ブラウザで確認済み（2026-12-11）

- ショート再生の試作で、プレイ動画を使わないようにした。`ytsearch10` の結果からプレイ動画・譜面確認・別の曲を除いて選ぶ（`prototype/shorts/pick_video.py`）。キャッシュ済みの曲も次に再生するとき選び直す。以前プレイ動画だった15曲で確認し、音源に置き換わるかスキップになった（タイトルに目印が無いプレイ動画は見分けられない。2026-12-11）

- ショート再生の試作で、機種に「同人」を選ぶとレーベル（MEGAREX など）でさらに絞り込めるようにした。ブラウザで確認済み（2026-12-11）

- ショート再生の試作で、サビ記録もよく聴かれる所も無い曲は、頭ではなく曲の真ん中から流すようにした（開始位置が「頭から」のときは変えない。2026-12-11）

- ショート再生の試作に、いいね（`raw_local/likes.json` に保存してプレイリストにする）、動画のサムネ表示、「フルで聴く」（頭から最後まで流して自動で次へを止める）を追加。ブラウザで確認済み（2026-12-11）

- 同人曲を同人レーベルとシリーズのアルバムの曲だけにした（確定アーティストの参加作の逆引きは中止）: 1,580 枚・34,349 曲 → 377 枚・5,776 曲（2026-12-11）
- 同人アルバムのジャケット付き一覧 `build_album_browser.py` → `raw_local/album_browser.html`（2026-12-11）

- BMS 全体をやめて BOF の曲だけにした: 7,756 曲・5,271 アーティスト（`fetch_unofficial_games.py bof`）。`artist_counts.csv` は再集計済み。`artist_songs.json` は BMS 全体を含む集計で選んだアーティストのまま（今の条件「対象曲2曲以上かつ2機種以上」だと 1,760 組。2026-12-11）

- ショート再生の試作 `prototype/shorts/`（Python 標準ライブラリのローカルサーバー + HTML。Rust が未導入で Tauri はまだ作れないため）。yt-dlp の `ytsearch1:アーティスト 曲名` で動画を探し、音声をサーバーが Range 付きで中継して `<audio>` で鳴らす。ブラウザで、ホイール / ↑↓ の曲送り、よく聴かれる所（heatmap の山の3秒前）からの開始と山の切り替え、サビ位置の記録（`raw_local/chorus_marks.json`）と記録位置からの開始、30秒で自動で次へ、再生できない曲の自動スキップを確認（2026-12-10）
  - 分かったこと: `<audio>` の途中から再生・シーク・クリック後の自動再生は、ブラウザ（Chromium）で yt-dlp の音声で問題なく動いた。Arcaea で試した6曲のうち2曲は heatmap が無かった（再生数1.8万でも無い動画あり）。「すべて」のランダムは BMS・同人が曲数の大半なので、そちらに偏る
- 次: 検索1件目が違う動画のときの直し方（`win-plan.md` 2節の手動確認UI）、「すべて」のときの機種の偏りの直し方

- 曲リストの HTML（`build_song_browser.py` → `raw_local/song_browser.html`）に「Apple で集めた曲」と「同人曲」を機種とは別枠で追加（2026-12-10）
- 決定: 再生は YouTube 埋め込みをやめ、全曲 yt-dlp で取った音声を自前プレーヤーで鳴らす。Spotify は再生元のオプション（既定は yt-dlp。`decisions.md`・`win-plan.md` に反映。2026-12-09）
- 次: Tauri 上で yt-dlp の音声を `<audio>` で再生できるか確認。Spotify は、確定アーティストの数人で検索 API にどれだけ載っているかを確認

- 対象曲2曲以上かつ2機種以上のアーティスト 1,887 組の曲を Apple から集める `db/import/collect_artist_songs.py` を追加（出力 `raw_local/artist_songs.json`）。1,887 組すべて取得済み（曲名一致 1,022・名前のみ 183・未定 682、80,984 曲。144 組は 200 曲の上限で打ち切り。2026-12-10）
- 次: `artist_songs.json` の「名前のみ（要確認）」「未定」を確認する
- 決定: 同人曲は機種とは別枠で、全曲を対象にする（`decisions.md`。2026-12-09）。`find_circle_albums.py albums` が `raw_local/circle_songs.json` を出力する。レーベル・シリーズ・確定アーティスト経路で 1,580 枚すべての曲目を取得し、34,349 曲・9,741 アーティスト（うち音ゲー収録 5,795 曲）。確定アーティストの MusicBrainz ID は 51 組中 47 組が決まった（37 組は「名前のみ」、10 組は「備考から選択」で、どちらも要確認。同名の別人の可能性あり）。ID が空の4組は `mb_artists.json` に手で記入（2026-12-09）

- 曲の対象を「ポップス系・ボカロ系を除外する」方式に変更。`count_artists.py` を対応済み（`artist_counts.csv` の列は「対象曲数」）。`artist-candidates-all.md` の作り直しは未実施（2026-12-09）
- BMS（BGA）を取得: 31,802 曲・14,294 アーティスト（`fetch_unofficial_games.py bms`。2026-12-09）
- osu! を取得対象に追加し、Featured Artist（オリジナル曲）だけを取得: 9,662 曲・1,144 アーティスト（`fetch_unofficial_games.py osu`。2026-12-09）
- `count_artists.py` を 18 タイトル（BMS・osu! を含む）で再集計し `artist_counts.csv` を更新。`artist-candidates-all.md` はまだ 16 タイトルのまま（2026-12-09）

- 同人レーベル・企画盤・参加アルバムを MusicBrainz から集める `db/import/find_circle_albums.py` と起点リスト `circle_sources.json`（2026-12-09）。9レーベルの ID は確定（Notebook Records は同名が2件あり手で選択）。レーベル＋シリーズ検索で 377 枚を見つけ、曲目は 6 枚だけ取得して動作確認済み
- 次: `find_circle_albums.py albums` を繰り返して残りの曲目を取る（1回40枚）。`artists` で確定アーティストの MusicBrainz ID を決めてから `--from artists` も実行
- 次: 取得元の追加（VGMdb・Bandcamp・BOOTH など）の可否の確認、逆輸入の前後関係の判定方法

- Win版のやることリスト `docs/win-plan.md`（2026-12-02）
- 音ゲーの機種・タイトル一覧と調べる優先順位 `docs/rhythm-game-catalog.md`（2026-12-02）
- アーティスト候補の抽出 `docs/artist-candidates.md`。候補A 51組を確定（2026-12-04）
- 太鼓の達人・SOUND VOLTEX・DDR の全曲リストを取得（2026-12-04。`rhythm-game-catalog.md` の8節）
- 6機種のアーティスト集計と、オリジナル5曲以上の候補一覧 `docs/artist-candidates-6games.md`（未確定。2026-12-04）
- jubeat・WACCA・グルーヴコースターの全曲リストを取得（2026-12-04。`rhythm-game-catalog.md` の9節）
- IIDX・プロセカ・Muse Dash・Arcaea・Phigros・Cytus II・DEEMO の曲リストを取得（2026-12-04。`rhythm-game-catalog.md` の10節）
- 16タイトルのアーティスト集計と候補一覧 `docs/artist-candidates-all.md`（未確定。2026-12-04）
- 参加アーティストから新しいコンピレーションアルバムを探すスクリプト `db/import/find_new_albums.py`（2026-12-04）
- 次: `db/import/apple_artists.json` の ID の確認と、`raw_local/new_albums.md` を見て基準を決める
- 次: `artist-candidates-all.md` の確認、オリジナル曲の範囲の確定
- 次: pop'n music・GITADORA・DJMAX の全曲の取得元を探す
- アーティスト候補の続き（`artist-candidates.md`）: 候補Bの確認、別表記の統合、他機種の曲リストの取得元の調査（`rhythm-game-catalog.md`）
- Win版の準備（`win-plan.md` の「0. 準備」）
  - mayumigarage で `RythLAB` リポジトリを作成、Mac・Windows で SSH 鍵と git の名前・メールを設定してクローン
  - 開発ツールを入れる
  - Tauri v2 で YouTube 埋め込み再生（Windows 上・seekTo・自動再生）を確認して技術スタックを確定
