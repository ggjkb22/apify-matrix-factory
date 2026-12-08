export { BillingGuard, isUnusableHtmlPage, runBaselineSanityCheck } from './billing-guard.js';
export {
  isStandbyExecution,
  runDualModeActor,
  startStandbyServer,
} from './dual-mode-runner.js';
export { HttpEngine } from './http-engine.js';
export { pinPublicTarget, type CachedDnsAnswer } from './public-target.js';
export {
  analyzeReviewSentiment,
  type ReviewAnalysisResult,
  type ReviewSentiment,
} from './review-nlp.js';
export type * from './types.js';
export { defineMcpTool } from './types.js';

/** Apply sample targets only when the caller supplied no target field. */
export function withTargetDefaults(input: unknown, targetKeys: string[], defaults: Record<string, unknown>): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  return targetKeys.every((key) => record[key] === undefined) ? { ...record, ...defaults } : input;
}
