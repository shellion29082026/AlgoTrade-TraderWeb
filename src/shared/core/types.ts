export type AssetClass = 'Equities' | 'Futures' | 'Options' | 'Forex' | 'Crypto' | 'Commodities' | 'Bonds';
export type Side = 'Buy' | 'Sell';
export type Mode = 'paper' | 'live';

export interface Instrument {
  id: string; name: string; asset: AssetClass; region: string; account: string;
  price: number; decimals: number; lot: number; tick: number; currency: 'INR' | 'USD' | 'JPY' | 'EUR';
  /** Typical move per 5-minute candle, as a fraction. */
  vol: number; spreadBps: number; feeBps: number; margin: number; group: string;
}
export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
export interface Quote { id: string; t: number; bid: number; ask: number; last: number; age: number }

/** REPLACE LATER: a licensed feed implements this and nothing else changes. */
export interface MarketDataProvider {
  readonly label: string; readonly simulated: boolean;
  now(): number;
  candles(id: string, limit?: number): Candle[];
  quote(id: string): Quote;
}

export type OrderPurpose = 'entry' | 'exit' | 'stop';
export type OrderState = 'Sent' | 'Waiting' | 'Partial' | 'Filled' | 'Rejected' | 'Cancelled' | 'Unknown';
export interface BrokerOrder {
  clientId: string; instrument: string; side: Side; qty: number; type: 'Market' | 'Limit' | 'Stop';
  price?: number; purpose: OrderPurpose; tag: string;
}
export type BrokerEvent =
  | { kind: 'accepted'; clientId: string; brokerId: string; t: number }
  | { kind: 'rejected'; clientId: string; reason: string; t: number }
  | { kind: 'fill'; clientId: string; qty: number; price: number; fee: number; t: number }
  | { kind: 'cancelled'; clientId: string; t: number }
  | { kind: 'status'; clientId: string; found: boolean; filled: number; avg: number; fee: number; state: OrderState; t: number };

/** REPLACE LATER: each real broker gets one adapter that implements this. */
export interface BrokerProvider {
  readonly label: string; readonly simulated: boolean;
  /** Must be idempotent: the same clientId may never create two orders. */
  submit(o: BrokerOrder): void;
  cancel(clientId: string): void;
  /** Change the price or quantity of a resting order in place. */
  modify(clientId: string, change: { price?: number; qty?: number }): void;
  /** Ask for the true state of an order. Used instead of resending. */
  query(clientId: string): void;
  onEvent(fn: (e: BrokerEvent) => void): void;
  online(): boolean;
}

export type Decision = 'Trade' | 'Wait' | 'Stop' | 'Abstain';
export interface Reason { label: string; value: string; needed?: string; ok: boolean }
export interface Signal {
  decision: Decision; side?: Side; stop?: number; score: number; agree: number; methods: number; reasons: Reason[]; summary: string;
}
export interface Gate { name: 'Platform' | 'Portfolio' | 'Strategy' | 'Signal' | 'Execution' | 'Order'; state: 'pass' | 'fail' | 'warn' | 'skip'; detail: string }

export interface Order {
  id: string; brokerId?: string; t: number; instrument: string; side: Side; qty: number; filled: number; avg: number; fee: number;
  type: BrokerOrder['type']; price?: number; purpose: OrderPurpose; strategy: string; state: OrderState; mode: Mode;
  reason?: string; asked: number; decisionPrice: number; gates: Gate[]; reasons: Reason[]; score: number;
  timeline: { t: number; step: string; detail: string }[]; queries: number; sentAt: number; versions: { strategy: string; model: string; config: number };
}
export interface Position {
  instrument: string; strategy: string; mode: Mode; side: Side; qty: number; avg: number; stop: number; stopOrder?: string;
  openedAt: number; riskAtEntry: number; fees: number; peak: number; closing?: string;
}
export interface Trade {
  id: string; instrument: string; strategy: string; mode: Mode; side: Side; qty: number; entry: number; exit: number;
  openedAt: number; closedAt: number; gross: number; fees: number; slippage: number; net: number; why: string;
}
export interface Limits {
  perTradePct: number; perDayPct: number; drawdownPct: number; grossX: number; marketPct: number; maxOpen: number; ordersPerSec: number;
}
export interface TradingConfig {
  version: number; savedAt: number; markets: AssetClass[]; styles: string[]; capital: number; reservePct: number;
  methods: ('Statistical' | 'Technical' | 'AI')[]; minAgree: number; minScore: number; onDisagree: 'abstain' | 'half';
  automation: 'full' | 'ask' | 'signals'; limits: Limits; overnight: boolean; skipEvents: boolean; useAI: boolean;
}
export type EventLevel = 'Critical' | 'Warning' | 'Information' | 'Resolved';
export interface PlatformEvent { id: string; t: number; level: EventLevel; title: string; detail: string; link?: string; read?: boolean; kind: string }
