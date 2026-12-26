import { useSyncExternalStore } from 'react';
import { BAR, Engine, FX, FIRM_LIMITS, INS, MockBroker, MockExchange, newConfig, trainOnMock, type BacktestResult, type Mode, type TradingConfig } from '@core';
import type { Features } from './features';
import { DEMO, api } from './api';

export interface Prefs { theme: 'light' | 'dark' | 'system'; ccy: 'INR' | 'USD' | 'EUR'; compact: boolean; alerts: Record<string, boolean>; accounts: Record<string, boolean> }
const PREFS: Prefs = { theme: 'system', ccy: 'INR', compact: false, alerts: { order: true, fill: true, strategy: true, data: true, signal: true }, accounts: { India: true, Global: true, Digital: true, Bonds: true } };
/** Identifies this tab and this page load, so a reload is never mistaken for a second tab. */
const PAGE = Date.now(), TAB = (() => { try { return (sessionStorage.tab ??= crypto.randomUUID()) as string; } catch { return String(Math.random()); } })();
/** Methods of the engine that become requests to the server. Everything else on the engine is only read. */
const SENDS = ['stop', 'resume', 'setMode', 'saveParams', 'saveConfig', 'approve', 'skip', 'closePosition', 'markRead', 'setAccounts'];
interface Meta { setup: boolean; stale: string[]; faults: any; book: { duplicates: number }; limits: Record<string, number>; features: Features; viewOnly: { web: string; minMobile: string }; caps: Record<string, number>; hasModel: boolean; drift: number; speed: number; access: Record<string, string> }
/** In the preview the whole market runs in this page. In the real app the server trades, and this object is a live copy of what it holds. */
class Sim {
  md!: MockExchange; broker!: MockBroker; engine!: Engine; speed = 1; prefs: Prefs = structuredClone(PREFS); backtests: BacktestResult[] = []; draft: TradingConfig | null = null; ready = false; setupDone = false; owner = ''; saveError = '';
  private subs = new Set<() => void>(); private v = 0; private timer = 0; private lastSave = 0; private lastServer = 0; private base = 0; private later = 0; private saving = false; stale = false;
  /** Real app only. */
  link: 'off' | 'opening' | 'live' | 'lost' = 'off'; meta: Meta | null = null; onError: (m: string) => void = () => {}; onSignedOut: () => void = () => {}; private ws: WebSocket | null = null; private n = 0; private waits = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>(); private tries = 0; private retry = 0;
  /** Practice server: it cannot keep a line open, so this page asks every few seconds. One question at a time, in order. */
  private polling = 0; private line: Promise<unknown> = Promise.resolve(); private have: Record<string, string> = {}; private full = true;
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; }; version = () => this.v;
  changed = () => { this.v++; this.subs.forEach(f => f()); };
  private fresh(seed: number) { if (!DEMO) { this.md = new MockExchange(Date.now(), 1, 0); this.broker = new MockBroker(this.md); this.engine = new Engine(this.md, this.broker); return; } this.md = new MockExchange(DEMO ? Date.UTC(2026, 11, 14, 1, 30) : Date.now(), seed); this.broker = new MockBroker(this.md); this.engine = new Engine(this.md, this.broker); this.engine.model = trainOnMock(this.md.now()); }
  async open(owner: string) {
    if (this.ready && this.owner === owner) return; this.close(); this.owner = owner; let d: any = null;
    if (!DEMO) { try { const r = await api('GET', '/workspace'); d = r.data; this.base = r.saved; this.stale = false; const k = this.backup(owner); if (k && (k.base === r.saved || r.tab === TAB)) d = k.d; } catch { d = null; this.saveError = 'Your saved work could not be loaded, so changes will not be saved. Reload to try again.'; } }
    this.prefs = structuredClone(PREFS); this.backtests = []; this.setupDone = false; this.fresh(DEMO ? 11 : Math.floor(Math.random() * 1e6) + 1); this.speed = 1;
    if (!DEMO) { if (d?.v === 2) { this.prefs = { ...PREFS, ...d.prefs }; this.backtests = d.backtests ?? []; } else { await firmTheme.wait; if (firmTheme.v) this.prefs.theme = firmTheme.v; } await this.connect(true); return; }
    if (d?.v === 1) { this.md.load(d.md); this.broker.load(d.broker); this.engine.load(d.engine); this.engine.model = d.model; this.prefs = { ...PREFS, ...d.prefs }; this.setupDone = d.setupDone; this.speed = d.speed; }
    if (DEMO) this.sample(12); this.ready = true; this.timer = window.setInterval(() => this.loop(), 1000); this.changed();
  }
  /** Opens the live connection. It reconnects by itself and always starts again from a full copy, so nothing can be missed. */
  private async connect(first = false): Promise<void> {
    const owner = this.owner; if (first) this.link = 'opening'; let p: { url: string; pass: string; poll?: boolean }; try { p = await api('POST', '/live'); } catch (e: any) { if (e.status === 401) { this.onSignedOut(); return; } this.link = 'lost'; this.changed(); this.again(); if (first) await this.until(owner); return; }
    if (owner !== this.owner) return; if (p.poll) { this.full = true; const run = ++this.polling; void this.poll(run); if (first) await this.until(owner); return; } const ws = new WebSocket(p.url || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live`); this.ws = ws; ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', pass: p.pass, app: 'web' })); ws.onmessage = e => this.hear(JSON.parse(e.data));
    ws.onclose = e => { if (this.ws !== ws) return; this.ws = null; for (const w of this.waits.values()) w.no(new Error('The connection was lost, so we do not know if this was done. Check before you try again.')); this.waits.clear(); if (e.code === 4401 && this.link === 'live') { api('GET', '/me').then(() => this.again(), x => (x.status === 401 ? this.onSignedOut() : this.again())); } else this.again(); this.link = 'lost'; this.changed(); }; if (first) await this.until(owner);
  }
  private seen() { const last = (m: Mode) => this.engine.books[m].curve.at(-1)?.[0] ?? 0; return this.full ? { app: 'web' } : { app: 'web', t: this.md.t, bar: this.md.candles('NIFTYF', 1)[0]?.t, curve: { paper: last('paper'), live: last('live') }, have: this.have }; }
  private exchange(path: string, run: number, body: object = {}): Promise<any> { const go = this.line.then(async () => { if (run !== this.polling) throw new Error('Not connected to the trading server. Try again in a moment.'); const r = await api('POST', path, { ...this.seen(), ...body }); if (run === this.polling) { for (const m of r.msgs) this.hear(m); this.have = r.have; if (r.msgs.length) this.full = false; } return r; }); this.line = go.catch(() => {}); return go; }
  private async poll(run: number): Promise<void> {
    try { await this.exchange('/live/poll', run); } catch (e: any) { if (run !== this.polling) return; this.polling++; if (e.status === 401) { this.onSignedOut(); return; } this.link = 'lost'; this.changed(); this.again(); return; }
    if (run !== this.polling) return; const next = () => { clearTimeout(this.retry); document.removeEventListener('visibilitychange', next); if (run === this.polling) void this.poll(run); }; const away = document.visibilityState === 'hidden'; this.retry = window.setTimeout(next, away ? 30000 : 3000); if (away) document.addEventListener('visibilitychange', next);
  }
  private until(owner: string) { return new Promise<void>(r => { const f = () => { if (this.ready || owner !== this.owner) { off(); r(); } }, off = this.subscribe(f); f(); }); }
  private again() { clearTimeout(this.retry); this.retry = window.setTimeout(() => { if (this.owner) void this.connect(); }, Math.min(15000, 800 * 2 ** this.tries++)); }
  private hear(m: any) {
    if (m.type === 'tick') { this.md.follow(m); this.changed(); return; }
    if (m.type === 'snap') { this.md.load(m.md); this.engine.model = m.model; this.engine.books = { paper: { curve: [] }, live: { curve: [] } } as any; this.take(m.parts, m.curve); this.tries = 0; this.link = 'live'; this.ready = true; this.changed(); return; }
    if (m.type === 'acc') { this.take(m.parts, m.curve); this.changed(); return; }
    const w = this.waits.get(m.id); if (w) { this.waits.delete(m.id); m.error ? w.no(new Error(m.error)) : w.ok(m.result); }
  }
  private take({ meta, books, ...parts }: any, curve: any) { const e = this.engine; Object.assign(e, parts); if (books) for (const k of ['paper', 'live'] as Mode[]) e.books[k] = { ...books[k], curve: e.books[k].curve }; for (const k of ['paper', 'live'] as Mode[]) if (curve?.[k]) { const c = e.books[k].curve; c.push(...curve[k]); if (c.length > 4000) c.splice(0, c.length - 4000); } if (meta) { this.meta = meta; this.setupDone = meta.setup; e.setStale(meta.stale); this.broker.faults = meta.faults; this.broker.duplicatesBlocked = meta.book.duplicates; if (!meta.hasModel) e.model = null; e.caps = () => meta.limits; } }
  /** Asks the server to do one thing. Resolves with its answer. */
  request(cmd: string, args: unknown[], proof?: string): Promise<any> { if (this.link === 'live' && !this.ws) return this.exchange('/live/ask', this.polling, { cmd, args, proof }).then(r => { if (r.error) throw new Error(r.error); return r.result; }, (e: any) => { throw e.status === 0 || e.status >= 500 ? new Error('The server did not answer, so we do not know if this was done. Check before you try again.') : e; }); if (this.link !== 'live' || !this.ws) return Promise.reject(new Error('Not connected to the trading server. Try again in a moment.')); const id = ++this.n; return new Promise((ok, no) => { this.waits.set(id, { ok, no }); this.ws!.send(JSON.stringify({ id, cmd, args, proof })); setTimeout(() => { if (this.waits.delete(id)) no(new Error('The server did not answer in time. Check before you try again.')); }, 15000); }); }
  /** The strictest limit that applies: yours, your firm's or the platform's. */
  ceiling(k: keyof typeof FIRM_LIMITS) { return Math.min(FIRM_LIMITS[k], this.meta?.caps[k] ?? Infinity); }
  /** What the firm has switched on. In the preview everything is on. */
  can(k: 'backtest' | 'settings' | 'ai') { return this.meta?.features[k] ?? true; }
  market(a: string) { return this.meta?.features.markets[a as 'Forex'] ?? 'Live'; }
  /** Why this strategy cannot trade live for this person, or an empty string. */
  liveBlock(id: string) { return this.meta?.access[id] ?? ''; }
  close() { this.polling++; this.line = Promise.resolve(); const ws = this.ws; this.ws = null; ws?.close(); clearTimeout(this.retry); this.link = 'off'; clearInterval(this.timer); clearTimeout(this.later); this.later = 0; this.ready = false; this.owner = ''; this.saveError = ''; }
  /** Runs some simulated days at once, so there is something to look at. */
  sample(days: number) { const e = this.engine; e.config = { ...newConfig(this.md.now()), limits: e.config.limits, markets: ['Equities', 'Futures', 'Options', 'Forex', 'Crypto', 'Commodities', 'Bonds'] }; for (const [id, m] of [['trend-breakout', 'live'], ['range-return', 'live'], ['options-buyer', 'live'], ['session-momentum', 'paper']] as const) { e.strategies[id].mode = m; e.strategies[id].paperDays = m === 'live' ? 20 : 0; e.strategies[id].paperSince = this.md.now(); } this.setupDone = true; this.run(days * 1440); e.events.forEach((x, i) => (x.read = i > 4)); }
  run(minutes: number) { for (let i = 0; i < minutes; i++) { const b = this.md.step(); this.broker.step(); this.engine.tick(b); } }
  private loop() { if (this.speed > 0) { this.run(this.speed); this.changed(); } const n = Date.now(); if (n - this.lastServer > 45000) { this.lastServer = n; void this.save(); } }
  skip(days: number) { this.run(Math.round(days * 1440)); this.changed(); void this.save(); }
  /** Runs an action. `then` runs only after it really happened, with the answer. A refusal is shown in plain words. */
  act(f: (e: Engine) => unknown, then: (r: any) => void = () => {}, proof?: string) {
    if (DEMO) { const r = f(this.engine); this.changed(); void this.save(true); then(r); return; }
    const calls: [string, unknown[]][] = [], view = new Proxy(this.engine, { get: (e, k) => (SENDS.includes(String(k)) ? (...a: unknown[]) => { calls.push([String(k), a]); } : Reflect.get(e, k)) }); f(view);
    void (async () => { let r: any; for (const [c, a] of calls) r = await this.request(c, a, proof); this.changed(); then(r); })().catch(e => this.onError(e.message));
  }
  /** A reload can cut off a save. This keeps the last moment of this tab, so no click is lost. */
  keep = () => { if (!DEMO || !this.ready || this.stale) return; try { sessionStorage.backup = JSON.stringify({ owner: this.owner, base: this.base, d: this.data() }); } catch { /* full or blocked: the server copy is still used */ } };
  private backup(owner: string): { base: number; d: any } | null { try { const k = JSON.parse(sessionStorage.backup ?? 'null'); delete sessionStorage.backup; return k?.owner === owner ? k : null; } catch { return null; } }
  data(): any { if (!DEMO) return { v: 2, prefs: this.prefs, backtests: this.backtests }; return { v: 1, md: this.md.save(), broker: this.broker.save(), engine: this.engine.save(), model: this.engine.model, prefs: this.prefs, setupDone: this.setupDone, speed: this.speed }; }
  async save(force = false) {
    if (DEMO || !this.ready || this.stale || this.saveError.includes('loaded')) return; const wait = 4000 - (Date.now() - this.lastSave);
    if (this.saving || (!force && wait > 0)) { this.later ||= window.setTimeout(() => { this.later = 0; void this.save(true); }, Math.max(500, wait)); return; }
    this.saving = true; this.lastSave = Date.now(); const owner = this.owner;
    try { const r = await api('PUT', '/workspace', { data: this.data(), base: this.base, tab: TAB, page: PAGE }); if (owner === this.owner) { this.base = r.saved; if (this.saveError) { this.saveError = ''; this.changed(); } } }
    catch (e: any) {
      if (e.status === 409) { this.stale = true; this.saveError = 'This account was changed in another tab or device. Reload to continue from the latest copy. Changes made here will not be saved.'; } else this.saveError = `Your latest changes are not saved yet. ${e.message}`;
      this.changed();
    } finally { this.saving = false; }
  }
  setPrefs(p: Partial<Prefs>) { this.prefs = { ...this.prefs, ...p }; this.changed(); void this.save(true); }
  reset() { this.fresh(Math.floor(Math.random() * 1e6) + 1); this.setupDone = false; this.backtests = []; this.changed(); void this.save(true); }
}
/** The firm's default theme, used until the trader chooses one. */
export const firmTheme: { v: Prefs['theme'] | null; wait: Promise<unknown> } = { v: null, wait: Promise.resolve() };
export const sim = new Sim();
export const useLink = () => useSyncExternalStore(sim.subscribe, () => `${sim.link}${sim.ready}`).replace(/true|false/, '');
export function useSim() { useSyncExternalStore(sim.subscribe, sim.version); return sim.engine; }
const SIGN = { INR: '₹', USD: '$', EUR: '€' };
/** Amounts are kept in INR and converted only for display, using the fixed sample rates. */
export function money(n: number, sign = false, dec = 0) { const c = sim.prefs.ccy, v = n / (c === 'INR' ? 1 : FX[c]), a = Math.abs(v).toLocaleString(c === 'INR' ? 'en-IN' : 'en-GB', { maximumFractionDigits: dec, minimumFractionDigits: dec }); const zero = Number(Math.abs(v).toFixed(dec)) === 0; return `${zero ? '' : v < 0 ? '−' : sign ? '+' : ''}${SIGN[c]}${a}`; }
export const pct = (n: number, d = 1, sign = false) => `${Number(n.toFixed(d)) < 0 ? '−' : sign && n > 0 ? '+' : ''}${Math.abs(n).toFixed(d)}%`;
export const px = (id: string, n: number) => n.toLocaleString(INS[id].currency === 'INR' ? 'en-IN' : 'en-GB', { minimumFractionDigits: INS[id].decimals, maximumFractionDigits: INS[id].decimals });
export const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 4 });
const F = (o: Intl.DateTimeFormatOptions) => { const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', ...o }); return (t: number) => f.format(t); };
export const clock = F({ hour: '2-digit', minute: '2-digit' }), when = F({ day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }), date = F({ day: '2-digit', month: 'short', year: 'numeric' }), dayMonth = F({ day: 'numeric', month: 'short' });
export const curve = (m: Mode, from = 0, base = 0): [number, number][] => sim.engine.books[m].curve.filter(c => c[0] >= from).map(([t, v]) => [t, v + base]);
export { BAR };
