# 収集済みデータの一覧（ジャンル別）

2026-12-09 作成。`db/import/raw/` と `db/import/raw_local/` の中身を数えた結果。曲数は「曲名 + アーティスト欄」が同じものを1曲として重複を除いた数（`count_artists.py` と同じ数え方）。

- 「対象曲」は、ポップス系・ボカロ系のジャンルの曲を除いた曲（2026-12-09 決定。オリジナル系のジャンルも持つ曲は残す。ジャンル情報がないタイトルは全曲が対象。`decisions.md`）。
- 除外ジャンルは各表の下にまとめた。IIDX はジャンルで分けず全曲を残す。
- アーティスト名の別名義（かめりあ / Camellia など）は統合していない。

## 全体のまとめ

| 区分 | タイトル数 | 曲数（合計） |
|---|---|---|
| SEGA アーケード | 3 | 4,269 |
| KONAMI / バンダイナムコ / タイトー / Marvelous のアーケード | 7 | 9,772 |
| スマホ（SEGA） | 1 | 746 |
| スマホ・PC（コミュニティで有名なもの） | 5 | 3,356 |
| 取得済みの合計 | 16 | 18,143（対象曲 15,659） |

- 集計できたアーティスト: 6,116 組（`raw_local/artist_counts.csv`）。うち対象曲 1 曲以上が 5,486 組、5 曲以上が 730 組、5 機種以上に曲があるのが 417 組。
- 合計は機種間の重複を数えているので、実際の曲数はこれより少ない。
- 未取得: pop'n music、GITADORA、DJMAX、ノスタルジア、DANCERUSH、Pump It Up ほか。

## 1. SEGA アーケード（`raw/`・コミット済み）

譜面データ（`data`）と、ジャケット画像キー・BPM（CHUNITHM と maimai のみ）も入っている。

| タイトル | 曲数 | 対象曲 | ジャンル内訳（JSON のジャンル欄） |
|---|---|---|---|
| CHUNITHM | 1,712（JSON は 1,778 件） | 1,249 | ORIGINAL 467 / niconico 321 / VARIETY 287 / ゲキマイ 193 / POPS&ANIME 166 / 東方Project 159 / イロドリミドリ 109 / WORLD'S END 76 |
| maimai でらっくす | 1,511 | 997 | maimai 417 / niconico＆ボーカロイド 387 / ゲーム＆バラエティ 278 / オンゲキ＆CHUNITHM 153 / 東方Project 149 / POPS＆アニメ 127 |
| オンゲキ | 1,046（JSON は 1,112 件） | 779 | オンゲキ 449 / niconico 165 / チュウマイ 155 / VARIETY 139 / POPS＆ANIME 120 / 東方Project 84 |

- 除外 = CHUNITHM は POPS&ANIME・niconico、maimai は POPS＆アニメ・niconico＆ボーカロイド、オンゲキは POPS＆ANIME・niconico。
- 「VARIETY / ゲーム＆バラエティ」に他の音ゲー由来の曲が入っている（CHUNITHM 287・maimai 278・オンゲキ 139）。

## 2. KONAMI・バンダイナムコ・タイトー・Marvelous のアーケード（`raw_local/`・gitignore）

公式サイトから取得（`fetch_other_games.py`。IIDX のみ非公式の textage）。

| タイトル | 曲数 | 対象曲 | ジャンル内訳 |
|---|---|---|---|
| 太鼓の達人 | 1,275（延べ 1,521） | 962 | ナムコオリジナル 641 / ゲームミュージック 226 / ポップス 202 / アニメ 137 / ボーカロイド曲 91 / キッズ 90 / バラエティ 90 / クラシック 44 |
| SOUND VOLTEX | 2,327 | 2,176 | FLOOR 1,108 / BEMANI 463 / 東方アレンジ 348 / SDVXオリジナル 267 / その他 211 / ボーカロイド 207 / ひなビタ♪/バンめし♪ 79 / POPS&アニメ 3 |
| DDR | 1,345 | 1,345 | ジャンル無し 1,166 / FOR MUSIC GAMERS 99 / VIRTUAL POP 61 / TOUHOU 51 / FIRST STEP 34 / POP MUSIC 27 / ANIME & GAME 17 |
| jubeat | 1,150 | 1,150 | オリジナル楽曲 925 / ライセンス楽曲 225 |
| WACCA | 238 | 234 | TANO\*C 80 / バラエティ 50 / TANO\*C（オリジナル）45 / 東方アレンジ 32 / オリジナル 27 / アニメ／POP 4 |
| グルーヴコースター | 755 | 528 | ボーカロイド 197 / オリジナル 161 / 東方アレンジ 144 / 音楽ゲーム 90 / ゲーム 84 / バラエティ 49 / アニメ・ポップス 30 |
| beatmania IIDX | 2,682 | 2,682 | 音楽ジャンル 1,488 種（TRANCE 74 / TECHNO 53 / DRUM'N'BASS 44 / J-POP 44 / HARDCORE 39 / IIDX EDITION 34 ほか） |

