import type { BrokerEvent, BrokerOrder, BrokerProvider, MarketDataProvider, OrderState } from './types';
import { INS, inr, roundTick } from './instruments';
import { Rng } from './rng';

interface Held { o: BrokerOrder; brokerId: string; state: OrderState; filled: number; avg: number; fee: number; due: number; silent: boolean }
export interface BrokerFaults { rejectNext: number; loseNext: number; partialNext: number; offline: boolean; slow: boolean }

/** Pretend broker. Resting stops live here, so they still work while the platform is paused or disconnected. */
export class MockBroker implements BrokerProvider {
  readonly label = 'Mock broker'; readonly simulated = true;
  book: Record<string, Held> = {}; queue: BrokerEvent[] = []; private active = new Set<string>(); n = 1000; ticks = 0; duplicatesBlocked = 0;
  faults: BrokerFaults = { rejectNext: 0, loseNext: 0, partialNext: 0, offline: false, slow: false };
  private fn: (e: BrokerEvent) => void = () => {};
  constructor(private md: MarketDataProvider, public rng = new Rng(99)) {}
  onEvent(fn: (e: BrokerEvent) => void) { this.fn = fn; }
  online() { return !this.faults.offline; }
  private emit(e: BrokerEvent) { this.queue.push(e); }
  submit(o: BrokerOrder) {
    if (this.book[o.clientId]) { this.duplicatesBlocked++; return; }
    const f = this.faults, h: Held = { o: { ...o }, brokerId: `MB-${++this.n}`, state: 'Sent', filled: 0, avg: 0, fee: 0, due: this.ticks + (f.slow ? 3 : 0), silent: false };
    if (f.rejectNext > 0 && o.purpose === 'entry') { f.rejectNext--; h.state = 'Rejected'; this.book[o.clientId] = h; this.emit({ kind: 'rejected', clientId: o.clientId, reason: 'Broker: margin check failed (simulated)', t: this.md.now() }); return; }
    if (f.loseNext > 0 && o.purpose === 'entry') { f.loseNext--; h.silent = true; }
    this.book[o.clientId] = h; this.active.add(o.clientId);
    if (o.type === 'Stop') h.state = 'Waiting';
    if (!h.silent) this.emit({ kind: 'accepted', clientId: o.clientId, brokerId: h.brokerId, t: this.md.now() });
  }
  cancel(id: string) { const h = this.book[id]; if (h && ['Sent', 'Waiting', 'Partial'].includes(h.state)) { h.state = 'Cancelled'; this.emit({ kind: 'cancelled', clientId: id, t: this.md.now() }); } }
  modify(id: string, c: { price?: number; qty?: number }) { const h = this.book[id]; if (h && h.state === 'Waiting') { if (c.price != null) h.o.price = c.price; if (c.qty != null) h.o.qty = c.qty; } }
  query(id: string) {
    const h = this.book[id]; if (h) h.silent = false;
    this.emit({ kind: 'status', clientId: id, found: !!h, filled: h?.filled ?? 0, avg: h?.avg ?? 0, fee: h?.fee ?? 0, state: h?.state ?? 'Rejected', t: this.md.now() });
  }
  /** Runs once for every simulated minute. */
  step() {
    this.ticks++;
    for (const id of this.active) {
      const h = this.book[id]; if (!['Sent', 'Waiting', 'Partial'].includes(h.state)) { this.active.delete(id); continue; } if (this.ticks <= h.due) continue;
      const q = this.md.quote(h.o.instrument), i = INS[h.o.instrument], buy = h.o.side === 'Buy';
      if (h.o.type === 'Stop' && (buy ? q.last < h.o.price! : q.last > h.o.price!)) continue;
      if (h.o.type === 'Limit' && (buy ? q.ask > h.o.price! : q.bid < h.o.price!)) { h.state = 'Waiting'; continue; }
      const left = h.o.qty - h.filled; let qty = left;
      if (this.faults.partialNext > 0 && h.o.purpose === 'entry' && !h.filled && left >= i.lot * 2) { this.faults.partialNext--; qty = Math.floor(left / i.lot / 2) * i.lot; h.due = this.ticks + 2; }
      const slip = q.last * (i.spreadBps / 10000) * this.rng.next() * 0.5, price = roundTick(i.id, buy ? q.ask + slip : q.bid - slip), fee = (inr(i.id, qty, price) * i.feeBps) / 10000;
      h.avg = (h.avg * h.filled + price * qty) / (h.filled + qty); h.filled = Number((h.filled + qty).toFixed(6)); h.fee += fee; h.state = h.filled >= h.o.qty - 1e-9 ? 'Filled' : 'Partial';
      if (!h.silent) this.emit({ kind: 'fill', clientId: h.o.clientId, qty, price, fee, t: this.md.now() });
    }
    this.flush();
  }
  /** Nothing reaches the platform while the connection is down. It all arrives on reconnect. */
  flush() { if (this.faults.offline) return; while (this.queue.length) this.fn(this.queue.shift()!); }
  save() { const keep = Object.entries(this.book).slice(-250).concat(Object.entries(this.book).filter(([, h]) => h.state === 'Waiting')); return { book: Object.fromEntries(keep), queue: this.queue, n: this.n, ticks: this.ticks, dup: this.duplicatesBlocked, s: this.rng.s, faults: this.faults }; }
  load(d: any) { this.book = d.book; this.active = new Set(Object.keys(this.book)); this.queue = d.queue; this.n = d.n; this.ticks = d.ticks; this.duplicatesBlocked = d.dup; this.rng = new Rng(d.s); this.faults = d.faults; }
}
