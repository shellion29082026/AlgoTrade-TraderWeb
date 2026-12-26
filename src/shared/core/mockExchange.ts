import type { Candle, MarketDataProvider, Quote } from './types';
import { INS, INSTRUMENTS } from './instruments';
import { Rng, hash } from './rng';
import { blackScholes } from './options';

export const BAR = 5 * 60000, TICK = 60000, KEEP = 700;
export type Regime = 'Trending' | 'Sideways' | 'Stressed';
interface Sim { price: number; anchor: number; regime: Regime; drift: number; bar: Candle; candles: Candle[]; staleUntil: number; quoteAt: number }
const GROUPS = [...new Set(INSTRUMENTS.map(i => i.group))];
const CALL_YEARS = 34 / 365;

/** Invented prices for building, testing and demos. Profit made here proves nothing about real markets. */
export class MockExchange implements MarketDataProvider {
  readonly label = 'Mock exchange'; readonly simulated = true;
  t: number; rng: Rng; sims: Record<string, Sim> = {};
  constructor(end: number, seed = 7, bars = 320) {
    this.rng = new Rng(seed); this.t = Math.floor(end / BAR) * BAR - bars * BAR;
    for (const i of INSTRUMENTS) this.sims[i.id] = { price: i.price, anchor: i.price, regime: 'Sideways', drift: 0, bar: this.open(i.price), candles: [], staleUntil: 0, quoteAt: this.t };
    for (let k = 0; k < bars * 5; k++) this.step();
  }
  private open(p: number): Candle { return { t: this.t, o: p, h: p, l: p, c: p, v: 0 }; }
  now() { return this.t; }
  /** One simulated minute. Returns true when a 5-minute candle has just closed. */
  step(): boolean {
    const r = this.rng, g: Record<string, number> = {}; for (const k of GROUPS) g[k] = r.gauss();
    const hour = new Date(this.t).getUTCHours(), busy = hour >= 3 && hour <= 17 ? 1.15 : 0.75;
    for (const i of INSTRUMENTS) {
      if (i.id === 'NIFTYCE') continue;
      const s = this.sims[i.id];
      if (r.chance(1 / 700)) { const x = r.next(); s.regime = x < 0.42 ? 'Trending' : x < 0.9 ? 'Sideways' : 'Stressed'; s.drift = (r.chance(0.5) ? 1 : -1) * (0.035 + r.next() * 0.05); s.anchor = s.price; }
      const v = (i.vol / Math.sqrt(5)) * busy * (s.regime === 'Stressed' ? 2.3 : 1), pull = s.regime === 'Sideways' ? (0.01 * (s.anchor - s.price)) / s.price : 0, home = (0.00006 * (i.price - s.price)) / s.price;
      const move = v * (0.6 * g[i.group] + 0.8 * r.gauss()) + (s.regime === 'Trending' ? v * s.drift : 0) + pull + home;
      this.put(i.id, s.price * (1 + move), Math.abs(move) / v);
    }
    const spot = this.sims.NIFTYF.price, iv = this.sims.NIFTYF.regime === 'Stressed' ? 0.17 : 0.125;
    this.put('NIFTYCE', Math.max(1, blackScholes(spot, 26000, CALL_YEARS, iv, true).price), 1);
    this.t += TICK;
    if (this.t % BAR) return false;
    for (const i of INSTRUMENTS) { const s = this.sims[i.id]; s.candles.push(s.bar); if (s.candles.length > KEEP) s.candles.shift(); s.bar = this.open(s.price); }
    return true;
  }
  private put(id: string, p: number, size: number) {
    const s = this.sims[id], i = INS[id]; s.price = Number(p.toFixed(i.decimals + 1));
    s.bar.c = s.price; s.bar.h = Math.max(s.bar.h, s.price); s.bar.l = Math.min(s.bar.l, s.price); s.bar.v += Math.round(200 * (0.4 + this.rng.next() + size * 0.8));
    if (this.t >= s.staleUntil) s.quoteAt = this.t;
  }
  candles(id: string, limit = KEEP) { return this.sims[id].candles.slice(-limit); }
  forming(id: string) { return this.sims[id].bar; }
  regime(id: string) { return this.sims[id === 'NIFTYCE' ? 'NIFTYF' : id].regime; }
  quote(id: string): Quote {
    const i = INS[id], s = this.sims[id], wide = this.regime(id) === 'Stressed' ? 2.5 : 1, h = (s.price * i.spreadBps * wide) / 20000;
    return { id, t: s.quoteAt, last: s.price, bid: s.price - h, ask: s.price + h, age: Math.max(0, (this.t - TICK - s.quoteAt) / 1000) };
  }
  /** For screens that follow a server: what changed since the last message, and how to apply it. */
  pulse() { return { t: this.t, q: Object.fromEntries(Object.entries(this.sims).map(([k, s]) => [k, [s.price, s.bar.t, s.bar.o, s.bar.h, s.bar.l, s.bar.c, s.bar.v, s.quoteAt, s.regime]])) }; }
  follow(p: { t: number; q: Record<string, any[]>; closed?: Record<string, number[][]> }) {
    this.t = p.t; for (const [k, c] of Object.entries(p.closed ?? {})) for (const x of c) { const a = this.sims[k].candles; if (!a.length || a[a.length - 1].t < x[0]) a.push({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] }); if (a.length > KEEP) a.shift(); }
    for (const [k, v] of Object.entries(p.q)) { const s = this.sims[k]; if (!s) continue; s.price = v[0]; s.bar = { t: v[1], o: v[2], h: v[3], l: v[4], c: v[5], v: v[6] }; s.quoteAt = v[7]; s.regime = v[8]; }
  }
  /** Test controls. */
  shock(id: string | 'all', pct: number) { for (const k of id === 'all' ? Object.keys(this.sims) : [id]) if (k !== 'NIFTYCE') { this.put(k, this.sims[k].price * (1 + pct / 100), 6); this.sims[k].anchor = this.sims[k].price; } }
  freeze(id: string | 'all', minutes: number) { for (const k of id === 'all' ? Object.keys(this.sims) : [id]) this.sims[k].staleUntil = this.t + minutes * TICK; }
  save() { return { t: this.t, s: this.rng.s, sims: Object.fromEntries(Object.entries(this.sims).map(([k, v]) => [k, { ...v, candles: v.candles.slice(-320).map(c => [c.t, c.o, c.h, c.l, c.c, c.v]) }])) }; }
  load(d: any) { this.t = d.t; this.rng = new Rng(d.s); for (const k of Object.keys(this.sims)) if (d.sims[k]) this.sims[k] = { ...d.sims[k], candles: d.sims[k].candles.map((c: number[]) => ({ t: c[0], o: c[1], h: c[2], l: c[3], c: c[4], v: c[5] })) }; }
}

