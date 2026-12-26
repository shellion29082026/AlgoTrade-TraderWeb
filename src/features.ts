type Both = { paper: boolean; live: boolean };
/** What the backend says this trader may use. The same shape as features() in the backend, server/rules.ts. */
export interface Features {
  web: boolean; mobile: boolean; backtest: boolean; settings: boolean; ai: boolean; options: boolean; mobileLive: boolean;
  automation: { full: boolean; ask: boolean; signals: boolean }; askMobile: Both; half: Both;
  markets: Record<'Equities' | 'Futures' | 'Options' | 'Forex' | 'Crypto' | 'Commodities' | 'Bonds', string>;
}
