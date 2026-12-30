import { test } from "node:test";
import assert from "node:assert/strict";
import { cycle, genreOn, labelOn, mix } from "../js/feed.js";

test("出し切ったら最初に戻る。少ないときは一度に2回出さない", () => {
  const loop = cycle(a => a.slice());
  loop.reset([1, 2, 3]);
  assert.deepEqual(loop.take(10), [1, 2, 3]);
  assert.deepEqual(loop.take(2), [1, 2]);
  assert.deepEqual(loop.take(2), [3, 1]);
});

test("聴いた曲は、あとから聴いた分も出さない", () => {
  const heard = new Set([2]);
  const loop = cycle(a => a.slice(), s => heard.has(s));
  loop.reset([1, 2, 3, 4]);
  assert.deepEqual(loop.take(2), [1, 3]);
  heard.add(4);
  assert.deepEqual(loop.take(2), [1, 3]);
  heard.add(1).add(3);
  assert.deepEqual(loop.take(2), []);
});

const song = (games, genres, labels = []) => ({ games, genres, labels });

test("ジャンルは機種ごとに切り替える", () => {
  const s = song(["SDVX", "DDR"], ["東方アレンジ", undefined]);
  assert.equal(genreOn(s, "SDVX", { SDVX: ["東方アレンジ"] }), false);
  assert.equal(genreOn(s, "DDR", { SDVX: ["東方アレンジ"] }), true);
  assert.equal(genreOn(s, "DDR", { DDR: [""] }), false);
  assert.equal(genreOn(s, "IIDX", { IIDX: [""] }), true);
});

test("つながったジャンルは、1つでもオフなら流さない", () => {
  const s = song(["SDVX"], ["東方アレンジ、FLOOR"]);
  assert.equal(genreOn(s, "SDVX", { SDVX: ["FLOOR"] }), false);
  assert.equal(genreOn(s, "SDVX", { SDVX: ["BEMANI"] }), true);
});

test("レーベルはどれかがオンなら流す", () => {
  assert.equal(labelOn(song([], [], ["A", "B"]), ["A"]), true);
  assert.equal(labelOn(song([], [], ["A"]), ["A"]), false);
  assert.equal(labelOn(song([], []), [""]), false);
});

test("組をまぜても、全曲が1回ずつ出る", () => {
  const out = mix([[1, 2, 3, 4], [4, 5], []]);
  assert.deepEqual(out.sort(), [1, 2, 3, 4, 5]);
});