除外ジャンル: 太鼓 = ポップス・アニメ・ボーカロイド曲・キッズ、SOUND VOLTEX = POPS&アニメ・ボーカロイド、WACCA = アニメ／ＰＯＰ、グルーヴコースター = ボーカロイド・アニメ・ポップス。DDR・jubeat・IIDX は除外しない。SOUND VOLTEX のボカロ系で、SDVXオリジナル・BEMANI・FLOOR も持つ曲は残す。

注意:
- 太鼓: 曲名・アーティストが空の行が 8 件（アーティストだけが空の行は延べ 397）。
- SOUND VOLTEX: ジャンルが重複する曲があり、内訳の合計は曲数と合わない。
- DDR: ジャンルが付くのは 179 曲だけ。
- IIDX: 家庭用の収録曲や削除曲を含む。
- WACCA: 公式の 238 曲（ファン wiki では 262 曲。差の理由は未確認）。

## 3. スマホ（SEGA）

| タイトル | 曲数 | 対象曲 | ジャンル内訳 | 取得元 |
|---|---|---|---|---|
| プロセカ | 746（JSON は 747 件） | 201 | 既存曲 546（除外。ほとんどボカロ曲）/ 書き下ろし 201 | sekai-master-db-diff（非公式） |

- アーティスト欄は作曲者。3 件はアーティスト欄が空。

## 4. スマホ・PC（コミュニティで有名なもの。非公式データ）

公式の一覧ではないので、抜けや誤りがありうる。ジャンル情報がないので、全曲が対象曲。

| タイトル | 曲数 | ジャンル・区分 | 取得元 |
|---|---|---|---|
| Muse Dash | 758 | 105 種のアルバム名（MD 补完计划 82 / Default Music 58 / DJMAX Reflect 15 / cyTus 13 ほか。中国語表記が混じる） | musedash.moe の API |
| Arcaea | 528（JSON は 536 件） | なし | Fandom wiki |
| Phigros | 348 | なし | Fandom wiki |
| Cytus II | 690 | なし | Fandom wiki |
| DEEMO / DEEMO II | 1,032（JSON は 1,110 件） | DEEMO II 625 / DEEMO 485（重複あり） | Fandom wiki |

- DEEMO: アーティスト欄が空の曲が 29 件。曲ではないページが混じっている。

### PC の自作譜面・コミュニティ（2026-12-09 取得）

| タイトル | 曲数 | ジャンル・区分 | 取得元 |
|---|---|---|---|
| BOF（BMS OF FIGHTERS） | 7,756（アーティスト 5,271 組） | 大会名 | BMS Search の API（2026-12-11 取得） |
| osu! | 9,662（アーティスト 1,144 組） | osu! 側のジャンル（Electronic 1,912 / Hardcore 1,425 / EDM 908 / J-Pop 552 ほか） | osu! の Featured Artist のトラック一覧。オリジナル曲のみ |

- osu!: Featured Artist 欄がレーベル名の曲は、title の前半を実際のアーティストにした。共作曲は参加者ごとに別の曲として入っている。
- 上の「全体のまとめ」の件数は BOF・osu! を含まない（取得前の集計）。

## 5. 集計・派生データ

| ファイル | 内容 |
|---|---|
| `db/import/raw_local/artist_counts.csv` | 16 タイトルのアーティスト別曲数（6,116 組） |
| `docs/artist-candidates.md` | 候補A 51 組を確定（SEGA 3機種のゲーム＆バラエティ由来） |
| `docs/artist-candidates-all.md` | オリジナル 5 曲以上の候補 264 組（**未確定**。除外方式への変更前の集計で、古い） |
| `docs/artist-candidates-6games.md` | 6 機種だけの版（**未確定**） |
| `db/import/apple_artists.json` | 確定アーティストの Apple の ID（51 組） |
| `db/import/raw_local/albums_cache.json` | Apple のアルバム検索のキャッシュ |
| `db/import/raw_local/new_albums.md` | 新しいコンピレーションアルバムの候補（おすすめ 18 枚、その他 15 枚） |

## 6. 未取得・未確認

| タイトル | 状況 |
|---|---|
| pop'n music / GITADORA | 公式の公開ページは新曲だけ。全曲の取得元は未調査 |
| ノスタルジア / DANCERUSH | 公式サイトに公開の曲一覧が見つからない |
| DJMAX | v-archive.net は robots.txt で拒否。Fandom は 96 件だけ |
| REFLEC BEAT・MÚSECA・BeatStream・Pump It Up・Project DIVA・Cytus（初代）・Lanota・VOEZ ほか | 未調査 |
