import type { AssetClass, Instrument } from './types';
type Row = [string, string, AssetClass, string, string, number, number, number, number, Instrument['currency'], number, number, number, number, string];
// id, name, asset, region, account, price, decimals, lot, tick, currency, vol per 5 min, spread bps, fee bps, margin, group
const rows: Row[] = [
  ['NIFTYF', 'NIFTY 50 Jan FUT', 'Futures', 'India', 'India', 25940, 1, 65, 0.5, 'INR', 0.0007, 0.6, 0.8, 0.13, 'in'],
  ['BANKF', 'BANKNIFTY Jan FUT', 'Futures', 'India', 'India', 59410, 1, 30, 1, 'INR', 0.0009, 0.7, 0.8, 0.14, 'in'],
  ['ESF', 'US 500 Mar FUT', 'Futures', 'US', 'Global', 6840, 2, 5, 0.25, 'USD', 0.0006, 0.5, 0.4, 0.08, 'us'],
  ['RELIANCE', 'RELIANCE', 'Equities', 'India', 'India', 1558, 2, 1, 0.05, 'INR', 0.0011, 1.2, 1.5, 0.25, 'in'],
  ['TCS', 'TCS', 'Equities', 'India', 'India', 3240, 2, 1, 0.05, 'INR', 0.0010, 1.2, 1.5, 0.25, 'in'],
  ['INFY', 'INFY', 'Equities', 'India', 'India', 1602, 2, 1, 0.05, 'INR', 0.0011, 1.2, 1.5, 0.25, 'in'],
  ['AAPL', 'AAPL', 'Equities', 'US', 'Global', 274, 2, 1, 0.01, 'USD', 0.0010, 0.8, 1, 0.5, 'us'],
  ['NIFTYCE', 'NIFTY 26000 call', 'Options', 'India', 'India', 430, 1, 65, 0.05, 'INR', 0.012, 12, 6, 1, 'in'],
  ['EURUSD', 'EUR/USD', 'Forex', 'Global', 'Global', 1.168, 5, 1000, 0.00001, 'USD', 0.00035, 0.7, 0.3, 0.033, 'usd'],
  ['GBPUSD', 'GBP/USD', 'Forex', 'Global', 'Global', 1.339, 5, 1000, 0.00001, 'USD', 0.0004, 0.8, 0.3, 0.033, 'usd'],
  ['USDJPY', 'USD/JPY', 'Forex', 'Global', 'Global', 156.2, 3, 1000, 0.001, 'JPY', 0.0004, 0.8, 0.3, 0.033, 'jpy'],
  ['BTC', 'BTC/USDT perpetual', 'Crypto', 'Global', 'Digital', 88400, 1, 0.001, 0.1, 'USD', 0.0018, 1, 4, 0.2, 'coin'],
  ['ETH', 'ETH/USDT perpetual', 'Crypto', 'Global', 'Digital', 2960, 2, 0.01, 0.01, 'USD', 0.0023, 1.2, 4, 0.2, 'coin'],
  ['GOLD', 'Gold Feb FUT', 'Commodities', 'India', 'Global', 138200, 0, 1, 1, 'INR', 0.0007, 1, 1.2, 0.1, 'metal'],
  ['CRUDE', 'Crude oil Jan FUT', 'Commodities', 'India', 'Global', 5284, 0, 10, 1, 'INR', 0.0014, 2, 1.2, 0.2, 'oil'],
  ['US10Y', 'US 10-year note FUT', 'Bonds', 'US', 'Bonds', 112.4, 3, 10, 0.015, 'USD', 0.0003, 1, 0.3, 0.03, 'rate'],
];
export const INSTRUMENTS: Instrument[] = rows.map(([id, name, asset, region, account, price, decimals, lot, tick, currency, vol, spreadBps, feeBps, margin, group]) =>
  ({ id, name, asset, region, account, price, decimals, lot, tick, currency, vol, spreadBps, feeBps, margin, group }));
export const INS: Record<string, Instrument> = Object.fromEntries(INSTRUMENTS.map(i => [i.id, i]));
export const ASSETS: AssetClass[] = ['Equities', 'Futures', 'Options', 'Forex', 'Crypto', 'Commodities', 'Bonds'];
export const ACCOUNTS: Record<string, { name: string; sub: string; markets: string }> = {
  India: { name: 'India account', sub: 'Mock broker', markets: 'Equities, futures, options' },
  Global: { name: 'Global account', sub: 'Mock broker', markets: 'Forex, US markets, commodities' },
  Digital: { name: 'Digital assets account', sub: 'Mock venue', markets: 'Crypto' },
  Bonds: { name: 'Bond account', sub: 'Mock dealer', markets: 'Bonds' },
};
/** Fixed sample rates to INR. Replace with the live feed's own FX rates. */
export const FX: Record<Instrument['currency'], number> = { INR: 1, USD: 90, JPY: 0.577, EUR: 105 };
export const RELATED: Record<string, string> = { TCS: 'INFY', INFY: 'TCS', RELIANCE: 'NIFTYF', AAPL: 'ESF', ETH: 'BTC', GBPUSD: 'EURUSD', EURUSD: 'GBPUSD', BANKF: 'NIFTYF' };
export const inr = (id: string, qty: number, price: number) => qty * price * FX[INS[id].currency];
export const floorLot = (id: string, q: number) => { const l = INS[id].lot; return Math.max(0, Number((Math.floor(q / l + 1e-9) * l).toFixed(6))); };
export const roundTick = (id: string, p: number) => { const i = INS[id]; return Number((Math.round(p / i.tick) * i.tick).toFixed(i.decimals)); };
