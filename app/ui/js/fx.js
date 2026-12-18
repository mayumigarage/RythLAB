// IIDX（TDJ）のサブスクリーン風のエフェクトと EQ。Web Audio で「それらしい音」にする。
// 実測値は E:\beetmania\iidx_fx_params.json（ゲームが使う DirectSound の DMO のパラメータ）から。
// 鳴らせるのは <audio>（YouTube・ローカル）だけ。Spotify は Soloist が別に鳴らすので効かない。

// ---- 調整しやすいように、数値はここにまとめる ----

export const EQ_CENTERS = [80, 113, 225, 450, 900, 1800, 3600, 7300, 14700];   // 実機の最高域は表示 15000 でも約 14700
export const EQ_SEMITONES = [17, 12, 6, 7.5, 8, 12, 6, 5, 5];
export const EQ_MAX_DB = 8;     // スライダーを端まで動かしたときの、いちばん効くバンドのゲイン
// スライダー（-1〜+1）が各バンドへ効く割合。実測の「Low は 80〜225Hz、Hi は 3600Hz 以上」に合わせた簡易版
export const EQ_SLIDERS = [
  { id: "low",    label: "Low",     weights: [1, 0.8, 0.4, 0, 0, 0, 0, 0, 0] },
  { id: "lowmid", label: "Low-Mid", weights: [0, 0, 0.4, 1, 0.6, 0, 0, 0, 0] },
  { id: "himid",  label: "Hi-Mid",  weights: [0, 0, 0, 0, 0.4, 1, 0.6, 0, 0] },
  { id: "hi",     label: "Hi",      weights: [0, 0, 0, 0, 0, 0, 0.4, 1, 1] },
];
// Filter（-1〜+1）。マイナスで高域を下げ、プラスで低域を下げる（dB。端まで動かしたとき）
const FILTER_HIGH_CUT = [0, 0, 0, 0, 0, -3, -5, -5, -5];
const FILTER_LOW_CUT = [-5, -5, -3, 0, 0, 0, 0, 0, 0];

/** 強さ3段階の値。順番は値の大小からの推定なので、違っていたらここを入れ替える。 */
export const LEVELS = {
  echo:       { wet: [5, 15, 25], feedback: 50, delay: 300 },
  compressor: { ratio: [5, 7.5, 10], gain: 1, attack: 10, release: 200, threshold: -20 },
  chorus:     { wet: [20, 40, 60], depth: 40, feedback: 40, hz: 1.1, delay: 16 },
  flanger:    { wet: [15, 30, 50], depth: 100, feedback: -50, hz: 0.25, delay: 1.6 },
  gargle:     [{ hz: 8, wave: "triangle" }, { hz: 12, wave: "square" }, { hz: 16, wave: "square" }],
  reverb:     { mixDb: [-10, -8, -6], time: 650 },
};
export const EFFECTS = [["off", "OFF"], ["echo", "ECHO"], ["compressor", "COMPRESSOR"], ["chorus", "CHORUS"], ["flanger", "FLANGER"], ["gargle", "GARGLE"], ["reverb", "REVERB"]];

export const FX_DEFAULT = { effect: "off", level: 1, eq: { low: 0, lowmid: 0, himid: 0, hi: 0, filter: 0 } };

const db = x => 10 ** (x / 20);

/** スライダーの位置（-1〜+1）から、9バンドのゲイン（dB）を出す。 */
export function eqGains(eq) {
  return EQ_CENTERS.map((_, i) => {
    let g = 0;
    for (const s of EQ_SLIDERS) g += (eq[s.id] || 0) * s.weights[i] * EQ_MAX_DB;
    const f = eq.filter || 0;
    g += f < 0 ? -f * FILTER_HIGH_CUT[i] : -f * FILTER_LOW_CUT[i];
    return Math.max(-8.5, Math.min(9, g));
  });
}

/** バンド幅（半音）→ biquad の Q。 */
const qOf = semitones => { const n = semitones / 12; return Math.sqrt(2 ** n) / (2 ** n - 1); };

/** 減衰するノイズで残響の IR を作る。高域ほど早く消える。 */
function impulse(ctx, ms) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * ms / 1000 * 1.2));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / ctx.sampleRate;
      const env = 10 ** (-3 * t / (ms / 1000));   // 残響時間で -60dB
      lp += (Math.random() * 2 - 1 - lp) * Math.max(0.08, 1 - t / (ms / 1000));   // 時間とともに高域を落とす
      d[i] = lp * env;
    }
  }
  return buf;
}

