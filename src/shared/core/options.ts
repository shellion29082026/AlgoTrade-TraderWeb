const cdf = (x: number) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp((-x * x) / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
/** Black-Scholes price and Greeks. Years, yearly volatility, no dividends. */
export function blackScholes(spot: number, strike: number, years: number, vol: number, call: boolean, rate = 0.065) {
  const q = vol * Math.sqrt(years), d1 = (Math.log(spot / strike) + (rate + (vol * vol) / 2) * years) / q, d2 = d1 - q, df = Math.exp(-rate * years), pdf = Math.exp((-d1 * d1) / 2) / Math.sqrt(2 * Math.PI);
  const price = call ? spot * cdf(d1) - strike * df * cdf(d2) : strike * df * cdf(-d2) - spot * cdf(-d1);
  return { price, delta: call ? cdf(d1) : cdf(d1) - 1, gamma: pdf / (spot * q), vega: (spot * pdf * Math.sqrt(years)) / 100, theta: (-(spot * pdf * vol) / (2 * Math.sqrt(years)) - (call ? 1 : -1) * rate * strike * df * cdf(call ? d2 : -d2)) / 365 };
}
export const smile = (spot: number, strike: number, base: number) => base * (1 + 1.1 * Math.max(0, 1 - strike / spot) + 0.35 * Math.max(0, strike / spot - 1));
