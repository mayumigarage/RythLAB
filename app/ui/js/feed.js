// ショートで流す曲の、ジャンル・同人レーベルの切り替えと、アーティストごとのまぜ方。画面に触らない。

/** 曲のジャンルを1つずつに分ける（曲データでは「東方アレンジ、FLOOR」のようにつながっている）。無ければ [""]。 */
export const genresOf = text => (text ?? "").split("、");

/** その機種のジャンルが、どれもオフにされていないか。off: {機種: [ジャンル]} */
export const genreOn = (song, game, off) => {
  const i = song.games.indexOf(game);
  return i < 0 || !genresOf(song.genres[i]).some(g => off[game]?.includes(g));
};

/** 同人曲として流してよいか。どれか1つのレーベルがオンなら流す。レーベルの無い曲は "" 。 */
export const labelOn = (song, off) => song.labels.length ? song.labels.some(l => !off.includes(l)) : !off.includes("");

export function shuffled(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * 順に出して、出し切ったら最初に戻る。skip に当たる曲は出さない（聴くと変わるので、出すたびに調べる）。
 * order は並べ方。reset(曲) で中身を入れ直し（この周で出した曲は残りから外す）、take(n) で次の n 曲まで返す。
 */
export function cycle(order, skip = () => false) {
  const done = new Set();   // この周で出した曲
  let list = [], rest = [];
  return {
    reset(songs) { list = songs; rest = order(list.filter(s => !done.has(s))); },
    take(n) {
      const out = [];
      while (out.length < n) {
        if (!rest.length) {
          const all = list.filter(s => !skip(s));
          if (!all.length || out.length && all.length < n) break;   // 少ないときは、一度に同じ曲を2回出さない
          rest = order(all);
          done.clear();
        }
        for (const s of rest.splice(0, n - out.length)) if (!skip(s)) { out.push(s); done.add(s); }
      }
      return out;
    },
  };
}

/** 組ごとにまぜて、毎回どの組から取るかを同じ確率で選ぶ（曲数の多い組に偏らない）。同じ曲は1回だけ。 */
export function mix(groups) {
  let decks = groups.map(shuffled);
  const out = new Set();
  while ((decks = decks.filter(d => d.length)).length) out.add(decks[Math.floor(Math.random() * decks.length)].pop());
  return [...out];
}
