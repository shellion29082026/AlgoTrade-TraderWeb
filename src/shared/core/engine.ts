import type { Limits, BrokerEvent, BrokerProvider, Candle, Decision, EventLevel, MarketDataProvider, Mode, Order, PlatformEvent, Position, Reason, Side, Signal, Trade, TradingConfig, Gate } from './types';
import { FX, INS, INSTRUMENTS, RELATED, inr, roundTick } from './instruments';
import { STRATEGIES, STRAT, WARMUP, defaults, type Params } from './strategies';
import { decide } from './signal';
import { checkEntry } from './risk';
import { sma } from './indicators';
import { drift, features, type Model } from './scorer';

export type StrategyMode = 'off' | 'paper' | 'live' | 'paused';
export interface StrategyState { mode: StrategyMode; was?: 'paper' | 'live'; params: Params; version: string; versions: { version: string; params: Params; t: number }[]; paperSince?: number; paperDays: number; lastDay?: number }
export interface DecisionLog { t: number; strategy: string; instrument: string; decision: Decision; score: number; agree: number; methods: number; summary: string; reasons: Reason[]; gates: Gate[]; mode: Mode; order?: string }
export interface Approval { id: string; t: number; expires: number; strategy: string; instrument: string; side: Side; stopDist: number; signal: Signal; mode: Mode; half?: boolean }
export interface Book { real: number; fees: number; slip: number; peak: number; dayStart: number; dayStopped: boolean; halted: boolean; curve: [number, number][] }
export interface Control { level: 0 | 1 | 2 | 3; since: number; reason: string; auto: boolean }
export const SAFE_LIMITS = { perTradePct: 0.5, perDayPct: 2, drawdownPct: 10, grossX: 2, marketPct: 55, maxOpen: 8, ordersPerSec: 4 };
export const FIRM_LIMITS = { perTradePct: 1, perDayPct: 3, drawdownPct: 15, grossX: 3, marketPct: 60, maxOpen: 12, ordersPerSec: 8 };
export const PAPER_DAYS = 20, MAX_AGE = 120, DAY = 864e5, IST = 5.5 * 36e5;
export const newConfig = (t: number): TradingConfig => ({ version: 1, savedAt: t, markets: ['Equities', 'Futures', 'Forex', 'Crypto', 'Commodities', 'Bonds'], styles: ['Intraday', 'Swing', 'Multi-timeframe'], capital: 2500000, reservePct: 20, methods: ['Statistical', 'Technical', 'AI'], minAgree: 2, minScore: 0.5, onDisagree: 'abstain', automation: 'full', limits: { ...SAFE_LIMITS }, overnight: true, skipEvents: true, useAI: true });
const book = (): Book => ({ real: 0, fees: 0, slip: 0, peak: 0, dayStart: 0, dayStopped: false, halted: false, curve: [] });
const eventAt = (t: number) => Math.floor((t + IST) / DAY) * DAY - IST + 19 * 36e5;

