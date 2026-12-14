# 音ゲー機種・ソフト一覧（優先度つき）

2026-12-02 作成・同日に方針を反映して改訂。曲DBの対象機種を増やすときの候補リスト。現在の曲DBは3機種（CHUNITHM / オンゲキ / maimai でらっくす。`db-design.md`）。

## 集めたい曲の方向（2026-12-02 の希望）
- 最終的に集めたいのは、**SEGA 系の「ゲーム＆バラエティ」フォルダ**、**Muse Dash や WACCA に収録されている曲**（MEGAREX 系など）、**インスト曲・オリジナル曲を出している音ゲー曲系アーティスト**（yokaze、EmoCosine、Zekk など）。
- 大手の人気IP（ラブライブ・バンドリ・アイマス・あんスタ・リズム天国）の曲は方向が違うので、**除外する方向**（暫定）。
- 優先順は「**アーケード筐体系（稼働終了も含む）→ 次点でプロセカなどのSEGAのスマホ系と、コミュニティで有名な Muse Dash / Arcaea / DJMAX / Phigros 系**」。
- 決定事項としては `decisions.md` の「Win版の曲DBの拡張方針」に反映済み。

## この一覧の読み方
- **順位は公式の売上・稼働台数ではなく、知名度・シリーズの長さ・プレイヤー規模から付けた目安**（Claude の判断）。客観的な指標は見つからなかった。
- 開始年・稼働状況は Claude の知識と簡単なWeb検索による。**公式サイトで未確認**。「未確認」は確かめられていないもの。
- 「曲DB」列: ✅ = 取り込み済み、— = 未対応。他機種の曲データの入手元は未調査（未記入）。

## 1. 機種（プラットフォーム）の種類
| 分類 | 優先 | 内容 | 代表例 |
|---|---|---|---|
| アーケード | **第1** | ゲーセンの専用筐体。稼働終了したものも含める | 太鼓の達人、IIDX、maimai、CHUNITHM、DDR |
| スマホ（SEGA 系） | 第2 | | プロセカ |
| スマホ・PC・家庭用（コミュニティで有名なもの） | 第2 | 海外・インディー発が多く、独自のオリジナル曲が豊富 | Muse Dash、Arcaea、DJMAX、Phigros、Cytus、DEEMO |
| 家庭用ゲーム機（上記以外） | 保留 | 収録曲が固定。Project DIVA など | 初音ミク Project DIVA、シアトリズム |
| PC の自作譜面 | 対象（2026-12-09 決定） | BMS は BOF の曲のみ、osu! は Featured Artist のオリジナル曲のみ（10節） | BMS、osu! |
| VR | 保留 | 曲数が少ない | Beat Saber |
| 除外候補 | 除外（暫定） | 大手IPの版権曲が中心 | ラブライブ、バンドリ、アイマス、あんスタ、リズム天国 |

## 2. 第1優先: アーケード筐体系
稼働終了したものも含む。順は知名度の目安。

### 稼働中（と思われるもの）
| 順 | タイトル | メーカー | 開始年 | 状況 | 曲DB |
|---|---|---|---|---|---|
| 1 | 太鼓の達人 | バンダイナムコ | 2001 | 稼働中 | — |
| 2 | beatmania IIDX | KONAMI | 1999 | 稼働中 | — |
| 3 | maimai でらっくす | SEGA | 2012（でらっくす 2019） | 稼働中 | ✅ |
| 4 | Dance Dance Revolution（DDR） | KONAMI | 1998 | 稼働中 | — |
| 5 | CHUNITHM | SEGA | 2015 | 稼働中（現行バージョンは未確認） | ✅ |
| 6 | SOUND VOLTEX | KONAMI | 2012 | 稼働中 | — |
| 7 | pop'n music | KONAMI | 1998 | 稼働中 | — |
| 8 | オンゲキ | SEGA | 2018 | 稼働中（Re:Fresh） | ✅ |
| 9 | GITADORA | KONAMI | 2013（前身は 1999） | 稼働中 | — |
| 10 | jubeat | KONAMI | 2008 | 稼働中（Ave.） | — |
| 11 | グルーヴコースター（Groove Coaster） | タイトー | 2011 | 稼働中（未確認） | — |
| 12 | WACCA | Marvelous / インレイ | 2019 | 続編 WACCA Reverse。現状は未確認 | — |
| 13 | ノスタルジア | KONAMI | 2017 | 稼働中（未確認） | — |
| 14 | DANCERUSH STARDOM | KONAMI | 2018 | 稼働中（未確認） | — |
| 15 | Pump It Up | Andamiro（韓国） | 1999 | 稼働中（未確認） | — |
| 16 | DJMAX Technika | Pentavision（韓国） | 2008 | 現状は未確認 | — |

