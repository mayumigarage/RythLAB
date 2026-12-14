#!/usr/bin/env python3
"""機種ごとのジャンルと曲リストを閲覧する HTML を作る。

raw/ と raw_local/ の JSON（count_artists.py と同じ入力）を読み、
raw_local/song_browser.html に単体で開ける HTML を出力する（曲リストを含むのでコミットしない）。

    python db/import/build_song_browser.py

曲は「曲名 + アーティスト欄」で重複を除き、同じ曲のジャンルはまとめる（count_artists.py と同じ数え方）。
raw_local/ に artist_songs.json（collect_artist_songs.py）と circle_songs.json（find_circle_albums.py）があれば、
機種とは別枠で一覧に出す。「すべての機種」とアーティスト一覧の曲数には含めない。
対象曲かどうかは count_artists.py の EXCLUDE_GENRES / KEEP_GENRES を使う。
"""
import json
import pathlib
import re

import count_artists as ca

HERE = pathlib.Path(__file__).parent
OUT = HERE / "raw_local" / "song_browser.html"


def collect():
    """[{name, key, songs: [[title, artist, [genres], target]]}] を返す。未取得の機種は songs が None。"""
    games = []
    for name, key in {**ca.SEGA, **ca.OTHER}.items():
        if name in ca.SEGA:
            path = HERE / "raw" / f"{key}_all.json"
        else:
            path = HERE / "raw_local" / f"{key}.json"
        if not path.exists():
            games.append({"name": name, "key": key, "songs": None})
            continue
        songs = {}
        for e in ca.load(path):
            if name in ca.SEGA:
                m = e["meta"]
                title, artist, genres = re.sub(r"【.】$", "", m["title"]), m["artist"], [m["genre"]]
            else:
                title, artist, genres = e["title"], e["artist"], e["genres"]
            s = songs.setdefault((title, artist), [title, artist, [], False])
            for g in genres:
                if g not in s[2]:
                    s[2].append(g)
            s[3] = s[3] or ca.is_target(key, genres)
        games.append({
            "name": name, "key": key, "songs": list(songs.values()),
            "exclude": sorted(ca.EXCLUDE_GENRES.get(key, ())),
            "keep": sorted(ca.KEEP_GENRES.get(key, ())),
        })
    return games


def collect_extra():
    """機種とは別枠の曲リスト [{name, note, songs}]。未取得なら songs が None。"""
    def read(name):
        path = HERE / "raw_local" / name
        return json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else None

    def hit(in_game):
        return "音ゲー収録" if in_game else "音ゲー未収録"

    apple, circle = read("artist_songs.json"), read("circle_songs.json")
    songs = None
    if apple is not None:
        seen = {}
        for v in apple.values():
            check = ["ID要確認"] if v["status"] == "名前のみ（要確認）" else []
            for t in v["songs"]:
                genres = [g for g in [t["genre"]] if g] + [hit(t["in_game"])] + check
                seen.setdefault(t["id"], [t["title"], t["artist"], genres, True])
        songs = list(seen.values())
    return [
        {"name": "Apple で集めた曲", "songs": songs,
         "note": f"取得した {len(apple or {})} 組の曲。ジャンルは Apple の分類。「ID要確認」は名前だけで一致した"
                 "アーティストの曲（同名の別人の可能性あり）。"},
        {"name": "同人曲", "songs": None if circle is None else
            [[t["title"], t["artist"], [hit(t["in_game"])], True] for t in circle],
         "note": "同人レーベル・企画盤・参加アルバムの曲（MusicBrainz）。新しいアルバムの順。"},
    ]


def confirmed():
    """docs/artist-candidates*.md で「確定」に [x] が付いたアーティストの正規化名の集合。"""
    out = set()
    for p in (HERE.parent.parent / "docs").glob("artist-candidates*.md"):
        for line in p.read_text(encoding="utf-8").splitlines():
            m = re.match(r"\|\s*\[x\]\s*\|\s*([^|]+?)\s*\|", line, re.I)
            if m:
                out.add(ca.norm(m.group(1).replace("\\", "")))
    return out


