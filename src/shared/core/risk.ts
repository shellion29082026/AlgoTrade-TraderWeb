import type { Gate, Limits, Position, Side } from './types';
import { FX, INS, floorLot, inr } from './instruments';
export interface RiskInput {
  instrument: string; side: Side; price: number; stopDist: number; capital: number; reservePct: number; equity: number; dayPnl: number; peak: number; limits: Limits; positions: Position[];
  mark(id: string): number; stopLevel: number; dayStopped: boolean; brokerOnline: boolean; dataAge: number; maxAge: number; spreadBps: number; eventNear: boolean; sentLastSecond: number; strategyOk: boolean; strategyNote: string; signalNote: string; half?: boolean; pending: number; blockedBy?: string;
}
export interface RiskResult { ok: boolean; qty: number; wanted: number; gates: Gate[]; reason: string; note?: string }
export const exposure = (ps: Position[], mark: (id: string) => number) => ps.reduce((s, p) => s + inr(p.instrument, p.qty, mark(p.instrument)), 0);
/** Runs before every new entry. Exits that reduce risk never come through here, so they can never be blocked by it. */
export function checkEntry(r: RiskInput): RiskResult {
  const gates: Gate[] = [], i = INS[r.instrument], fx = FX[i.currency], L = r.limits; let reason = '', note: string | undefined;
  const add = (name: Gate['name'], fail: string | null, good: string, warn = false) => { if (reason) gates.push({ name, state: 'skip', detail: 'Not reached' }); else if (fail) { gates.push({ name, state: 'fail', detail: fail }); reason = fail; } else gates.push({ name, state: warn ? 'warn' : 'pass', detail: good }); };
  add('Platform', r.stopLevel ? 'Trading is stopped' : r.blockedBy ? r.blockedBy : r.dataAge > r.maxAge ? `Price is ${Math.round(r.dataAge)} s old` : r.eventNear ? 'Major event nearby' : null, 'Open, data fresh');
  const gross = exposure(r.positions, r.mark), mkt = exposure(r.positions.filter(p => INS[p.instrument].asset === i.asset), r.mark), marginUsed = r.positions.reduce((s, p) => s + inr(p.instrument, p.qty, r.mark(p.instrument)) * INS[p.instrument].margin, 0);
  const unit = r.price * fx, usable = r.capital * (1 - r.reservePct / 100), risk = r.capital * (L.perTradePct / 100) * (r.half ? 0.5 : 1);
  const caps: [string, number][] = [['Loss per trade', risk / (r.stopDist * fx)], ['Gross exposure', (r.capital * L.grossX - gross) / unit], [`${i.asset} share`, (r.capital * L.grossX * (L.marketPct / 100) - mkt) / unit], ['Cash and margin', (usable - marginUsed) / (unit * i.margin)]];
  const [why, min] = caps.reduce((a, b) => (b[1] < a[1] ? b : a)), qty = floorLot(r.instrument, Math.max(0, min)), wanted = Math.max(qty, floorLot(r.instrument, risk / (r.stopDist * fx)));
  const dd = r.peak ? ((r.peak - r.equity) / r.peak) * 100 : 0;
  add('Portfolio', r.dayStopped || -r.dayPnl >= r.capital * (L.perDayPct / 100) ? 'Daily loss limit reached' : dd >= L.drawdownPct ? 'Drop-from-peak limit reached' : r.positions.length + r.pending >= L.maxOpen ? `${L.maxOpen} positions already open` : qty <= 0 ? (why === 'Loss per trade' ? 'Smallest size risks more than your loss-per-trade limit' : `${why} limit would be passed`) : qty < wanted * 0.1 ? `Too little room left under the ${why.toLowerCase()} limit` : null, qty < wanted ? `Size cut by ${why.toLowerCase()}` : 'Within limits', qty < wanted);
  if (qty < wanted && !reason) note = `Reduced from ${wanted} to ${qty} by the ${why.toLowerCase()} limit`;
  add('Strategy', r.strategyOk ? null : r.strategyNote, r.strategyNote);
  add('Signal', null, r.signalNote);
  add('Execution', !r.brokerOnline ? 'Broker is offline' : r.spreadBps > i.spreadBps * 3 ? 'Spread is too wide' : r.sentLastSecond >= L.ordersPerSec ? 'Order-rate limit reached' : null, r.spreadBps > i.spreadBps * 1.5 ? 'Spread wider than usual' : 'Spread normal', r.spreadBps > i.spreadBps * 1.5);
  gates.push({ name: 'Order', state: reason ? 'skip' : 'pass', detail: reason ? 'Not reached' : 'Sent once' });
  return { ok: !reason, qty: reason ? 0 : qty, wanted, gates, reason, note };
}