### 稼働終了・休止（未確認を含む）
| タイトル | メーカー | 備考 |
|---|---|---|
| 初音ミク Project DIVA Arcade（Future Tone） | SEGA | 2010〜。現状は未確認 |
| REFLEC BEAT | KONAMI | 2010〜。終了済み（日付は未確認） |
| MÚSECA | KONAMI | 2015〜。終了（日付は未確認） |
| BeatStream | KONAMI | 2014〜。終了（日付は未確認） |
| ミライダガッキ | KONAMI | 稼働期間は未確認 |
| beatmania（初代・III）、GuitarFreaks、DrumMania、KeyboardMania、Dance Maniax、Para Para Paradise | KONAMI | 古いシリーズ。後継（IIDX・GITADORA 等）に統合されたものも多い |
| THE IDOLM@STER（アーケード版） | バンダイナムコ | 2026年9月に一部店舗が通常稼働を終了（[電撃オンライン](https://dengekionline.com/article/202609/86766)）。※除外候補のIP |
| ラブライブ！スクールアイドルフェスティバル ARCADE ほか | KONAMI 等 | ※除外候補のIP |
| EZ2ON / EZ2DJ | Amuseworld（韓国） | 未確認 |

## 3. 第2優先
### SEGA のスマホ
| 順 | タイトル | 開始年 | 状況 | 曲DB |
|---|---|---|---|---|
| 1 | プロジェクトセカイ カラフルステージ！ feat. 初音ミク（プロセカ） | 2020 | 配信中。収益はスマホ音ゲーで世界トップクラス（[ファミ通](https://www.famitsu.com/article/202605/74507)） | — |

### コミュニティで有名なタイトル
| 順 | タイトル | 分類 | メーカー | 開始年 |
|---|---|---|---|---|
| 1 | Arcaea | スマホ | lowiro | 2017 |
| 2 | Muse Dash | PC / スマホ / Switch | peropero | 2018 |
| 3 | DJMAX シリーズ（DJMAX RESPECT V ほか） | PC / 家庭用 / スマホ | Neowiz / Pentavision | 2004（シリーズ） |
| 4 | Phigros | スマホ | Pigeon Games | 2021 |
| 5 | Cytus / Cytus II | スマホ | Rayark | 2012 |
| 6 | DEEMO / DEEMO II | スマホ | Rayark | 2013 |
| 7 | Lanota / VOEZ ほか | スマホ | 未確認 | 未確認 |

## 4. 保留・除外
- 保留: 初音ミク Project DIVA（家庭用）、シアトリズム、Beat Saber、StepMania、A Dance of Fire and Ice、Rhythm Doctor、Friday Night Funkin'。
- 除外候補（暫定）: ラブライブ、バンドリ（ガルパ）、アイドルマスター（デレステ・ミリシタ）、あんスタ、リズム天国。決める前にもう一度確認する。

## 5. SEGA 3機種の「バラエティ」フォルダの中身（調査済み）
保存済みの `db/import/raw/*_all.json`（2026-12-02 確認）で、「ゲーム＆バラエティ」系のフォルダに他の音ゲー由来の曲がどれだけ入っているかを数えた。アーティスト欄の末尾の「作品名」表記で数えている（表記なしの曲は 449 曲）。

| 機種 | フォルダ名 | 曲数 |
|---|---|---|
| CHUNITHM | VARIETY | 287 |
| maimai でらっくす | ゲーム＆バラエティ | 278 |
| オンゲキ | VARIETY | 139 |

作品名つきの曲（3機種合計。同じ曲が複数機種にあれば重複して数えている）の上位:
| 作品名 | 曲数 |
|---|---|
| Arcaea | 30 |
| グルーヴコースター | 23（別名の「3EX ドリームパーティー」2 を除く） |
| WACCA | 19 |
| ブルーアーカイブ | 13 |
| DJMAX | 12 |
| 太鼓の達人 | 9 |
| UNDERTALE | 7 |
| Phigros | 7 |
| Muse Dash | 6 |
| Cytus Ⅱ | 5 |
| Crackin'DJ | 5 |
| MUSIC DIVER | 4 |
| SOUND VOLTEX | 3 |
| In Falsus | 3 |
| CROSSxBEATS | 2 |
| jubeat | 2 |

- 優先したいタイトル（Arcaea・WACCA・DJMAX・Phigros・Muse Dash・Cytus II・グルーヴコースター）は、すでに SEGA 3機種のバラエティ系フォルダに入っている。**今のDBから、これらの曲だけ抜き出して先にアーティスト候補を作れる**可能性が高い。
- 名前を探した結果（曲名・アーティスト欄）: Zekk（約10曲、WACCA 由来を含む）と EmoCosine（約7曲、MUSIC DIVER 由来を含む）はいる。**yokaze と MEGAREX は 3機種の JSON には見つからなかった**（表記が違う可能性があり、未確認）。

## 6. 次にやること（案）
決定ではなく案。
1. 上の表の「作品名」から、今のDBだけでアーティスト候補を抜き出す（SQL か Python）。
2. 第1優先のアーケードのうち、次に取り込む機種（WACCA・グルーヴコースター・SOUND VOLTEX・IIDX など）の曲リストの取得元と規約を調べる（`decisions.md` の調査項目: ①取得元と規約 ②オリジナルと版権曲の区別 ③アーティスト表記 ④件数）。
3. yokaze・MEGAREX 系の表記と、どのタイトルに収録されているかを調べる。

## 7. 第1優先の上位機種: 曲リストの取得元（2026-12-04 調査）
公式ページを各機種1ページ目まで確認。曲数はどれも未確認。

| 機種 | 公式の曲一覧 | オリジナル曲の区別 | アーティスト表記 | 規約 |
|---|---|---|---|---|
| 太鼓の達人 | [songlist](https://taiko.namco-ch.net/taiko/songlist/)（HTML） | ジャンル「ナムコオリジナル」 | あり | 未確認 |
| beatmania IIDX | [新曲のみ](https://p.eagate.573.jp/game/2dx/34/newsong/index.html)。全曲一覧はログインが必要 | 未確認 | あり | 下記 |
| DDR | [収録楽曲](https://p.eagate.573.jp/game/ddr/ddrworld/music/index.html)（HTML） | 未確認（フィルタに FOR MUSIC GAMERS などがある） | あり | 下記 |
| SOUND VOLTEX | [収録楽曲](https://p.eagate.573.jp/game/sdvx/vii/music/index.html)（HTML） | カテゴリ「SDVXオリジナル」「BEMANI」 | あり | 下記 |

- KONAMI の [サイトのご利用について](https://www.konami.com/siteinfo/ja/) は、承諾なしの複製・転載などを禁止している（検索結果で確認。e-amusement の規約と自動取得の扱いは未確認）。
- `p.eagate.573.jp` と `taiko.namco-ch.net` に robots.txt は無い（404）。
- このリポジトリは private（2026-12-04 決定）。取得した曲リストのコミット可否は取り込み前に決める。

## 8. 取得結果（2026-12-04）
`python3 db/import/fetch_other_games.py` で `db/import/raw_local/`（git 管理外）に保存。項目は曲名・アーティスト・ジャンル。

| 機種 | 曲数 | メモ |
|---|---|---|
| 太鼓の達人 | 1,275（ジャンル重複を除く。延べ 1,521） | アーティスト欄が空の行が延べ 397。ナムコオリジナル 641 行 |
| SOUND VOLTEX | 2,327 | SDVXオリジナル 267、BEMANI 463、FLOOR 1,108（重複あり） |
| DDR | 1,345 | ジャンルが付くのは 179 曲だけ。オリジナル曲の判別方法は未定 |
| IIDX | 未取得 | 全曲一覧はログインが必要 |

## 9. 次の機種の取得元と取得結果（2026-12-04）
pop'n music・GITADORA・jubeat・グルーヴコースター・WACCA の公式サイトを確認し、全曲が公開ページで取れた3機種を `fetch_other_games.py`（`jubeat` `wacca` `gc`）に追加した。

| 機種 | 取得元 | 曲数 | オリジナル曲の区別に使える分類 | メモ |
|---|---|---|---|---|
| jubeat | [beyond the Ave. の楽曲一覧](https://p.eagate.573.jp/game/jubeat/beyond/music/index.html) | 1,150 | オリジナル楽曲 925 / ライセンス楽曲 225 | 計24ページ |
| WACCA | [楽曲一覧](https://wacca.marv.jp/music/) の検索 API（`search.php`） | 238 | オリジナル 27、TANO*C（オリジナル）45 | サービス終了後のオフライン版。ファン wiki では 262 曲とあり、差の理由は未確認 |
| グルーヴコースター | [収録楽曲](https://groovecoaster.jp/music/index.html)（アーケード版） | 755 | オリジナル 161（ほかに「音楽ゲーム」90） | 1ページ。アーティスト欄が空の曲が1件 |
| pop'n music | [High☆Cheers!! の楽曲一覧](https://p.eagate.573.jp/game/popn/popn29/music/index.html) | 未取得 | — | 公開ページで確認できたのは新曲だけ。全曲の取得元は未調査 |
| GITADORA | [GALAXY WAVE の NEW MUSIC](https://p.eagate.573.jp/game/gfdm/gitadora_galaxywave/p/music/index.html) | 未取得 | — | 公開ページで確認できたのは新曲だけ。全曲の取得元は未調査 |

- 利用規約はどの機種も未確認（KONAMI のサイトについては7節）。
- robots.txt は `wacca.marv.jp` には無い（404）。`groovecoaster.jp` は 403 が返り、内容を確認できていない。
- `count_artists.py` の集計には仮のオリジナル曲の範囲で入れた（2026-12-04。`artist-candidates-all.md`）。

## 10. ほかのタイトルの取得結果（2026-12-04）
`python3 db/import/fetch_unofficial_games.py` で取得。**公式の曲一覧ではないデータ**なので、抜けや誤りがありうる。

| タイトル | 取得元 | 件数 | オリジナル曲の区別 | メモ |
|---|---|---|---|---|
| beatmania IIDX | [textage](https://textage.cc/) の曲名テーブル | 2,682 | できない | 家庭用の収録曲や削除曲も含む |
| プロセカ | [sekai-master-db-diff](https://github.com/Sekai-World/sekai-master-db-diff) の `musics.json` | 747 | 書き下ろしフラグあり | アーティスト欄は作曲者 |
| Muse Dash | [musedash.moe](https://api.musedash.moe/albums) の API | 758 | できない | 中国語表記の名前が混じる |
| Arcaea | [Fandom wiki](https://arcaea.fandom.com/wiki/Songs_by_Level) | 536 | できない | |
| Phigros | [Fandom wiki](https://phigros.fandom.com/wiki/Songs) | 348 | できない | |
| Cytus II | [Fandom wiki](https://cytus.fandom.com/wiki/All_Cytus_II_Songs) | 690 | できない | |
| DEEMO / DEEMO II | [Fandom wiki](https://deemo.fandom.com/) | 1,110 | できない | 29件はアーティスト欄が空。曲でないページが混じる |
| BOF（BMS OF FIGHTERS） | [BMS Search](https://bmssearch.net/) の API | 7,756 | できない | 2026-12-11 取得。BOF の本戦のみ。ジャンル欄には大会名を入れる |
| osu! | [Featured Artist のトラック一覧](https://osu.ppy.sh/beatmaps/artists/tracks) | 9,662 | 全曲オリジナル | 2026-12-09 取得。Featured Artist のみ。レーベル名の曲は title の前半をアーティストにした |

取得できていないもの:
- pop'n music・GITADORA: 公式の公開ページは新曲だけ（9節）。
- ノスタルジア・DANCERUSH: 公式サイトに公開の曲一覧を見つけられなかった。
- DJMAX: `v-archive.net` は robots.txt が `/db/` と `/api/` を拒否している。Fandom wiki は曲のカテゴリが96件だけ。
- REFLEC BEAT・MÚSECA・BeatStream・Pump It Up・Project DIVA・Cytus（初代）・Lanota・VOEZ など: 未調査。

注意:
- `remywiki.com` は robots.txt で Claude などの自動取得を拒否しているので使わない。
- Fandom は robots.txt が 403 で内容を確認できていない。MediaWiki の API を2秒間隔で使った。利用規約は未確認。ほかの取得元の規約も未確認。