/** The whole trading loop. It has no screen code, so it can move unchanged into a server worker. */
export class Engine {
  config: TradingConfig; history: TradingConfig[] = []; strategies: Record<string, StrategyState> = {};
  positions: Position[] = []; orders: Order[] = []; trades: Trade[] = []; events: PlatformEvent[] = []; decisions: DecisionLog[] = []; refusals: DecisionLog[] = []; approvals: Approval[] = [];
  latest: Record<string, DecisionLog> = {}; tally: Record<Decision, number> = { Trade: 0, Wait: 0, Stop: 0, Abstain: 0 };
  books: Record<Mode, Book> = { paper: book(), live: book() }; control: Control = { level: 0, since: 0, reason: '', auto: false }; seq = 0; ticks = 0; accountsOff: string[] = []; recentX: number[][] = [];
  model: Model | null = null; private stale = new Set<string>(); private sent: number[] = []; private wasOnline = true;
  constructor(public md: MarketDataProvider, public broker: BrokerProvider) {
    this.config = newConfig(md.now());
    for (const s of STRATEGIES) this.strategies[s.id] = { mode: 'off', params: defaults(s), version: s.version, versions: [{ version: s.version, params: defaults(s), t: md.now() }], paperDays: 0 };
    broker.onEvent(e => this.onBroker(e));
  }
  /** Set by the server. Returns why a new entry is not allowed, or an empty string. Exits never ask. */
  guard: (strategy: string, instrument: string, mode: Mode) => string = () => '';
  /** Whether half-size trades are allowed when methods disagree. */
  halfOk: (mode: Mode) => boolean = () => true;
  /** Ceilings from the firm and the platform, for one market. The tighter value always wins. */
  caps: (asset?: string) => Partial<Limits> & { maxAge?: number } = () => ({});
  limitsFor(asset?: string): Limits { const c = this.caps(asset), o = { ...this.config.limits }; for (const k of Object.keys(o) as (keyof Limits)[]) if (c[k] != null) o[k] = Math.min(o[k], c[k]!); return o; }
  mark = (id: string) => this.md.quote(id).last;
  day = (t = this.md.now()) => Math.floor((t + IST) / DAY);
  pnl(p: Position) { return inr(p.instrument, p.qty, (this.mark(p.instrument) - p.avg) * (p.side === 'Buy' ? 1 : -1)) - p.fees; }
  open(m: Mode) { return this.positions.filter(p => p.mode === m && p.qty > 0); }
  equity(m: Mode) { return this.config.capital + this.books[m].real + this.open(m).reduce((s, p) => s + this.pnl(p), 0); }
  dayPnl(m: Mode) { return this.equity(m) - this.config.capital - this.books[m].dayStart; }
  drawdown(m: Mode) { const e = this.equity(m), k = Math.max(this.books[m].peak + this.config.capital, e); return ((k - e) / k) * 100; }
  modelDrift() { return this.model ? drift(this.model, this.recentX.slice(-60)) : 0; }
  note(level: EventLevel, kind: string, title: string, detail: string, link?: string) { this.events.unshift({ id: `E${++this.seq}`, t: this.md.now(), level, title, detail, link, kind }); if (this.events.length > 300) { const i = this.events.findLastIndex(e => ['fill', 'signal'].includes(e.kind)); this.events.splice(i > 100 ? i : this.events.length - 1, 1); } }

