import type { AssetClass, Candle, Reason, Side } from './types';
import { atr, closes, highest, lowest, mean, rsi, sma, stdev, volumeRatio, zscore } from './indicators';

export type Params = Record<string, number>;
export interface ParamSpec { key: string; label: string; unit: string; min: number; max: number; step: number; def: number }
export interface Setup { side: Side; stopDist: number; technical: boolean; statistical: boolean; reasons: Reason[]; summary: string }
export interface Strategy {
  id: string; name: string; version: string; family: 'Trend' | 'Range' | 'Volatility' | 'Pairs' | 'Options'; short: string;
  markets: AssetClass[]; styles: string[]; weak: string; rules: [string, string][]; params: ParamSpec[];
  evaluate(c: Candle[], p: Params, related?: Candle[]): { setup?: Setup; reasons: Reason[] };
  exit(c: Candle[], side: Side, bars: number, p: Params, related?: Candle[]): string | null;
}
const P = (key: string, label: string, unit: string, min: number, max: number, step: number, def: number): ParamSpec => ({ key, label, unit, min, max, step, def });
const STOP = P('stop', 'Stop distance', '× average range', 1, 5, 0.1, 2.5), HOLD = P('hold', 'Longest holding', 'candles', 12, 600, 12, 240);
const f = (n: number, d = 2) => n.toFixed(d);
const trend = (c: Candle[]) => { const a = sma(c, 60), b = sma(c, 240); return { a, b, up: a > b, gap: (a - b) / (atr(c, 48) || 1) }; };
const ratioZ = (c: Candle[], r: Candle[] | undefined, n: number) => { if (!r || r.length < n || c.length < n) return 0; const a = closes(c, n), b = closes(r, n); return zscore(a.map((x, i) => x / b[i])); };

