import type { Candle, Side } from './types';
import { MockExchange } from './mockExchange';
import { INSTRUMENTS } from './instruments';
import { atr, closes, rsi, sma, volumeRatio, zscore } from './indicators';
/** A small logistic model, trained in-house. No outside AI service is called. It scores setups and can never place an order. */
export const FEATURES = ['Trend agreement', 'Volume', 'Distance from average', 'Movement against normal', 'Momentum'] as const;
export interface Model { version: string; w: number[]; bias: number; mu: number[]; sd: number[]; trained: number; tested: number; bins: { p: number; actual: number; n: number }[]; base: number[]; accuracy: number; baseline: number }
export function features(c: Candle[], side: Side): number[] {
  const s = side === 'Buy' ? 1 : -1, a = atr(c, 48) || 1;
  return [(s * (sma(c, 60) - sma(c, 240))) / a, Math.min(4, volumeRatio(c)), s * zscore(closes(c, 48)), Math.min(4, atr(c, 12) / (atr(c, 144) || 1)), (s * (rsi(c) - 50)) / 20];
}
const sig = (x: number) => 1 / (1 + Math.exp(-x));
export function score(m: Model, x: number[]) { const parts = x.map((v, i) => m.w[i] * ((v - m.mu[i]) / m.sd[i])); const p = sig(m.bias + parts.reduce((a, b) => a + b, 0)); return { p, parts }; }
export function train(sets: Candle[][], ahead = 24): Model {
  const X: number[][] = [], y: number[] = [], when: number[] = [];
  for (const c of sets) for (let i = 260; i < c.length - ahead; i += 7) { const w = c.slice(i - 259, i + 1), side: Side = sma(w, 12) > sma(w, 48) ? 'Buy' : 'Sell', s = side === 'Buy' ? 1 : -1; X.push(features(w, side)); y.push(s * (c[i + ahead].c - c[i].c) > 0 ? 1 : 0); when.push((i - 260) / Math.max(1, c.length - ahead - 260)); }
  const tr = X.map((_, i) => i).filter(i => when[i] < 0.72), te = X.map((_, i) => i).filter(i => when[i] > 0.8), k = FEATURES.length;
  if (tr.length < 200 || te.length < 60) throw new Error('Not enough history to train the scorer.');
  const mu = Array.from({ length: k }, (_, j) => tr.reduce((s, i) => s + X[i][j], 0) / tr.length), sd = mu.map((u, j) => Math.sqrt(tr.reduce((s, i) => s + (X[i][j] - u) ** 2, 0) / tr.length) || 1);
  const w = Array(k).fill(0); let bias = 0; const N = X.map(x => x.map((v, j) => (v - mu[j]) / sd[j]));
  for (let e = 0; e < 250; e++) { const g = Array(k).fill(0); let gb = 0; for (const i of tr) { const d = sig(bias + N[i].reduce((s, v, j) => s + v * w[j], 0)) - y[i]; gb += d; for (let j = 0; j < k; j++) g[j] += d * N[i][j]; } bias -= (0.5 * gb) / tr.length; for (let j = 0; j < k; j++) w[j] -= 0.5 * (g[j] / tr.length + 0.002 * w[j]); }
  const pr = te.map(i => [sig(bias + N[i].reduce((s, v, j) => s + v * w[j], 0)), y[i]] as const).sort((a, b) => a[0] - b[0]), q = 6;
  const bins = Array.from({ length: q }, (_, b) => { const s = pr.slice(Math.floor((b * pr.length) / q), Math.floor(((b + 1) * pr.length) / q)); return { p: s.reduce((a, x) => a + x[0], 0) / s.length, actual: s.reduce((a, x) => a + x[1], 0) / s.length, n: s.length }; });
  const ones = pr.filter(x => x[1]).length / pr.length;
  return { version: '1.0', w, bias, mu, sd, trained: tr.length, tested: te.length, bins, base: mu, accuracy: pr.filter(x => x[0] > 0.5 === !!x[1]).length / pr.length, baseline: Math.max(ones, 1 - ones) };
}
/** Trains on a separate invented market, never on the one being traded. */
export const trainOnMock = (now: number, seed = 4242) => { const m = new MockExchange(now, seed, 700); return train(INSTRUMENTS.map(i => m.candles(i.id))); };
/** How far recent inputs sit from the training data, in training deviations. */
export const drift = (m: Model, recent: number[][]) => recent.length < 5 ? 0 : m.mu.reduce((s, u, j) => s + Math.abs(recent.reduce((a, x) => a + x[j], 0) / recent.length - u) / m.sd[j], 0) / m.mu.length;