  /** Call once per simulated minute, after the market has moved. */
  tick(barClosed: boolean) {
    this.ticks++; const t = this.md.now(); this.sent = this.sent.filter(x => x > this.ticks - 1);
    const on = this.broker.online(); if (on !== this.wasOnline) { this.wasOnline = on; this.note(on ? 'Resolved' : 'Critical', 'broker', on ? 'Broker connection restored' : 'Broker connection lost', on ? 'Orders are being checked against the broker record.' : 'New entries are blocked. Stops held at the broker stay active.', '/orders'); if (on) for (const o of this.orders) if (['Sent', 'Partial', 'Unknown'].includes(o.state) && o.mode === 'live') this.broker.query(o.id); }
    this.checkPending(t); this.checkStops(); this.approvals = this.approvals.filter(a => a.expires > t);
    if (!barClosed) return;
    this.checkData(); this.limits(t);
    for (const s of STRATEGIES) { const st = this.strategies[s.id]; if (st.mode === 'paper' && st.lastDay !== this.day()) { st.lastDay = this.day(); st.paperDays++; } }
    { const i = INSTRUMENTS[Math.round(t / 3e5) % INSTRUMENTS.length], c = this.md.candles(i.id, 260); if (c.length >= WARMUP) { this.recentX.push(features(c, sma(c, 12) > sma(c, 48) ? 'Buy' : 'Sell')); if (this.recentX.length > 200) this.recentX.shift(); } }
    this.manage(t); this.scan(t);
    for (const m of ['paper', 'live'] as Mode[]) { const c = this.books[m].curve; c.push([t, Math.round(this.equity(m) - this.config.capital)]); if (c.length > 4000) c.splice(0, c.length - 4000); }
  }
  private checkData() {
    for (const i of INSTRUMENTS) { const old = this.md.quote(i.id).age > MAX_AGE; if (old && !this.stale.has(i.id)) { this.stale.add(i.id); this.note('Warning', 'data', `Price data stopped: ${i.name}`, 'New entries are paused for this market. Existing stops stay active.', `/markets/${i.id}`); } if (!old && this.stale.delete(i.id)) this.note('Resolved', 'data', `Price data is back: ${i.name}`, 'New entries can start again.'); }
  }
  /** Why new entries are off for this mode, or an empty string. Paper problems never stop live trading. */
  blocked(m: Mode) { return this.control.level ? 'Trading is stopped' : this.books[m].halted ? 'Drop-from-peak limit reached' : this.books[m].dayStopped ? 'Daily loss limit reached' : ''; }
  isStale = (id: string) => this.stale.has(id);
  private limits(t: number) {
    const L = this.limitsFor();
    for (const m of ['paper', 'live'] as Mode[]) {
      const b = this.books[m], e = this.equity(m) - this.config.capital, last = b.curve[b.curve.length - 1];
      if (last && this.day(last[0]) !== this.day(t)) { b.dayStart = e; if (b.dayStopped) { b.dayStopped = false; this.note('Resolved', 'limit', `New day: ${m} entries allowed again`, 'The daily loss count has been reset.'); } }
      b.peak = Math.max(b.peak, e);
      if (!b.dayStopped && e - b.dayStart <= -(this.config.capital * L.perDayPct) / 100) { b.dayStopped = true; this.note('Critical', 'limit', `Daily loss limit reached (${m})`, 'New entries are blocked until the next day. Stops and exits continue.', '/risk'); }
      if (!b.halted && this.drawdown(m) >= L.drawdownPct) { b.halted = true; this.approvals = this.approvals.filter(a => a.mode !== m); this.note('Critical', 'stop', `Drop from peak passed ${L.drawdownPct}% (${m})`, `New ${m} entries are stopped until you resume. Stops and exits continue.`, '/risk'); }
    }
  }
  bars(p: { openedAt: number }) { return Math.round((this.md.now() - p.openedAt) / 3e5); }
  private manage(t: number) {
    for (const p of [...this.positions]) {
      if (p.closing || !p.qty || this.isStale(p.instrument)) continue;
      const s = STRAT[p.strategy], st = this.strategies[p.strategy], c = this.md.candles(p.instrument, 260), last = c[c.length - 1].c, d = p.side === 'Buy' ? 1 : -1;
      const why = s.exit(c, p.side, this.bars(p), st.params, RELATED[p.instrument] ? this.md.candles(RELATED[p.instrument], 260) : undefined);
      const minute = Math.floor((t + IST) / 6e4) % 1440; const night = !this.config.overnight && minute >= 23 * 60 + 30;
      if (why || night) { this.close(p, why ?? 'Closed before the day ended'); continue; }
      if (s.family === 'Trend' || s.family === 'Options') {
        p.peak = d > 0 ? Math.max(p.peak, last) : Math.min(p.peak, last); const dist = p.riskAtEntry, ns = roundTick(p.instrument, p.peak - d * dist);
        if (d * (ns - p.stop) > INS[p.instrument].tick) { p.stop = ns; if (p.stopOrder) this.broker.modify(p.stopOrder, { price: ns }); }
      }
    }
  }
  private scan(t: number) {
    const near = this.config.skipEvents && Math.abs(t - eventAt(t)) <= 18e5;
    for (const s of STRATEGIES) {
      const st = this.strategies[s.id]; if (st.mode !== 'paper' && st.mode !== 'live') continue; const mode: Mode = st.mode; if (this.blocked(mode)) continue;
      for (const i of INSTRUMENTS) {
        if (this.accountsOff.includes(i.account) || !s.markets.includes(i.asset) || !this.config.markets.includes(i.asset) || this.guard(s.id, i.id, mode)) continue;
        if (this.positions.some(p => p.instrument === i.id && p.mode === mode) || this.orders.some(o => o.instrument === i.id && o.mode === mode && o.purpose === 'entry' && ['Sent', 'Partial', 'Unknown'].includes(o.state))) continue;
        const c = this.md.candles(i.id, 260); if (c.length < WARMUP) continue;
        const sig = decide(s, c, st.params, this.config, this.model, RELATED[i.id] ? this.md.candles(RELATED[i.id], 260) : undefined);
        let half = false; if (sig.decision === 'Abstain' && this.config.onDisagree === 'half' && this.halfOk(mode) && sig.agree > 0) { sig.decision = 'Trade'; half = true; sig.summary += '. Half size used'; }
        const log: DecisionLog = { t, strategy: s.id, instrument: i.id, decision: sig.decision, score: sig.score, agree: sig.agree, methods: sig.methods, summary: sig.summary, reasons: sig.reasons, gates: [], mode };
        this.latest[`${s.id}|${i.id}`] = log;
        if (sig.decision !== 'Trade') { this.tally[sig.decision]++; if (sig.decision === 'Abstain') this.log(log); continue; }
        if (this.config.automation === 'full') this.enter(s.id, i.id, sig.side!, sig.stopDist!, sig, mode, near, half, log);
        else { log.summary += this.config.automation === 'ask' ? '. Waiting for your approval' : '. Signal only'; this.tally.Trade++; this.log(log); if (this.config.automation === 'ask') { this.approvals.push({ id: `A${++this.seq}`, t, expires: t + 15 * 6e4, strategy: s.id, instrument: i.id, side: sig.side!, stopDist: sig.stopDist!, signal: sig, mode, half }); } this.note('Information', 'signal', `${sig.side} idea: ${i.name}`, sig.summary, '/live'); }
      }
    }
  }
  private log(d: DecisionLog) { this.decisions.unshift(d); if (this.decisions.length > 250) this.decisions.pop(); }
  approve(id: string) { const a = this.approvals.find(x => x.id === id); this.approvals = this.approvals.filter(x => x.id !== id); if (!a || a.expires <= this.md.now()) return 'This idea has expired.'; const near = this.config.skipEvents && Math.abs(this.md.now() - eventAt(this.md.now())) <= 18e5; return this.enter(a.strategy, a.instrument, a.side, a.stopDist, a.signal, a.mode, near, a.half); }
  skip(id: string) { this.approvals = this.approvals.filter(x => x.id !== id); }