def collect_artists(games):
    """[[名前, 曲数, 対象曲数, 確定, [[機種番号, 曲数], ...]]] を count_artists.py と同じ数え方で返す。"""
    conf = confirmed()
    names, per, total, target = {}, {}, {}, {}
    for gi, g in enumerate(games):
        for title, artist, _, tg in g["songs"] or []:
            song = (ca.norm(title), ca.norm(artist))
            for a in ca.split_artists(artist):
                k = ca.norm(a)
                names.setdefault(k, {}).setdefault(a, 0)
                names[k][a] += 1
                per.setdefault(k, {}).setdefault(gi, set()).add(song)
                total.setdefault(k, set()).add(song)
                if tg:
                    target.setdefault(k, set()).add(song)
    rows = []
    for k, d in per.items():
        name = max(names[k].items(), key=lambda x: x[1])[0]
        rows.append([name, len(total[k]), len(target.get(k, ())), int(k in conf),
                     sorted([gi, len(v)] for gi, v in d.items())])
    rows.sort(key=lambda r: (-r[2], -r[1], r[0].casefold()))
    return rows


def main():
    games = collect()
    artists = collect_artists(games)
    extra = collect_extra()
    data = json.dumps(games, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    adata = json.dumps(artists, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    edata = json.dumps(extra, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    html = TEMPLATE.replace("/*DATA*/[]", data).replace("/*ARTISTS*/[]", adata).replace("/*EXTRA*/[]", edata)
    OUT.write_text(html, encoding="utf-8")
    print(f"アーティスト {len(artists)} 組 (採用 {sum(r[2] > 0 for r in artists)} / 除外 {sum(r[2] == 0 for r in artists)} / 確定 {sum(r[3] for r in artists)})")
    got = [g for g in games if g["songs"] is not None]
    print(f"{OUT} を出力: {len(got)}/{len(games)} 機種, 計 {sum(len(g['songs']) for g in got)} 曲")
    for g in games:
        if g["songs"] is None:
            print(f"  未取得: {g['name']} ({g['key']}.json)")
    for g in extra:
        print(f"  別枠 {g['name']}: " + ("未取得" if g["songs"] is None else f"{len(g['songs'])} 曲"))


TEMPLATE = r"""<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RythLAB 曲ジャンル・曲リスト</title>
<style>
:root{--bg:#f6f7f9;--panel:#fff;--line:#dfe2e8;--text:#1f2430;--sub:#6b7280;--accent:#2f6fed;--accent-bg:#e8f0ff;--ng:#c2410c;--ng-bg:#fff0e6;--ok:#15803d;--ok-bg:#e8f7ee}
@media(prefers-color-scheme:dark){:root{--bg:#14161b;--panel:#1d2027;--line:#2d313b;--text:#e6e8ee;--sub:#9aa1af;--accent:#6c9bff;--accent-bg:#22314f;--ng:#fb923c;--ng-bg:#3a2a1d;--ok:#4ade80;--ok-bg:#1b3326}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 "Yu Gothic UI","Meiryo",system-ui,sans-serif;display:flex;height:100vh}
aside{width:230px;flex:none;background:var(--panel);border-right:1px solid var(--line);overflow-y:auto;padding:12px 8px}
aside h1{font-size:15px;margin:4px 8px 10px}
.game{display:flex;justify-content:space-between;gap:6px;width:100%;text-align:left;padding:7px 10px;border:0;border-radius:6px;background:none;color:inherit;font:inherit;cursor:pointer}
.game:hover{background:var(--bg)}
.game.on{background:var(--accent-bg);color:var(--accent);font-weight:600}
.game[disabled]{opacity:.45;cursor:default}
.game .n{color:var(--sub);font-variant-numeric:tabular-nums;font-weight:400}
.sep{height:1px;background:var(--line);margin:8px 6px}
main{flex:1;min-width:0;display:flex;flex-direction:column;padding:16px 20px;gap:10px}
h2{margin:0;font-size:20px}
h2 small{font-size:13px;font-weight:400;color:var(--sub);margin-left:8px}
.bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
input[type=search]{flex:1;min-width:200px;max-width:420px;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:inherit;font:inherit}
label.chk{display:flex;gap:5px;align-items:center;cursor:pointer;user-select:none}
.btn{padding:5px 10px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:inherit;font:inherit;cursor:pointer}
.btn:hover{border-color:var(--accent)}
.genres{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 10px;max-height:150px;overflow-y:auto;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.chip{display:inline-flex;gap:5px;align-items:center;padding:2px 10px;border:1px solid var(--line);border-radius:999px;background:var(--bg);color:inherit;font:inherit;font-size:13px;cursor:pointer}
.chip:hover{border-color:var(--accent)}
.chip.on{background:var(--accent-bg);border-color:var(--accent);color:var(--accent)}
.chip .c{color:var(--sub);font-size:12px;font-variant-numeric:tabular-nums}
.chip.ng{border-style:dashed}
.tag{font-size:11px;padding:0 5px;border-radius:4px}
.tag.ng{color:var(--ng);background:var(--ng-bg)}
.tag.ok{color:var(--ok);background:var(--ok-bg)}
.note{color:var(--sub);font-size:12px}
.tablewrap{flex:1;min-height:0;overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%}
th,td{padding:6px 10px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}
th{position:sticky;top:0;background:var(--panel);cursor:pointer;white-space:nowrap;user-select:none;z-index:1}
th:hover{color:var(--accent)}
td.num{color:var(--sub);text-align:right;font-variant-numeric:tabular-nums;width:1%}
td.g{color:var(--sub);font-size:13px}
tr.off td{opacity:.5}
.state{font-size:11px;padding:0 6px;border-radius:4px;white-space:nowrap}
.state.ok{color:var(--ok);background:var(--ok-bg)}
.state.ng{color:var(--ng);background:var(--ng-bg)}
.game.art{font-weight:600}
select{padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:inherit;font:inherit}
#aview{display:none;flex:1;min-height:0;flex-direction:column;gap:10px}
.more{padding:10px;text-align:center}
.empty{padding:30px;text-align:center;color:var(--sub)}
</style>
</head>
<body>
<aside><h1>曲ジャンル・曲リスト</h1><div id="games"></div></aside>
<main>
  <div id="aview">
    <h2 id="atitle"></h2>
    <div class="bar">
      <input type="search" id="aq" placeholder="アーティスト名で絞り込み">
      <select id="astate">
        <option value="all">すべて</option>
        <option value="ok">採用（対象曲あり）</option>
        <option value="ng">除外（対象曲なし）</option>
        <option value="conf">確定済み（[x]）</option>
        <option value="unconf">採用で未確定</option>
      </select>
      <select id="agame"><option value="">全機種</option></select>
      <label class="chk">対象曲 <input type="number" id="amin" min="0" value="0" style="width:60px"> 曲以上</label>
      <span class="note" id="acount"></span>
    </div>
    <div class="note">採用＝ポップス系・ボカロ系を除いた対象曲を1曲以上持つ。除外＝全曲が除外ジャンル。確定＝docs/artist-candidates*.md で [x] 済み。</div>
    <div class="tablewrap" id="awrap"><table>
      <thead><tr><th data-k="i">#</th><th data-k="n">アーティスト</th><th data-k="tg">対象曲</th><th data-k="t">全曲</th><th data-k="s">状態</th><th data-k="g">機種別の曲数</th></tr></thead>
      <tbody id="arows"></tbody></table><div id="atail"></div></div>
  </div>
  <div id="sview" style="display:contents">
  <h2 id="title"></h2>
  <div class="bar">
    <input type="search" id="q" placeholder="曲名・アーティスト・ジャンルで絞り込み">
    <label class="chk"><input type="checkbox" id="onlyTarget">対象曲のみ</label>
    <button class="btn" id="clearG">ジャンル選択を解除</button>
    <span class="note" id="count"></span>
  </div>
  <div class="genres" id="genres"></div>
  <div class="note" id="gnote"></div>
  <div class="tablewrap" id="wrap"><table>
    <thead><tr><th data-k="i">#</th><th data-k="t">曲名</th><th data-k="a">アーティスト</th><th data-k="g">ジャンル</th></tr></thead>
    <tbody id="rows"></tbody></table><div id="tail"></div></div>
  </div>
</main>
<script>
const DATA=/*DATA*/[];
const ARTISTS=/*ARTISTS*/[];
const EXTRA=/*EXTRA*/[];
EXTRA.forEach(g=>g.extra=true);
const PAGE=300, $=id=>document.getElementById(id);
// 「すべて」は全機種の曲を並べる（機種名を先頭のジャンル扱いにして機種で絞れるようにする）
const ALL={name:"すべての機種",all:true,songs:[]};
DATA.forEach(g=>{if(g.songs)g.songs.forEach(s=>ALL.songs.push([s[0],s[1],s[2],s[3],g.name]))});
const ART={name:"アーティスト一覧",art:true,songs:ARTISTS};
const st={g:null,sel:new Set(),sort:"i",dir:1,shown:PAGE};
const cmp=new Intl.Collator("ja");

function buildNav(){
  const box=$("games");box.textContent="";
  [ART,ALL,"sep",...EXTRA,"sep",...DATA].forEach(g=>{
    if(g==="sep"){const d=document.createElement("div");d.className="sep";box.append(d);return}
    const b=document.createElement("button");b.className="game";b.disabled=!g.songs;
    const n=document.createElement("span");n.className="n";
    n.textContent=g.songs?g.songs.length.toLocaleString():"未取得";if(g.art)b.classList.add("art");
    b.append(g.name,n);b.onclick=()=>pick(g);b.dataset.n=g.name;box.append(b);
  });
}
function pick(g){
  $("aview").style.display=g.art?"flex":"none";$("sview").style.display=g.art?"none":"contents";
  document.querySelectorAll(".game").forEach(b=>b.classList.toggle("on",b.dataset.n===g.name));
  if(g.art){st.g=g;astate.shown=PAGE;renderA();$("awrap").scrollTop=0;return}
  st.g=g;st.sel.clear();st.shown=PAGE;$("q").value="";
  document.querySelectorAll(".game").forEach(b=>b.classList.toggle("on",b.dataset.n===g.name));
  buildGenres();render();$("wrap").scrollTop=0;
}
function genreList(g){
  const m=new Map();
  g.songs.forEach(s=>{const gs=g.all?[s[4]]:s[2];gs.forEach(x=>m.set(x,(m.get(x)||0)+1))});
  return [...m].sort((a,b)=>b[1]-a[1]||cmp.compare(a[0],b[0]));
}
function buildGenres(){
  const g=st.g,box=$("genres");box.textContent="";
  const list=genreList(g);
  $("gnote").textContent=g.extra?g.note:g.all?"機種名で絞り込めます。":
    list.length?"ジャンルを押すと、そのジャンルを持つ曲だけを表示します（複数選択は OR）。点線の枠は対象外ジャンル、「残す」は除外ジャンルがあっても対象に残すジャンル。":
    "このタイトルにはジャンル情報がありません（全曲が対象曲）。";
  box.style.display=list.length?"":"none";
  list.forEach(([name,n])=>{
    const b=document.createElement("button");b.className="chip";
    const ex=(g.exclude||[]).includes(name),kp=(g.keep||[]).includes(name);
    if(ex)b.classList.add("ng");
    b.append(name);
    if(ex||kp){const t=document.createElement("span");t.className="tag "+(ex?"ng":"ok");t.textContent=ex?"除外":"残す";b.append(t)}
    const c=document.createElement("span");c.className="c";c.textContent=n.toLocaleString();b.append(c);
    b.onclick=()=>{st.sel.has(name)?st.sel.delete(name):st.sel.add(name);b.classList.toggle("on");st.shown=PAGE;render()};
    box.append(b);
  });
}
function filtered(){
  const g=st.g,q=$("q").value.trim().toLowerCase(),only=$("onlyTarget").checked;
  let rows=g.songs.map((s,i)=>({i:i+1,t:s[0],a:s[1],gs:g.all?[s[4]]:s[2],tg:s[3]}));
  if(only)rows=rows.filter(r=>r.tg);
  if(st.sel.size)rows=rows.filter(r=>r.gs.some(x=>st.sel.has(x)));
  if(q)rows=rows.filter(r=>(r.t+"\n"+r.a+"\n"+r.gs.join("\n")).toLowerCase().includes(q));
  const k=st.sort;
  if(k!=="i")rows.sort((x,y)=>st.dir*(k==="g"?cmp.compare(x.gs.join(),y.gs.join()):cmp.compare(x[k],y[k])));
  else if(st.dir<0)rows.reverse();
  return rows;
}
function render(){
  const g=st.g;if(!g)return;
  $("title").innerHTML="";
  $("title").append(g.name);
  const rows=filtered(),tb=$("rows");tb.textContent="";
  const tg=g.songs.filter(s=>s[3]).length;
  const sm=document.createElement("small");
  sm.textContent=`全 ${g.songs.length.toLocaleString()} 曲`+(g.extra?"":` / 対象曲 ${tg.toLocaleString()} 曲`);
  $("title").append(sm);
  $("count").textContent=`${rows.length.toLocaleString()} 曲を表示`;
  const frag=document.createDocumentFragment();
  rows.slice(0,st.shown).forEach(r=>{
    const tr=document.createElement("tr");if(!r.tg)tr.className="off";
    const c=[r.i,r.t||"（曲名なし）",r.a,r.gs.join(" / ")];
    c.forEach((v,j)=>{const td=document.createElement("td");td.textContent=v;if(j===0)td.className="num";if(j===3)td.className="g";tr.append(td)});
    frag.append(tr);
  });
  tb.append(frag);
  const tail=$("tail");tail.textContent="";
  if(!rows.length){tail.className="empty";tail.textContent="該当する曲がありません"}
  else if(rows.length>st.shown){
    tail.className="more";const b=document.createElement("button");b.className="btn";
    b.textContent=`もっと表示（残り ${(rows.length-st.shown).toLocaleString()} 曲）`;
    b.onclick=()=>{st.shown+=PAGE*3;render()};tail.append(b);
  }else tail.className="";
}
$("q").oninput=()=>{st.shown=PAGE;render()};
$("onlyTarget").onchange=()=>{st.shown=PAGE;render()};
$("clearG").onclick=()=>{st.sel.clear();document.querySelectorAll(".chip.on").forEach(c=>c.classList.remove("on"));st.shown=PAGE;render()};
document.querySelectorAll("#sview th").forEach(th=>th.onclick=()=>{
  const k=th.dataset.k;st.dir=st.sort===k?-st.dir:1;st.sort=k;render();
});
const astate={sort:"i",dir:1,shown:PAGE};
DATA.forEach((g,i)=>{if(g.songs){const o=document.createElement("option");o.value=i;o.textContent=g.name;$("agame").append(o)}});
function renderA(){
  const q=$("aq").value.trim().toLowerCase(),sv=$("astate").value,gv=$("agame").value,mn=+$("amin").value||0;
  let rows=ARTISTS.map((a,i)=>({i:i+1,n:a[0],t:a[1],tg:a[2],c:a[3],pg:a[4]}));
  rows.forEach(r=>{r.ok=r.tg>0});
  if(sv==="ok")rows=rows.filter(r=>r.ok);
  else if(sv==="ng")rows=rows.filter(r=>!r.ok);
  else if(sv==="conf")rows=rows.filter(r=>r.c);
  else if(sv==="unconf")rows=rows.filter(r=>r.ok&&!r.c);
  if(gv!=="")rows=rows.filter(r=>r.pg.some(p=>p[0]==gv));
  if(mn)rows=rows.filter(r=>r.tg>=mn);
  if(q)rows=rows.filter(r=>r.n.toLowerCase().includes(q));
  const k=astate.sort,d=astate.dir;
  if(k==="n")rows.sort((x,y)=>d*cmp.compare(x.n,y.n));
  else if(k==="s")rows.sort((x,y)=>d*((x.c*2+x.ok)-(y.c*2+y.ok)));
  else if(k==="tg"||k==="t")rows.sort((x,y)=>d*(y[k]-x[k]));
  else if(d<0)rows.reverse();
  const ok=ARTISTS.filter(a=>a[2]>0).length;
  $("atitle").textContent="アーティスト一覧";
  const sm=document.createElement("small");
  sm.textContent=`全 ${ARTISTS.length.toLocaleString()} 組 / 採用 ${ok.toLocaleString()} / 除外 ${(ARTISTS.length-ok).toLocaleString()} / 確定 ${ARTISTS.filter(a=>a[3]).length}`;
  $("atitle").append(sm);
  $("acount").textContent=`${rows.length.toLocaleString()} 組を表示`;
  const tb=$("arows");tb.textContent="";const frag=document.createDocumentFragment();
  rows.slice(0,astate.shown).forEach(r=>{
    const tr=document.createElement("tr");if(!r.ok)tr.className="off";
    const gs=r.pg.map(p=>DATA[p[0]].name+" "+p[1]).join("、");
    [r.i,r.n,r.tg,r.t,null,gs].forEach((v,j)=>{
      const td=document.createElement("td");
      if(j===4){const s=document.createElement("span");s.className="state "+(r.ok?"ok":"ng");s.textContent=r.c?"確定":r.ok?"採用":"除外";td.append(s)}
      else td.textContent=v;
      if(j===0||j===2||j===3)td.className="num";if(j===5)td.className="g";
      tr.append(td)});
    frag.append(tr);
  });
  tb.append(frag);
  const tail=$("atail");tail.textContent="";
  if(!rows.length){tail.className="empty";tail.textContent="該当するアーティストがいません"}
  else if(rows.length>astate.shown){
    tail.className="more";const b=document.createElement("button");b.className="btn";
    b.textContent=`もっと表示（残り ${(rows.length-astate.shown).toLocaleString()} 組）`;
    b.onclick=()=>{astate.shown+=PAGE*3;renderA()};tail.append(b);
  }else tail.className="";
}
["aq","astate","agame","amin"].forEach(id=>$(id).oninput=()=>{astate.shown=PAGE;renderA()});
document.querySelectorAll("#aview th").forEach(th=>th.onclick=()=>{
  const k=th.dataset.k;astate.dir=astate.sort===k?-astate.dir:1;astate.sort=k;renderA();
});
buildNav();pick(DATA.find(g=>g.songs)||ALL);
</script>
</body>
</html>
"""

if __name__ == "__main__":
    main()
