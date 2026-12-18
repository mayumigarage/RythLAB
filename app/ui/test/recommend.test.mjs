// node --test app/ui/test/recommend.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../js/recommend.js";

const song = (key, artists, extra = {}) => ({ key, title: key, artists, links: [], games: ["chunithm"], plays: 0, ...extra });
const songs = [
  song("a1", ["A"]), song("a2", ["A"]), song("a3", ["A"], { plays: 3 }),
  song("ab", ["A", "B"]), song("b1", ["B"]), song("c1", ["C"]), song("d1", ["D"], { games: [] }),
];
const artists = R.indexArtists(songs);
const graph = R.localGraph(songs, [{ songs: [songs[4], songs[5]] }]);   // B と C は同じアルバム
const similar = new Map([["a", [{ name: "D", mbid: "d" }, { name: "Outside", mbid: "o" }]]]);
const list = [songs[0]];

test("別名義と表記の違いを寄せる", () => {
  assert.equal(R.personKey("Ｃａｍｅｌｌｉａ"), "かめりあ");
  assert.equal(R.personKey("DJ Noriken"), R.personKey("djnoriken"));
  assert.equal(R.personKey("constructor"), "constructor");
});

test("近いは隣の人、広げるはその先の人。聴いた人は出さない", () => {
  const seeds = R.seedWeights(list);
  const near = R.newArtists({ seeds, known: new Set(["a"]), graph, similar, artists });
  assert.deepEqual(near.map(c => c.name).sort(), ["B", "D", "Outside"]);
  const wide = R.newArtists({ seeds, known: new Set(["a"]), graph, similar, artists, wide: true });
  assert.deepEqual(wide.map(c => c.name), ["C"]);
  assert.deepEqual(wide[0].via[0], ["a", "b"]);
  assert.ok(!R.newArtists({ seeds, known: new Set(["a", "d"]), graph, similar, artists }).some(c => c.key === "d"));
});

test("音ゲー曲の人を重くする", () => {
  const w = R.seedWeights([songs[0], songs[6]]);
  assert.ok(w.get("a") > w.get("d"));
});

test("新しい人の曲は1組1曲、曲の無い人は出ない", () => {
  const seeds = R.seedWeights(list);
  const found = R.newArtists({ seeds, known: new Set(["a"]), graph, similar, artists });
  const picks = R.newArtistSongs(found, artists, s => !s.artists.includes("A"), () => 0);
  assert.deepEqual(picks.map(p => p.song.key).sort(), ["b1", "d1"]);
});

test("まだ聴いていない曲は、除いた曲を出さない", () => {
  const picks = R.unheardSongs(R.seedWeights(list), artists, s => s.key !== "a1" && s.key !== "a2" && !s.plays);
  assert.deepEqual(picks.map(p => p.song.key), ["ab"]);
});

test("前に出したものは、ほかが足りないときだけ戻る", () => {
  const o = { weight: () => 1, id: x => x, seen: new Set(["x"]) };
  assert.deepEqual(R.draw(["x", "y"], 1, o), ["y"]);
  assert.deepEqual(R.draw(["x", "y"], 2, o), ["y", "x"]);
});