  /** Six gates, then exactly one order. Returns a reason when the trade is refused. */
  enter(sid: string, iid: string, side: Side, stopDist: number, sig: Signal, mode: Mode, eventNear = false, half = false, log?: DecisionLog): string {
    const st = this.strategies[sid], q = this.md.quote(iid), t = this.md.now(), px = side === 'Buy' ? q.ask : q.bid, b = this.books[mode];
    const pending = this.orders.filter(o => o.mode === mode && o.purpose === 'entry' && ['Sent', 'Unknown'].includes(o.state));
    const refuse = this.guard(sid, iid, mode), cap = this.caps(INS[iid].asset), r = checkEntry({ instrument: iid, side, price: px, stopDist, capital: this.config.capital, reservePct: this.config.reservePct, equity: this.equity(mode), dayPnl: this.dayPnl(mode), peak: b.peak + this.config.capital, limits: this.limitsFor(INS[iid].asset),
      positions: [...this.open(mode), ...pending.map(o => ({ instrument: o.instrument, qty: o.qty - o.filled } as Position))], mark: this.mark, stopLevel: this.control.level || (b.halted ? 1 : 0), dayStopped: b.dayStopped, brokerOnline: mode === 'paper' || this.broker.online(), dataAge: q.age, maxAge: Math.min(MAX_AGE, cap.maxAge ?? MAX_AGE), blockedBy: refuse, spreadBps: ((q.ask - q.bid) / q.last) * 10000, eventNear, sentLastSecond: this.sent.length, strategyOk: st.mode === mode && !this.accountsOff.includes(INS[iid].account), strategyNote: this.accountsOff.includes(INS[iid].account) ? 'Account is disconnected' : st.mode === mode ? `Version ${st.version} active` : 'Strategy is not running', signalNote: `${sig.agree} of ${sig.methods} agree`, half, pending: 0 });
    log ??= { t, strategy: sid, instrument: iid, decision: 'Trade', score: sig.score, agree: sig.agree, methods: sig.methods, summary: sig.summary, reasons: sig.reasons, gates: [], mode };
    log.gates = r.gates; log.decision = r.ok ? 'Trade' : 'Stop'; if (!r.ok) log.summary = r.reason; const before = this.latest[`${sid}|${iid}|refused`], repeat = !r.ok && before?.summary === r.reason && t - before.t < 36e5; this.tally[log.decision]++; if (!r.ok && !repeat) this.latest[`${sid}|${iid}|refused`] = log; if (!repeat) { this.log(log); if (!r.ok) { this.refusals.unshift(log); if (this.refusals.length > 60) this.refusals.pop(); } }
    if (!r.ok) return r.reason;
    this.sent.push(this.ticks);
    const o = this.make(iid, side, r.qty, 'Market', 'entry', sid, mode, { asked: r.wanted, gates: r.gates, reasons: sig.reasons, score: sig.score, stopDist });
    o.timeline.unshift({ t, step: 'Signal created', detail: `${side}, score ${sig.score.toFixed(2)}. ${sig.summary}` }, { t, step: 'Risk check', detail: r.note ?? 'All limits passed' }); log.order = o.id; (o as any).stopDist = stopDist;
    this.send(o); return '';
  }
  private make(iid: string, side: Side, qty: number, type: Order['type'], purpose: Order['purpose'], strategy: string, mode: Mode, x: any = {}): Order {
    const t = this.md.now(), o: Order = { id: `${mode === 'live' ? 'L' : 'P'}-${100000 + ++this.seq}`, t, instrument: iid, side, qty, filled: 0, avg: 0, fee: 0, type, purpose, strategy, state: 'Sent', mode, asked: x.asked ?? qty, decisionPrice: this.mark(iid), gates: x.gates ?? [], reasons: x.reasons ?? [], score: x.score ?? 0, price: x.price, reason: x.reason, timeline: [], queries: 0, sentAt: this.ticks, versions: { strategy: this.strategies[strategy].version, model: this.model?.version ?? 'none', config: this.config.version } };
    this.orders.unshift(o); if (this.orders.length % 50 === 0) this.orders = this.keep(300); return o;
  }
  /** Newest finished orders for each mode, plus everything still open. One busy mode never pushes out the other. */
  private keep(n: number) { const seen = { paper: 0, live: 0 }; return this.orders.filter(o => !['Filled', 'Rejected', 'Cancelled'].includes(o.state) || ++seen[o.mode] <= n); }
  private send(o: Order) {
    const t = this.md.now(); o.timeline.push({ t, step: 'Order sent', detail: o.mode === 'live' ? `Once, to ${this.broker.label}` : 'To the paper simulator' });
    if (o.mode === 'live') { this.broker.submit({ clientId: o.id, instrument: o.instrument, side: o.side, qty: o.qty, type: o.type, price: o.price, purpose: o.purpose, tag: `ALGO-${o.strategy}` }); return; }
    const q = this.md.quote(o.instrument), i = INS[o.instrument], px = roundTick(i.id, (o.side === 'Buy' ? q.ask : q.bid) * (1 + (o.side === 'Buy' ? 1 : -1) * (i.spreadBps / 40000)));
    this.fill(o, o.qty, px, (inr(i.id, o.qty, px) * i.feeBps) / 10000, t);
  }
  private onBroker(e: BrokerEvent) {
    const o = this.orders.find(x => x.id === e.clientId); if (!o) return;
    if (e.kind === 'accepted') { o.brokerId = e.brokerId; if (o.state === 'Sent' && o.purpose === 'stop') o.state = 'Waiting'; o.timeline.push({ t: e.t, step: 'Broker accepted', detail: e.brokerId }); }
    if (e.kind === 'fill') this.fill(o, e.qty, e.price, e.fee, e.t);
    if (e.kind === 'rejected') this.reject(o, e.reason, e.t);
    if (e.kind === 'cancelled') { o.state = 'Cancelled'; o.timeline.push({ t: e.t, step: 'Cancelled', detail: o.purpose === 'stop' ? 'Replaced by an exit order' : 'Cancelled at the broker' }); const p = this.positions.find(x => x.stopOrder === o.id); if (p) { p.stopOrder = undefined; if (p.closing) this.sendExit(p); } }
    if (e.kind === 'status') {
      const known = o.state === 'Unknown'; o.timeline.push({ t: e.t, step: 'Broker checked', detail: e.found ? `Broker says: ${e.state}, ${e.filled} filled` : 'Broker has no record yet' });
      if (e.found) { const more = Number((e.filled - o.filled).toFixed(6)); if (more > 0) this.fill(o, more, (e.avg * e.filled - o.avg * o.filled) / more, e.fee - o.fee, e.t); else if (['Rejected', 'Cancelled'].includes(e.state)) this.reject(o, `Broker status: ${e.state}`, e.t); else if (known) o.state = e.state === 'Waiting' ? 'Waiting' : 'Sent'; o.sentAt = this.ticks; if (known) this.note('Resolved', 'order', `Order confirmed: ${INS[o.instrument].name}`, `The broker record was used. State: ${e.state}. It was not sent twice.`, `/orders/${o.id}`); }
      else if (++o.queries >= 3) this.reject(o, 'Broker has no record of this order. It was not resent.', e.t);
    }
  }
  private reject(o: Order, reason: string, t: number) {
    o.state = 'Rejected'; o.reason = reason; o.timeline.push({ t, step: 'Rejected', detail: reason }); this.note(o.purpose === 'entry' ? 'Warning' : 'Critical', 'order', `Order rejected: ${INS[o.instrument].name}`, reason, `/orders/${o.id}`);
    const p = this.positions.find(x => x.instrument === o.instrument && x.mode === o.mode); if (!p) return;
    if (o.purpose === 'stop') { p.stopOrder = undefined; this.close(p, 'Stop order was rejected'); } if (o.purpose === 'exit') p.closing = undefined;
  }
  private fill(o: Order, qty: number, price: number, fee: number, t: number) {
    o.avg = (o.avg * o.filled + price * qty) / (o.filled + qty); o.filled = Number((o.filled + qty).toFixed(6)); o.fee += fee; o.state = o.filled >= o.qty - 1e-9 ? 'Filled' : 'Partial';
    o.timeline.push({ t, step: o.state === 'Filled' ? 'Filled' : 'Partly filled', detail: `${qty} at ${price.toFixed(INS[o.instrument].decimals)}` });
    const b = this.books[o.mode], d = o.side === 'Buy' ? 1 : -1, slip = Math.max(0, inr(o.instrument, qty, d * (price - o.decisionPrice)));
    if (o.purpose === 'entry') {
      let p = this.positions.find(x => x.instrument === o.instrument && x.mode === o.mode); const dist = (o as any).stopDist as number;
      if (p) { p.avg = (p.avg * p.qty + price * qty) / (p.qty + qty); p.qty = Number((p.qty + qty).toFixed(6)); p.fees += fee; if (p.stopOrder) this.broker.modify(p.stopOrder, { qty: p.qty }); }
      else {
        p = { instrument: o.instrument, strategy: o.strategy, mode: o.mode, side: o.side, qty, avg: price, stop: roundTick(o.instrument, price - d * dist), openedAt: t, riskAtEntry: dist, fees: fee, peak: price }; this.positions.push(p);
        if (o.mode === 'live') { const s = this.make(o.instrument, d > 0 ? 'Sell' : 'Buy', qty, 'Stop', 'stop', o.strategy, 'live', { price: p.stop }); p.stopOrder = s.id; this.send(s); }
        o.timeline.push({ t, step: 'Stop placed', detail: `${p.stop}${o.mode === 'live' ? ', held at the broker' : ', simulated'}` });
      }
      if (p.stopOrder) { const s = this.orders.find(x => x.id === p!.stopOrder); if (s) s.qty = p.qty; }
      b.slip += slip; (p as any).slip = ((p as any).slip ?? 0) + slip; if (o.state === 'Filled') this.note('Information', 'fill', `${o.side === 'Buy' ? 'Bought' : 'Sold short'} ${o.filled} ${INS[o.instrument].name}`, `${STRAT[o.strategy].name}, ${o.mode}`, `/orders/${o.id}`); return;
    }
    const p = this.positions.find(x => x.instrument === o.instrument && x.mode === o.mode); if (!p) return;
    const part = qty / p.qty, gross = inr(p.instrument, qty, (price - p.avg) * (p.side === 'Buy' ? 1 : -1)), fees = p.fees * part + fee, net = gross - fees; b.real += net; b.fees += fees; b.slip += slip;
    this.trades.unshift({ id: `T${++this.seq}`, instrument: p.instrument, strategy: p.strategy, mode: p.mode, side: p.side, qty, entry: p.avg, exit: price, openedAt: p.openedAt, closedAt: t, gross, fees, slippage: ((p as any).slip ?? 0) * part + slip, net, why: o.purpose === 'stop' ? 'Stop reached' : p.closing ?? 'Closed' }); if (this.trades.length > 2000) this.trades.pop();
    p.fees -= p.fees * part; p.qty = Number((p.qty - qty).toFixed(6));
    if (p.qty <= 1e-9) { this.positions = this.positions.filter(x => x !== p); if (p.stopOrder && o.purpose !== 'stop') this.broker.cancel(p.stopOrder); this.note('Information', 'fill', `Closed ${INS[o.instrument].name}`, `${this.trades[0].why}. Net ${net >= 0 ? '+' : '−'}₹${Math.abs(Math.round(net)).toLocaleString('en-IN')}, ${o.mode}`, `/orders/${o.id}`); }
  }
  private checkStops() { for (const p of [...this.positions]) if (p.mode === 'paper' && !this.isStale(p.instrument)) { const l = this.mark(p.instrument); if (p.side === 'Buy' ? l <= p.stop : l >= p.stop) { const o = this.make(p.instrument, p.side === 'Buy' ? 'Sell' : 'Buy', p.qty, 'Stop', 'stop', p.strategy, 'paper', { price: p.stop }); this.send(o); } } }
  /** A live exit first cancels the resting stop, so the two can never both fill. */
  close(p: Position, why: string) { if (p.closing) return; p.closing = why; if (p.mode === 'live' && p.stopOrder) this.broker.cancel(p.stopOrder); else this.sendExit(p); }
  private sendExit(p: Position) { this.send(this.make(p.instrument, p.side === 'Buy' ? 'Sell' : 'Buy', p.qty, 'Market', 'exit', p.strategy, p.mode, { reason: p.closing })); }
  private checkPending(_t: number) {
    if (!this.broker.online()) return;
    for (const o of this.orders) { if (o.mode !== 'live' || !['Sent', 'Unknown'].includes(o.state) || (o.purpose === 'stop' && o.brokerId)) continue; const age = this.ticks - o.sentAt; if (o.state === 'Sent' && age >= 4) { o.state = 'Unknown'; o.sentAt = this.ticks; o.timeline.push({ t: this.md.now(), step: 'No reply', detail: 'Marked unknown. Asking the broker, not resending.' }); this.note('Critical', 'order', `Order state unknown: ${INS[o.instrument].name}`, 'The broker did not reply. We are checking and will not send it again.', `/orders/${o.id}`); } else if (o.state === 'Unknown' && age > 0 && age % 6 === 0) this.broker.query(o.id); }
  }
  stop(level: 1 | 2 | 3, reason: string, auto = false) {
    this.control = { level, since: this.md.now(), reason, auto }; this.approvals = []; let n = 0;
    if (level >= 2) for (const o of this.orders) if (o.purpose === 'entry' && o.mode === 'live' && ['Sent', 'Waiting', 'Partial', 'Unknown'].includes(o.state)) { this.broker.cancel(o.id); n++; }
    if (level === 3) for (const p of [...this.positions]) this.close(p, 'Closed by stop control');
    this.note('Critical', 'stop', auto ? 'Trading stopped automatically' : 'Trading stopped by you', `${reason}. ${level === 3 ? 'Exit orders sent.' : level === 2 ? `${n} waiting orders cancelled. Protective stops stay active.` : 'Protective stops stay active.'}`, '/live');
  }
  /** Cancels live entries that are still waiting. Protective stops are never touched. */
  cancelWaiting(which: (o: Order) => boolean = () => true) { let n = 0; for (const o of this.orders) if (o.purpose === 'entry' && o.mode === 'live' && ['Sent', 'Waiting', 'Partial', 'Unknown'].includes(o.state) && which(o)) { this.broker.cancel(o.id); n++; } return n; }
  markRead() { for (const e of this.events) e.read = true; }
  setAccounts(off: string[]) { this.accountsOff = off; }
  closePosition(instrument: string, mode: Mode) { const p = this.positions.find(x => x.instrument === instrument && x.mode === mode); if (p) this.close(p, 'Closed by you'); return p ? '' : 'This position is already closed.'; }
  staleIds() { return [...this.stale]; }
  setStale(ids: string[]) { this.stale = new Set(ids); }
  resume() { for (const m of ['paper', 'live'] as Mode[]) { this.books[m].peak = this.equity(m) - this.config.capital; this.books[m].halted = false; } this.control = { level: 0, since: this.md.now(), reason: '', auto: false }; this.note('Information', 'stop', 'Trading resumed', 'New entries are allowed again.', '/live'); }
  setMode(id: string, mode: StrategyMode) { const s = this.strategies[id]; if (mode === 'paused') s.was = s.mode === 'live' ? 'live' : 'paper'; s.mode = mode; if (mode === 'paper') s.paperSince ??= this.md.now(); this.note('Information', 'strategy', `${STRAT[id].name}: ${mode}`, mode === 'paused' || mode === 'off' ? 'New entries stopped. Open positions keep their stops and exits.' : `Running in ${mode} mode.`, `/strategies/${id}`); }
  saveParams(id: string, params: Params) { const s = this.strategies[id], [a, b] = s.version.split('.').map(Number), version = `${a}.${Math.max(b, ...s.versions.map(v => Number(v.version.split('.')[1]))) + 1}`; s.versions.push({ version, params, t: this.md.now() }); s.params = params; s.version = version; const live = s.mode === 'live' || s.was === 'live'; if (s.mode === 'live' || s.mode === 'paper') s.mode = 'paper'; s.paperDays = 0; s.paperSince = this.md.now(); s.was = 'paper'; this.note('Information', 'strategy', `${STRAT[id].name} ${version} saved`, live ? 'Moved to paper. A changed strategy must pass paper trading again before live.' : 'The new version is ready to test.', `/strategies/${id}`); return version; }
  saveConfig(c: TradingConfig) { this.history.push(this.config); if (this.history.length > 30) this.history.shift(); this.config = { ...c, version: this.config.version + 1, savedAt: this.md.now() }; this.note('Information', 'config', `Setup version ${this.config.version} saved`, 'It applies to new entries. Open positions keep their own stops.', '/setup'); }
  readiness(id: string) { const s = this.strategies[id], t = this.trades.filter(x => x.strategy === id && x.mode === 'paper' && x.openedAt >= (s.paperSince ?? 0)), net = t.reduce((a, x) => a + x.net, 0); return [{ label: `${PAPER_DAYS} days in paper mode`, ok: s.paperDays >= PAPER_DAYS, value: `${Math.min(s.paperDays, PAPER_DAYS)} of ${PAPER_DAYS}` }, { label: 'At least 10 paper trades', ok: t.length >= 10, value: `${t.length}` }, { label: 'Paper loss inside your drop-from-peak limit', ok: net > (-this.config.capital * this.config.limits.drawdownPct) / 100, value: `${net >= 0 ? '+' : '−'}₹${Math.abs(Math.round(net)).toLocaleString('en-IN')}` }, { label: 'Broker connected', ok: this.broker.online(), value: this.broker.online() ? 'Yes' : 'No' }]; }
  save() { return { config: this.config, history: this.history, strategies: this.strategies, positions: this.positions, orders: this.keep(150), trades: this.trades.slice(0, 600), events: [...this.events.slice(0, 60), ...this.events.slice(60).filter(e => !['fill', 'signal'].includes(e.kind)).slice(0, 90)], refusals: this.refusals, decisions: this.decisions.slice(0, 120), tally: this.tally, books: this.books, control: this.control, seq: this.seq, ticks: this.ticks, accountsOff: this.accountsOff, recentX: this.recentX.slice(-60) }; }
  load(d: any) { Object.assign(this, d); }
}
export const summarise = (trades: Trade[]) => { const w = trades.filter(t => t.net > 0), sum = (f: (t: Trade) => number) => trades.reduce((s, t) => s + f(t), 0); return { n: trades.length, wins: w.length, winRate: trades.length ? w.length / trades.length : 0, net: sum(t => t.net), gross: sum(t => t.gross + t.slippage), fees: sum(t => t.fees), slip: sum(t => t.slippage) }; };
export const strategyCandles = (c: Candle[]) => c.slice(-260);
export { FX };
