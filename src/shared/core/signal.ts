import type { Candle, Reason, Signal, TradingConfig } from './types';
import type { Params, Strategy } from './strategies';
import { features, score, type Model } from './scorer';
/** Combines a strategy's own rules with the user's chosen methods. When too few agree, the answer is Abstain. */
export function decide(s: Strategy, c: Candle[], p: Params, cfg: Pick<TradingConfig, 'methods' | 'minAgree' | 'minScore' | 'useAI'>, model: Model | null, related?: Candle[]): Signal & { stopDist?: number; x?: number[]; half?: boolean } {
  const r = s.evaluate(c, p, related);
  if (!r.setup) return { decision: 'Wait', score: 0, agree: 0, methods: 0, reasons: r.reasons, summary: r.reasons.find(x => !x.ok)?.label + ': ' + r.reasons.find(x => !x.ok)?.value };
  const x = features(c, r.setup.side), ai = cfg.useAI && model && cfg.methods.includes('AI') ? score(model, x).p : null, votes: boolean[] = [], reasons: Reason[] = [...r.setup.reasons];
  if (cfg.methods.includes('Technical')) votes.push(r.setup.technical);
  if (cfg.methods.includes('Statistical')) votes.push(r.setup.statistical);
  if (ai != null) { votes.push(ai >= cfg.minScore); reasons.push({ label: 'AI score', value: ai.toFixed(2), needed: cfg.minScore.toFixed(2), ok: ai >= cfg.minScore }); }
  const agree = votes.filter(Boolean).length, need = Math.min(cfg.minAgree, votes.length); reasons.push({ label: 'Methods agreeing', value: `${agree} of ${votes.length}`, needed: `${need} of ${votes.length}`, ok: agree >= need });
  const out = { side: r.setup.side, stopDist: r.setup.stopDist, score: ai ?? agree / Math.max(1, votes.length), agree, methods: votes.length, reasons, x };
  return agree >= need ? { ...out, decision: 'Trade', summary: r.setup.summary } : { ...out, decision: 'Abstain', summary: `Methods disagree, ${agree} of ${votes.length} agree` };
}
