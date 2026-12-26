import type { Candle } from './types';
/** Every function reads only the candles passed in, so nothing here can see the future. */
export const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
export const stdev = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
export const closes = (c: Candle[], n = c.length) => c.slice(-n).map(x => x.c);
export const sma = (c: Candle[], n: number) => mean(closes(c, n));
export const highest = (c: Candle[], n: number) => Math.max(...c.slice(-n - 1, -1).map(x => x.h));
export const lowest = (c: Candle[], n: number) => Math.min(...c.slice(-n - 1, -1).map(x => x.l));
export const atr = (c: Candle[], n: number) => { const s = c.slice(-n - 1); let t = 0; for (let i = 1; i < s.length; i++) t += Math.max(s[i].h - s[i].l, Math.abs(s[i].h - s[i - 1].c), Math.abs(s[i].l - s[i - 1].c)); return t / Math.max(1, s.length - 1); };
export const zscore = (v: number[]) => { const s = stdev(v); return s ? (v[v.length - 1] - mean(v)) / s : 0; };
export const volumeRatio = (c: Candle[], n = 20) => c[c.length - 1].v / (mean(c.slice(-n - 1, -1).map(x => x.v)) || 1);
export const rsi = (c: Candle[], n = 14) => { const s = closes(c, n + 1); let u = 0, d = 0; for (let i = 1; i < s.length; i++) { const k = s[i] - s[i - 1]; if (k > 0) u += k; else d -= k; } return u + d ? (100 * u) / (u + d) : 50; };
export const smaSeries = (c: Candle[], n: number) => { const o: number[] = []; let s = 0; c.forEach((x, i) => { s += x.c; if (i >= n) s -= c[i - n].c; o.push(s / Math.min(n, i + 1)); }); return o; };
export function aggregate(c: Candle[], minutes: number): Candle[] {
  const ms = minutes * 60000, o: Candle[] = [];
  for (const x of c) { const t = Math.floor(x.t / ms) * ms, l = o[o.length - 1]; if (l && l.t === t) { l.h = Math.max(l.h, x.h); l.l = Math.min(l.l, x.l); l.c = x.c; l.v += x.v; } else o.push({ ...x, t }); }
  return o;
}
export const correlation = (a: number[], b: number[]) => { const n = Math.min(a.length, b.length), x = a.slice(-n), y = b.slice(-n), mx = mean(x), my = mean(y); let s = 0; for (let i = 0; i < n; i++) s += (x[i] - mx) * (y[i] - my); return s / n / ((stdev(x) * stdev(y)) || 1); };
export const returns = (v: number[]) => v.slice(1).map((x, i) => x / v[i] - 1);