/** A long generated history for the backtester: 1-hour candles, six a day, five days a week. */
export function longHistory(id: string, from: number, to: number, seed = 1): Candle[] {
  const i = INS[id], r = new Rng(hash(id) + seed * 7919), o: Candle[] = []; let p = i.price * 0.62, regime = 0, drift = 0, anchor = p; const v = (id === 'NIFTYCE' ? 0.004 : i.vol) * 4.2;
  for (let d = Math.floor(from / 864e5) * 864e5; d < to; d += 864e5) {
    const wd = new Date(d).getUTCDay(); if (wd === 0 || wd === 6) continue;
    p *= 1 + r.gauss() * v * 0.8;
    for (let h = 0; h < 6; h++) {
      if (r.chance(1 / 90)) { regime = r.next() < 0.45 ? 1 : r.next() < 0.9 ? 0 : 2; drift = (r.chance(0.56) ? 1 : -1) * (0.03 + r.next() * 0.06); anchor = p; }
      const s = v * (regime === 2 ? 2.2 : 1), a = p; let hi = a, lo = a, vol = 0;
      for (let k = 0; k < 6; k++) { p *= 1 + (s / 2.45) * r.gauss() + (regime === 1 ? (s * drift) / 2.45 : 0) + (regime === 0 ? 0.004 * (anchor / p - 1) : 0); hi = Math.max(hi, p); lo = Math.min(lo, p); vol += 300 + r.int(500) + (Math.abs(p / a - 1) / s) * 500; }
      o.push({ t: d + (4 + h) * 36e5, o: a, h: hi, l: lo, c: p, v: Math.round(vol) });
    }
  }
  return o;
}