export const STRATEGIES: Strategy[] = [
  {
    id: 'trend-breakout', name: 'Trend breakout', version: '1.0', family: 'Trend', short: 'Buys when price leaves a range on strong volume. Sells short in a falling trend.',
    markets: ['Futures', 'Equities', 'Commodities', 'Crypto', 'Options'], styles: ['Intraday', 'Swing', 'Multi-timeframe'], weak: 'Markets move sideways',
    rules: [['Enter', 'The longer trend is up. A candle closes above the highest price of the last {look} candles. Volume is at least {vol}× normal. The reverse for short trades.'], ['Size', 'Set by the loss-per-trade limit, then reduced for exposure, margin and lot size.'], ['Stop', '{stop}× the average candle range from entry. It follows price and never moves back.'], ['Exit', 'The stop is hit, the longer trend turns, or {hold} candles pass.'], ['Stay out', 'Wide spread, old data, a major event nearby, or methods disagree.']],
    params: [P('look', 'Breakout look-back', 'candles', 10, 60, 1, 20), P('vol', 'Volume needed', '× normal', 1, 3, 0.1, 1.2), STOP, HOLD],
    evaluate(c, p) {
      const t = trend(c), last = c[c.length - 1].c, hi = highest(c, p.look), lo = lowest(c, p.look), v = volumeRatio(c), a = atr(c, 48), side: Side | null = last > hi && t.up ? 'Buy' : last < lo && !t.up ? 'Sell' : null;
      const reasons: Reason[] = [{ label: 'Longer trend', value: t.up ? 'Up' : 'Down', ok: true }, { label: `Close beyond ${p.look}-candle range`, value: last > hi ? 'Above high' : last < lo ? 'Below low' : 'Inside', needed: 'Outside, with trend', ok: !!side }, { label: 'Volume', value: `${f(v)}×`, needed: `${p.vol}×`, ok: v >= p.vol }];
      if (!side || v < p.vol) return { reasons };
      return { reasons, setup: { side, stopDist: p.stop * a, technical: true, statistical: Math.abs(t.gap) > 0.6, reasons, summary: `${side === 'Buy' ? 'Broke above' : 'Fell below'} the ${p.look}-candle range on ${f(v, 1)}× volume` } };
    },
    exit(c, side, bars, p) { const t = trend(c); if (bars >= p.hold) return 'Longest holding time reached'; return (side === 'Buy') !== t.up && bars > 12 ? 'Longer trend turned' : null; },
  },
  {
    id: 'range-return', name: 'Range return', version: '1.0', family: 'Range', short: 'Trades back to average after an unusual move.',
    markets: ['Forex', 'Commodities', 'Bonds', 'Equities'], styles: ['Intraday', 'Swing'], weak: 'A strong trend starts',
    rules: [['Enter', 'Price is {z} standard deviations from its {look}-candle average while the longer trend is weak.'], ['Size', 'Set by the loss-per-trade limit, then reduced for exposure, margin and lot size.'], ['Stop', '{stop}× the average candle range from entry.'], ['Exit', 'Price returns to its average, the stop is hit, or {hold} candles pass.'], ['Stay out', 'A strong trend is running, spread is wide, or methods disagree.']],
    params: [P('look', 'Average length', 'candles', 20, 120, 1, 48), P('z', 'Unusual move', 'deviations', 1.5, 3.5, 0.1, 2.2), STOP, { ...HOLD, def: 96 }],
    evaluate(c, p) {
      const z = zscore(closes(c, p.look)), t = trend(c), flat = Math.abs(t.gap) < 3, r = rsi(c), side: Side = z < 0 ? 'Buy' : 'Sell';
      const reasons: Reason[] = [{ label: 'Distance from average', value: `${f(z)} deviations`, needed: `${p.z} either way`, ok: Math.abs(z) >= p.z }, { label: 'Longer trend', value: flat ? 'Weak' : 'Strong', needed: 'Weak', ok: flat }, { label: 'Momentum index', value: f(r, 0), needed: 'Below 35 or above 65', ok: r < 35 || r > 65 }];
      if (Math.abs(z) < p.z || !flat) return { reasons };
      return { reasons, setup: { side, stopDist: p.stop * atr(c, 48), technical: side === 'Buy' ? r < 35 : r > 65, statistical: true, reasons, summary: `Price is ${f(Math.abs(z), 1)} deviations ${z < 0 ? 'below' : 'above'} average in a flat market` } };
    },
    exit(c, side, bars, p) { const z = zscore(closes(c, p.look)); if (bars >= p.hold) return 'Longest holding time reached'; return (side === 'Buy' ? z >= 0 : z <= 0) ? 'Price returned to average' : null; },
  },
  {
    id: 'session-momentum', name: 'Session momentum', version: '1.0', family: 'Trend', short: 'Follows a fresh change of direction that agrees with the longer trend.',
    markets: ['Forex', 'Equities', 'Futures', 'Bonds'], styles: ['Intraday', 'Multi-timeframe'], weak: 'News reverses price',
    rules: [['Enter', 'The {fast}-candle average crosses the {slow}-candle average in the direction of the longer trend.'], ['Size', 'Set by the loss-per-trade limit, then reduced for exposure, margin and lot size.'], ['Stop', '{stop}× the average candle range from entry, following price.'], ['Exit', 'The averages cross back, the stop is hit, or {hold} candles pass.'], ['Stay out', 'Wide spread, a major event nearby, or methods disagree.']],
    params: [P('fast', 'Fast average', 'candles', 5, 30, 1, 12), P('slow', 'Slow average', 'candles', 30, 120, 1, 48), STOP, { ...HOLD, def: 144 }],
    evaluate(c, p) {
      const a = sma(c, p.fast), b = sma(c, p.slow), prev = c.slice(0, -1), a0 = sma(prev, p.fast), b0 = sma(prev, p.slow), t = trend(c), up = a > b && a0 <= b0, dn = a < b && a0 >= b0, side: Side | null = up && t.up ? 'Buy' : dn && !t.up ? 'Sell' : null, r = rsi(c);
      const reasons: Reason[] = [{ label: 'Averages', value: up ? 'Crossed up' : dn ? 'Crossed down' : 'No cross', needed: 'A fresh cross', ok: up || dn }, { label: 'Longer trend', value: t.up ? 'Up' : 'Down', needed: 'Same direction', ok: !!side }, { label: 'Momentum index', value: f(r, 0), ok: true }];
      if (!side) return { reasons };
      return { reasons, setup: { side, stopDist: p.stop * atr(c, 48), technical: true, statistical: side === 'Buy' ? r > 50 && r < 75 : r < 50 && r > 25, reasons, summary: `Momentum turned ${side === 'Buy' ? 'up' : 'down'} with the longer trend` } };
    },
    exit(c, side, bars, p) { if (bars >= p.hold) return 'Longest holding time reached'; return bars > 6 && (side === 'Buy' ? sma(c, p.fast) < sma(c, p.slow) : sma(c, p.fast) > sma(c, p.slow)) ? 'Momentum turned back' : null; },
  },
  {
    id: 'volatility-fade', name: 'Volatility fade', version: '1.0', family: 'Volatility', short: 'Trades when a sudden volatility jump starts to settle.',
    markets: ['Crypto', 'Futures', 'Commodities'], styles: ['Intraday'], weak: 'Shocks continue',
    rules: [['Enter', 'Recent movement is {jump}× normal, price is stretched, and the last candle turns back.'], ['Size', 'Set by the loss-per-trade limit, then reduced for exposure, margin and lot size.'], ['Stop', '{stop}× the average candle range from entry.'], ['Exit', 'Price returns to its 24-candle average, the stop is hit, or {hold} candles pass.'], ['Stay out', 'Movement is normal, spread is wide, or methods disagree.']],
    params: [P('jump', 'Movement needed', '× normal', 1.2, 3, 0.1, 1.4), { ...STOP, def: 3 }, { ...HOLD, def: 72 }],
    evaluate(c, p) {
      const k = atr(c, 12) / (atr(c, 144) || 1), z = zscore(closes(c, 24)), l = c[c.length - 1], turn = z > 0 ? l.c < l.o : l.c > l.o, side: Side = z > 0 ? 'Sell' : 'Buy';
      const reasons: Reason[] = [{ label: 'Movement against normal', value: `${f(k)}×`, needed: `${p.jump}×`, ok: k >= p.jump }, { label: 'Price stretch', value: `${f(z)} deviations`, needed: '1.2 either way', ok: Math.abs(z) >= 1.2 }, { label: 'Last candle', value: turn ? 'Turning back' : 'Still running', needed: 'Turning back', ok: turn }];
      if (k < p.jump || Math.abs(z) < 1.2 || !turn) return { reasons };
      return { reasons, setup: { side, stopDist: p.stop * atr(c, 48), technical: true, statistical: Math.abs(z) > 1.5, reasons, summary: `A ${f(k, 1)}× volatility jump is settling` } };
    },
    exit(c, side, bars, p) { const z = zscore(closes(c, 24)); if (bars >= p.hold) return 'Longest holding time reached'; return (side === 'Buy' ? z >= 0 : z <= 0) ? 'Price returned to average' : null; },
  },
  {
    id: 'relative-value', name: 'Relative value', version: '1.0', family: 'Pairs', short: 'Trades one asset when its gap to a related one is unusual.',
    markets: ['Equities', 'Forex', 'Crypto'], styles: ['Intraday', 'Swing'], weak: 'The relationship breaks',
    rules: [['Enter', 'The price ratio to the related asset is {z} deviations from its {look}-candle average.'], ['Size', 'Set by the loss-per-trade limit, then reduced for exposure, margin and lot size.'], ['Stop', '{stop}× the average candle range from entry.'], ['Exit', 'The ratio returns to average, the stop is hit, or {hold} candles pass.'], ['Stay out', 'No related asset, spread is wide, or methods disagree.']],
    params: [P('look', 'Average length', 'candles', 40, 200, 5, 96), P('z', 'Unusual gap', 'deviations', 1.5, 3.5, 0.1, 2.3), STOP, { ...HOLD, def: 192 }],
    evaluate(c, p, rel) {
      const z = ratioZ(c, rel, p.look), side: Side = z < 0 ? 'Buy' : 'Sell', r = rsi(c);
      const reasons: Reason[] = [{ label: 'Gap to related asset', value: rel ? `${f(z)} deviations` : 'No pair', needed: `${p.z} either way`, ok: Math.abs(z) >= p.z }, { label: 'Momentum index', value: f(r, 0), needed: 'Below 45 or above 55', ok: side === 'Buy' ? r < 45 : r > 55 }];
      if (Math.abs(z) < p.z) return { reasons };
      return { reasons, setup: { side, stopDist: p.stop * atr(c, 48), technical: side === 'Buy' ? r < 45 : r > 55, statistical: true, reasons, summary: `Priced ${f(Math.abs(z), 1)} deviations ${z < 0 ? 'low' : 'high'} against its related asset` } };
    },
    exit(c, side, bars, p, rel) { if (bars >= p.hold) return 'Longest holding time reached'; const z = ratioZ(c, rel, p.look); return (side === 'Buy' ? z >= 0 : z <= 0) ? 'Gap closed' : null; },
  },
  {
    id: 'options-buyer', name: 'Options buyer', version: '1.0', family: 'Options', short: 'Buys options when price starts to run. Never sells options.',
    markets: ['Options'], styles: ['Intraday', 'Swing'], weak: 'Prices stay still and time value drains',
    rules: [['Enter', 'The option closes above its highest price of the last {look} candles and its short trend is up.'], ['Size', 'Set by the loss-per-trade limit. The most that can be lost is the premium paid.'], ['Stop', '{stop}× the average candle range below entry, following price.'], ['Exit', 'The short trend turns, the stop is hit, or {hold} candles pass.'], ['Stay out', 'Wide spread, or methods disagree. Selling options is not supported.']],
    params: [P('look', 'Breakout look-back', 'candles', 10, 60, 1, 24), { ...STOP, def: 3 }, { ...HOLD, def: 96 }],
    evaluate(c, p) {
      const last = c[c.length - 1].c, hi = highest(c, p.look), up = sma(c, 12) > sma(c, 48), k = stdev(closes(c, 24)) / (mean(closes(c, 24)) || 1);
      const reasons: Reason[] = [{ label: 'Close above recent high', value: last > hi ? 'Yes' : 'No', needed: 'Yes', ok: last > hi }, { label: 'Short trend', value: up ? 'Up' : 'Down', needed: 'Up', ok: up }, { label: 'Price movement', value: `${f(k * 100, 1)}%`, needed: 'Above 1%', ok: k > 0.01 }];
      if (last <= hi || !up) return { reasons };
      return { reasons, setup: { side: 'Buy', stopDist: p.stop * atr(c, 48), technical: true, statistical: k > 0.01, reasons, summary: 'Option price broke out while its short trend is up' } };
    },
    exit(c, _s, bars, p) { if (bars >= p.hold) return 'Longest holding time reached'; return bars > 6 && sma(c, 12) < sma(c, 48) ? 'Short trend turned' : null; },
  },
];
export const STRAT: Record<string, Strategy> = Object.fromEntries(STRATEGIES.map(s => [s.id, s]));
export const defaults = (s: Strategy): Params => Object.fromEntries(s.params.map(p => [p.key, p.def]));
export const fillRule = (t: string, p: Params) => t.replace(/\{(\w+)\}/g, (_, k) => String(p[k]));
export const WARMUP = 241;
