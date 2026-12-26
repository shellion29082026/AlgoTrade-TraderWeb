import type { Candle, Side } from './types';
import { FX, INS, RELATED, floorLot, inr } from './instruments';
import { STRAT, WARMUP, type Params } from './strategies';
import { longHistory } from './mockExchange';
import { mean, stdev } from './indicators';
import { Rng } from './rng';
export interface BacktestInput { strategy: string; params: Params; version: string; instruments: string[]; from: number; to: number; capital: number; riskPct: number; slippagePct: number; delay: boolean; fees: boolean; seed: number }
export interface BtTrade { instrument: string; side: Side; entryAt: number; exitAt: number; entry: number; exit: number; qty: number; net: number; cost: number; why: string }
export interface BacktestResult { id: string; input: BacktestInput; ranAt: number; curve: [number, number][]; bench: [number, number][]; trades: BtTrade[]; count: number; years: { y: number; r: number }[]; yearly: number; grossYearly: number; maxDrop: number; recovery: number | null; sharpe: number; ci: [number, number]; winRate: number; avgPct: number; profitFactor: number; exposure: number; unseen: { yearly: number; n: number }; build: { yearly: number; n: number }; windows: number[]; stress: { name: string; value: string; ok: boolean }[]; minTrades: boolean }
interface Raw { trades: BtTrade[]; daily: [number, number][]; inMarket: number; bars: number }
/** Decides on a closed candle and fills on the next candle's open, so a test can never trade on a price it had not seen. */
function simulate(a: BacktestInput, data: Record<string, Candle[]>, costX = 1): Raw {
  const s = STRAT[a.strategy], trades: BtTrade[] = [], byDay = new Map<number, number>(); let inMarket = 0, bars = 0; const share = 1 / a.instruments.length;
  for (const id of a.instruments) {
    const c = data[id], rel = data[RELATED[id]], i = INS[id], fx = FX[i.currency], cap = a.capital * share, cost = (costX * (a.slippagePct / 100 + (a.fees ? i.feeBps / 10000 : 0) + i.spreadBps / 20000));
    let pos: { side: Side; qty: number; entry: number; stop: number; dist: number; at: number; bar: number; peak: number } | null = null, pend: { side: Side; dist: number } | null = null, out: string | null = null;
    const done = (px: number, k: number, why: string) => { const p = pos!, d = p.side === 'Buy' ? 1 : -1, ex = inr(id, p.qty, px) * cost, en = inr(id, p.qty, p.entry) * cost, net = inr(id, p.qty, d * (px - p.entry)) - ex - en; trades.push({ instrument: id, side: p.side, entryAt: p.at, exitAt: c[k].t, entry: p.entry, exit: px, qty: p.qty, net, cost: ex + en, why }); byDay.set(Math.floor(c[k].t / 864e5), (byDay.get(Math.floor(c[k].t / 864e5)) ?? 0) + net); pos = null; };
    for (let k = WARMUP; k < c.length; k++) {
      const x = c[k]; bars++;
      if (pos && out) { done(x.o, k, out); out = null; }
      if (!pos && pend) { const px = a.delay ? x.o + (x.c - x.o) * 0.1 : x.o, q = Math.min((cap * a.riskPct) / 100 / (pend.dist * fx), (cap * 2) / (px * fx)); let qty = floorLot(id, q); if (!qty && ['Futures', 'Options'].includes(i.asset)) qty = q > 0 ? Number(q.toFixed(4)) : 0; if (qty) pos = { side: pend.side, qty, entry: px, dist: pend.dist, stop: px - (pend.side === 'Buy' ? 1 : -1) * pend.dist, at: x.t, bar: k, peak: px }; pend = null; }
      if (pos) {
        inMarket++; const p: any = pos, d = p.side === 'Buy' ? 1 : -1;
        if (d > 0 ? x.l <= p.stop : x.h >= p.stop) { done(d > 0 ? Math.min(p.stop, x.o) : Math.max(p.stop, x.o), k, 'Stop reached'); continue; }
        if (s.family === 'Trend' || s.family === 'Options') { p.peak = d > 0 ? Math.max(p.peak, x.c) : Math.min(p.peak, x.c); const n = p.peak - d * p.dist; if (d * (n - p.stop) > 0) p.stop = n; }
      }
      const w = c.slice(k - WARMUP + 1, k + 1), r = rel?.slice(k - WARMUP + 1, k + 1);
      if (pos) out = s.exit(w, (pos as any).side, k - (pos as any).bar, a.params, r); else { const e = s.evaluate(w, a.params, r).setup; if (e) pend = { side: e.side, dist: e.stopDist }; }
    }
    if (pos) done(c[c.length - 1].c, c.length - 1, 'Test ended');
  }
  const daily: [number, number][] = [], d0 = Math.floor(a.from / 864e5), d1 = Math.floor(a.to / 864e5); for (let d = d0; d <= d1; d++) { const wd = new Date(d * 864e5).getUTCDay(); if (wd && wd < 6) daily.push([d * 864e5, byDay.get(d) ?? 0]); else if (byDay.has(d) && daily.length) daily[daily.length - 1][1] += byDay.get(d)!; }
  return { trades: trades.sort((x, y) => x.exitAt - y.exitAt), daily, inMarket, bars };
}
const annual = (net: number, cap: number, ms: number) => (Math.pow(Math.max(0.01, 1 + net / cap), 365.25 / Math.max(1, ms / 864e5)) - 1) * 100;
const drop = (v: number[]) => { let q = -Infinity, m = 0, at = 0, from = 0, to: number | null = null; v.forEach((x, i) => { if (x >= q) { if (from && to === null && at) to = i; q = x; } const d = (x / q - 1) * 100; if (d < m) { m = d; at = i; from = v.lastIndexOf(q, i); to = null; } }); return { m, days: to ? Math.round(((to - from) * 7) / 5) : null }; };
export function runBacktest(a: BacktestInput): BacktestResult {
  const ids = [...new Set([...a.instruments, ...a.instruments.map(i => RELATED[i]).filter(Boolean)])], data = Object.fromEntries(ids.map(i => [i, longHistory(i, a.from, a.to, a.seed)]));
  const r = simulate(a, data), C = a.capital; let e = C; const curve: [number, number][] = r.daily.map(([t, x]) => [t, (e += x)]), v = curve.map(x => x[1]), rets = v.map((x, i) => x / (i ? v[i - 1] : C) - 1), sh = (z: number[]) => (stdev(z) ? (mean(z) / stdev(z)) * Math.sqrt(252) : 0);
  const rng = new Rng(5), boot: number[] = []; for (let k = 0; k < 160; k++) { const z: number[] = []; while (z.length < rets.length) { const at = rng.int(rets.length); z.push(...rets.slice(at, at + 20)); } boot.push(sh(z)); } boot.sort((x, y) => x - y);
  const net = r.trades.reduce((s, t) => s + t.net, 0), cost = r.trades.reduce((s, t) => s + t.cost, 0), D = drop(v), wins = r.trades.filter(t => t.net > 0), lossSum = -r.trades.filter(t => t.net <= 0).reduce((s, t) => s + t.net, 0);
  const ys: Record<number, [number, number]> = {}; curve.forEach(([t, x], i) => { const y = new Date(t).getUTCFullYear(); (ys[y] ??= [i ? v[i - 1] : C, x])[1] = x; });
  const cut = a.from + (a.to - a.from) * 0.75, part = (lo: number, hi: number) => { const t = r.trades.filter(x => x.exitAt >= lo && x.exitAt < hi); return { n: t.length, yearly: annual(t.reduce((s, x) => s + x.net, 0), C, hi - lo) }; };
  const w = 8, windows = Array.from({ length: w }, (_, k) => { const lo = a.from + ((a.to - a.from) * k) / w, hi = lo + (a.to - a.from) / w; return (r.trades.filter(t => t.exitAt >= lo && t.exitAt < hi).reduce((s, t) => s + t.net, 0) / C) * 100; });
  const dbl = simulate(a, data, 2).trades.reduce((s, t) => s + t.net, 0), worst = Math.min(0, ...rets) * 100, dayLimit = 2, dblY = annual(dbl, C, a.to - a.from);
  const base: Record<string, number> = Object.fromEntries(a.instruments.map(i => [i, data[i][0].c])), bench: [number, number][] = []; const px: Record<string, number> = { ...base }; { const ptr: Record<string, number> = {}; for (const [t] of curve) { for (const i of a.instruments) { let k = ptr[i] ?? 0; while (k < data[i].length && data[i][k].t < t + 864e5) px[i] = data[i][k++].c; ptr[i] = k; } bench.push([t, C * mean(a.instruments.map(i => px[i] / base[i]))]); } }
  const thin = <T,>(z: T[]) => z.filter((_, i) => i % Math.max(1, Math.floor(z.length / 420)) === 0 || i === z.length - 1), f = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}%`;
  return { id: `R${Date.now().toString(36).slice(-6)}`, input: a, ranAt: Date.now(), curve: thin(curve), bench: thin(bench), trades: r.trades.slice(-300), count: r.trades.length, years: Object.entries(ys).map(([y, [x, z]]) => ({ y: +y, r: (z / x - 1) * 100 })), yearly: annual(net, C, a.to - a.from), grossYearly: annual(net + cost, C, a.to - a.from), maxDrop: D.m, recovery: D.days, sharpe: sh(rets), ci: [boot[4], boot[155]], winRate: r.trades.length ? wins.length / r.trades.length : 0, avgPct: r.trades.length ? (net / r.trades.length / C) * 100 : 0, profitFactor: lossSum ? wins.reduce((s, t) => s + t.net, 0) / lossSum : 0, exposure: r.bars ? r.inMarket / r.bars : 0, build: part(a.from, cut), unseen: part(cut, a.to), windows, minTrades: r.trades.length >= 100,
    stress: [{ name: 'Costs doubled', value: `${f(dblY)} a year`, ok: dblY > 0 }, { name: 'Worst single day', value: f(worst), ok: worst > -dayLimit }, { name: 'Ten best trades removed', value: f(annual(net - wins.map(t => t.net).sort((x, y) => y - x).slice(0, 10).reduce((s, x) => s + x, 0), C, a.to - a.from)) + ' a year', ok: net > wins.map(t => t.net).sort((x, y) => y - x).slice(0, 10).reduce((s, x) => s + x, 0) }, { name: 'Losing windows', value: `${windows.filter(x => x < 0).length} of ${w}`, ok: windows.filter(x => x < 0).length <= w / 2 }] };
}
