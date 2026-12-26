import { describe, expect, it } from 'vitest';
import { Engine, MockBroker, MockExchange, STRATEGIES, defaults, checkEntry, SAFE_LIMITS, longHistory, runBacktest, trainOnMock, INSTRUMENTS, blackScholes, type Signal } from '@core';
const END = Date.UTC(2026, 11, 24, 6, 0);
const rig = (seed = 7) => { const md = new MockExchange(END, seed), br = new MockBroker(md), en = new Engine(md, br); const go = (n: number) => { for (let i = 0; i < n; i++) { const bar = md.step(); br.step(); en.tick(bar); } }; return { md, br, en, go }; };
const sig: Signal = { decision: 'Trade', side: 'Buy', score: 0.6, agree: 2, methods: 3, reasons: [], summary: 'test' };
const buy = (r: ReturnType<typeof rig>, id = 'EURUSD') => { r.en.config.skipEvents = false; r.en.config.automation = 'signals'; r.en.strategies['session-momentum'].mode = 'live'; return r.en.enter('session-momentum', id, 'Buy', r.md.quote(id).last * 0.01, sig, 'live'); };

describe('orders', () => {
  it('fills once and places a stop at the broker', () => { const r = rig(); expect(buy(r)).toBe(''); r.go(3); const p = r.en.positions[0]; expect(p.qty).toBeGreaterThan(0); expect(r.br.book[p.stopOrder!].state).toBe('Waiting'); expect(r.br.book[p.stopOrder!].o.qty).toBe(p.qty); });
  it('ignores a repeated client ID', () => { const r = rig(); buy(r); const o = r.en.orders.at(-1)!; r.br.submit({ clientId: o.id, instrument: 'EURUSD', side: 'Buy', qty: o.qty, type: 'Market', purpose: 'entry', tag: '' }); expect(r.br.duplicatesBlocked).toBe(1); r.go(3); expect(r.en.positions[0].qty).toBe(o.qty); });
  it('checks a lost reply instead of resending', () => { const r = rig(); r.br.faults.loseNext = 1; buy(r); const id = r.en.orders.at(-1)!.id; r.go(5); expect(r.en.orders.find(o => o.id === id)!.state).toBe('Unknown'); r.go(10); const o = r.en.orders.find(x => x.id === id)!; expect(o.state).toBe('Filled'); expect(r.en.orders.filter(x => x.purpose === 'entry').length).toBe(1); expect(r.en.positions[0].qty).toBe(o.qty); });
  it('keeps the stop size equal to a partly filled position', () => { const r = rig(); r.br.faults.partialNext = 1; buy(r); r.go(1); const p = r.en.positions[0]; expect(p.qty).toBeLessThan(r.en.orders.find(o => o.purpose === 'entry')!.qty); r.go(6); expect(r.br.book[p.stopOrder!].o.qty).toBe(p.qty); expect(p.qty).toBe(r.en.orders.find(o => o.purpose === 'entry')!.qty); });
  it('leaves no position after a rejection', () => { const r = rig(); r.br.faults.rejectNext = 1; buy(r); r.go(3); expect(r.en.positions.length).toBe(0); expect(r.en.orders[0].state).toBe('Rejected'); });
});
describe('stopping', () => {
  it('blocks entries but keeps protective stops', () => { const r = rig(); buy(r); r.go(3); const s = r.en.positions[0].stopOrder!; r.en.stop(2, 'test'); r.go(1); expect(r.br.book[s].state).toBe('Waiting'); expect(buy(r, 'GBPUSD')).toBe('Trading is stopped'); });
  it('lets a stop loss work while trading is stopped and while the broker is offline', () => { const r = rig(); buy(r); r.go(3); r.en.stop(1, 'test'); r.br.faults.offline = true; r.md.shock('EURUSD', -3); r.go(3); expect(r.en.positions.length).toBe(1); r.br.faults.offline = false; r.go(2); expect(r.en.positions.length).toBe(0); expect(r.en.trades[0].why).toBe('Stop reached'); });
  it('closes positions exactly once at the highest level', () => { const r = rig(); buy(r); r.go(3); r.en.stop(3, 'test'); r.go(4); expect(r.en.positions.length).toBe(0); expect(r.en.trades.length).toBe(1); expect(r.en.orders.filter(o => o.purpose === 'exit').length).toBe(1); });
});
describe('separate books', () => { it('does not let a paper loss stop live trading', () => { const r = rig(); r.en.books.paper.real = -300000; r.go(5); expect(r.en.books.paper.halted).toBe(true); expect(r.en.blocked('live')).toBe(''); expect(buy(r)).toBe(''); r.en.books.live.real = -300000; r.go(5); expect(r.en.blocked('live')).toMatch(/peak/); r.en.resume(); expect(r.en.books.live.halted).toBe(false); }); });
describe('risk', () => {
  const base = { instrument: 'EURUSD', side: 'Buy' as const, price: 1.17, stopDist: 0.005, capital: 2500000, reservePct: 20, equity: 2500000, dayPnl: 0, peak: 2500000, limits: { ...SAFE_LIMITS }, positions: [], mark: () => 1.17, stopLevel: 0, dayStopped: false, brokerOnline: true, dataAge: 0, maxAge: 120, spreadBps: 0.7, eventNear: false, sentLastSecond: 0, strategyOk: true, strategyNote: '', signalNote: '', pending: 0 };
  it('never risks more than the loss-per-trade limit', () => { const r = checkEntry(base); expect(r.ok).toBe(true); expect(r.qty * 0.005 * 90).toBeLessThanOrEqual(12500); });
  it.each([['stopped', { stopLevel: 1 }], ['old data', { dataAge: 500 }], ['daily loss', { dayPnl: -50000 }], ['drawdown', { equity: 2200000 }], ['offline', { brokerOnline: false }], ['wide spread', { spreadBps: 9 }], ['order rate', { sentLastSecond: 4 }]])('refuses when %s', (_n, x) => { const r = checkEntry({ ...base, ...x }); expect(r.ok).toBe(false); expect(r.qty).toBe(0); expect(r.gates.length).toBe(6); });
  it('refuses a trade that would be too small to matter', () => { const r = checkEntry({ ...base, limits: { ...SAFE_LIMITS, grossX: 0.1 } }); expect(r.ok).toBe(false); expect(r.reason).toMatch(/Too little room/); });
  it('refuses new entries on frozen prices', () => { const r = rig(); r.md.freeze('EURUSD', 60); r.go(10); expect(buy(r)).toMatch(/old/); });
  it('stops entries at the daily loss limit', () => { const r = rig(); buy(r); r.go(3); r.en.books.live.real = -60000; r.go(5); expect(r.en.books.live.dayStopped).toBe(true); });
});
describe('research', () => {
  it('gives the same result for the same inputs', () => { const a = { strategy: 'trend-breakout', params: defaults(STRATEGIES[0]), version: '1.0', instruments: ['NIFTYF'], from: Date.UTC(2023, 0, 1), to: Date.UTC(2025, 0, 1), capital: 2500000, riskPct: 0.5, slippagePct: 0.03, delay: true, fees: true, seed: 1 }; const x = runBacktest(a), y = runBacktest(a); expect(x.yearly).toBe(y.yearly); expect(x.trades.length).toBeGreaterThan(10); expect(runBacktest({ ...a, fees: false, slippagePct: 0 }).yearly).toBeGreaterThan(x.yearly); });
  it('makes the same decision when later candles are added', () => { const c = longHistory('RELIANCE', Date.UTC(2024, 0, 1), Date.UTC(2025, 0, 1)); for (const s of STRATEGIES) for (let k = 300; k < 700; k += 23) { const w = c.slice(0, k); expect(s.evaluate(w.slice(-260), defaults(s))).toEqual(s.evaluate(c.slice(k - 260, k), defaults(s))); } });
  it('prices options with put-call parity', () => { const a = blackScholes(100, 100, 0.5, 0.2, true), b = blackScholes(100, 100, 0.5, 0.2, false); expect(a.price - b.price).toBeCloseTo(100 - 100 * Math.exp(-0.065 * 0.5), 2); });
});
describe('scorer', () => { it('learns from a real training set and keeps unseen data apart', () => { const m = trainOnMock(END); expect(m.trained).toBeGreaterThan(400); expect(m.tested).toBeGreaterThan(100); expect([...m.w, m.bias, m.accuracy, m.baseline, ...m.bins.flatMap(b => [b.p, b.actual])].every(Number.isFinite)).toBe(true); expect(JSON.parse(JSON.stringify(m))).toEqual(m); }); });
describe('long run', () => {
  it('stays consistent for 8 simulated days with faults', () => {
    const r = rig(11); r.en.model = trainOnMock(END); r.en.config.markets.push('Options'); STRATEGIES.forEach((s, k) => (r.en.strategies[s.id].mode = k % 2 ? 'paper' : 'live'));
    for (let d = 0; d < 160; d++) { if (d % 9 === 0) r.br.faults.loseNext = 1; if (d % 7 === 0) r.br.faults.partialNext = 1; if (d % 13 === 0) r.br.faults.rejectNext = 1; if (d % 31 === 0) r.br.faults.offline = true; r.go(72); r.br.faults.offline = false;
      for (const p of r.en.open('live')) if (p.stopOrder) { const h = r.br.book[p.stopOrder]; expect(['Waiting', 'Sent', 'Filled', 'Cancelled', 'Partial']).toContain(h.state); if (h.state === 'Waiting') expect(h.o.qty).toBe(p.qty); } else expect(p.closing).toBeTruthy(); }
    const net = r.en.trades.reduce((s, t) => s + t.net, 0); expect(r.en.trades.length).toBeGreaterThan(20); expect(net).toBeCloseTo(r.en.books.paper.real + r.en.books.live.real, 0);
    // the broker's own net position must equal the platform's
    for (const i of INSTRUMENTS) { const b = Object.values(r.br.book).filter(h => h.o.instrument === i.id).reduce((s, h) => s + (h.o.side === 'Buy' ? 1 : -1) * h.filled, 0), p = r.en.open('live').filter(x => x.instrument === i.id).reduce((s, x) => s + (x.side === 'Buy' ? 1 : -1) * x.qty, 0); expect(b).toBeCloseTo(p, 4); }
    const saved = JSON.parse(JSON.stringify(r.en.save())); expect(JSON.stringify(saved).length).toBeLessThan(2_000_000);
    console.log('trades', r.en.trades.length, 'net', Math.round(net), r.en.tally, 'model acc', r.en.model.accuracy.toFixed(3), 'baseline', r.en.model.baseline.toFixed(3));
  });
});