export class Fx {
  constructor() {
    this.ctx = new AudioContext();
    this.input = this.ctx.createGain();
    this.eq = EQ_CENTERS.map((f, i) => {
      const n = this.ctx.createBiquadFilter();
      n.type = "peaking"; n.frequency.value = f; n.Q.value = qOf(EQ_SEMITONES[i]);
      return n;
    });
    this.input.connect(this.eq[0]);
    this.eq.reduce((a, b) => (a.connect(b), b));
    this.tail = this.eq[this.eq.length - 1];
    this.nodes = [];       // 今のエフェクトで作った部品（切り替えるときに片付ける）
    this.state = null;
  }

  /** <audio> を効果の入口につなぐ（1つの要素につき1回だけ）。 */
  attach(audio) {
    audio.crossOrigin = "anonymous";   // 中継は別オリジンなので、これが無いと音が出なくなる
    this.ctx.createMediaElementSource(audio).connect(this.input);
    audio.addEventListener("play", () => this.ctx.resume());
  }

  apply(state) {
    const prev = this.state;
    this.state = state;
    const gains = eqGains(state.eq);
    this.eq.forEach((n, i) => { n.gain.setTargetAtTime(gains[i], this.ctx.currentTime, 0.02); });
    if (!prev || prev.effect !== state.effect || prev.level !== state.level) this.#build(state.effect, state.level);
  }

  #build(effect, level) {
    const { ctx } = this;
    this.tail.disconnect();
    for (const n of this.nodes) { try { n.stop?.(); } catch {} n.disconnect(); }
    this.nodes = [];
    const make = n => (this.nodes.push(n), n);
    const gain = v => { const g = make(ctx.createGain()); g.gain.value = v; return g; };
    const out = ctx.destination;
    const lvl = Math.max(0, Math.min(2, level));
    /** dry/wet で混ぜる。wet に効果をかけた音をつなぐ側が wetIn → wetOut。 */
    const mix = (wetIn, wetOut, wet) => {
      this.tail.connect(gain(1 - wet)).connect(out);
      this.tail.connect(wetIn);
      wetOut.connect(gain(wet)).connect(out);
    };
    const lfo = (type, hz, amount, target) => {
      const o = make(ctx.createOscillator()); o.type = type; o.frequency.value = hz;
      o.connect(gain(amount)).connect(target); o.start();
    };

    if (effect === "echo") {
      const p = LEVELS.echo, wet = p.wet[lvl] / 100;
      const d = make(ctx.createDelay(1)); d.delayTime.value = p.delay / 1000;
      const fb = gain(p.feedback / 100);
      d.connect(fb).connect(d);
      mix(d, d, wet);
    } else if (effect === "compressor") {
      const p = LEVELS.compressor;
      const c = make(ctx.createDynamicsCompressor());
      c.threshold.value = p.threshold; c.knee.value = 0; c.ratio.value = p.ratio[lvl];
      c.attack.value = p.attack / 1000; c.release.value = p.release / 1000;
      this.tail.connect(c); c.connect(gain(db(p.gain))).connect(out);
    } else if (effect === "chorus" || effect === "flanger") {
      const p = LEVELS[effect], wet = p.wet[lvl] / 100, base = p.delay / 1000;
      const d = make(ctx.createDelay(0.1)); d.delayTime.value = base;
      lfo("sine", p.hz, base * p.depth / 100 * 0.9, d.delayTime);
      const fb = gain(p.feedback / 100);
      d.connect(fb).connect(d);
      mix(d, d, wet);
    } else if (effect === "gargle") {
      const p = LEVELS.gargle[lvl];
      const g = gain(0.5);   // 0〜1 の間を揺らす
      lfo(p.wave, p.hz, 0.5, g.gain);
      this.tail.connect(g).connect(out);
    } else if (effect === "reverb") {
      const p = LEVELS.reverb;
      const conv = make(ctx.createConvolver()); conv.buffer = impulse(ctx, p.time);
      this.tail.connect(out);
      this.tail.connect(conv); conv.connect(gain(db(p.mixDb[lvl]) * 0.5)).connect(out);
    } else {
      this.tail.connect(out);
    }
  }
}
