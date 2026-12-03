export type ReviewSentiment = 'positive' | 'neutral' | 'negative';

export interface ReviewAnalysisResult {
  sentiment: ReviewSentiment;
  sentimentScore: number;
  painPointTags: string[];
}

const POSITIVE_WORDS =
  /\b(?:love|loved|loving|great|awesome|amazing|excellent|fantastic|perfect|best|helpful|smooth|clean|fast|intuitive|reliable|wonderful|useful|recommend|recommended|brilliant|superb|easy|enjoy|enjoying)\b/gi;

const NEGATIVE_WORDS =
  /\b(?:hate|hated|terrible|horrible|awful|worst|trash|garbage|useless|broken|crash|crashes|crashing|crashed|freeze|freezes|freezing|bug|bugs|buggy|slow|lag|laggy|scam|ripoff|spam|annoying|frustrating|disappointed|disappointing|sucks|unusable|glitch|glitches|error|errors|fail|failed|failing|won't\s+work|doesn't\s+work|cant\s+login|can't\s+login|waste)\b/gi;

const PAIN_POINT_RULES: Array<{ tag: string; pattern: RegExp }> = [
  {
    tag: 'crash_bug',
    pattern:
      /\b(?:crash(?:es|ed|ing)?|freez(?:e|es|ing)|bug(?:s|gy)?|glitch(?:es|y)?|black\s+screen|white\s+screen|won't\s+open|doesn't\s+open|force\s+close|not\s+responding|stuck\s+on\s+loading|error\s+code)\b/i,
  },
  {
    tag: 'pricing_paywall',
    pattern:
      /\b(?:paywall|too\s+expensive|overpriced|subscription|charged\s+me|auto-?renew|refund|cancel(?:lation)?|free\s+trial|greedy|money\s+grab|rip\s*off|hidden\s+fee|cost\s+too\s+much)\b/i,
  },
  {
    tag: 'ads_spam',
    pattern:
      /\b(?:too\s+many\s+ads|unskippable\s+ad|pop-?up\s+ad|ad\s+every|spam(?:my)?|constant\s+ads|commercials|full\s+of\s+ads|notifications?\s+spam)\b/i,
  },
  {
    tag: 'login_account',
    pattern:
      /\b(?:can't\s+log\s*in|cannot\s+log\s*in|login\s+(?:issue|bug|error|failed)|sign\s*in|locked\s+out|account\s+(?:banned|suspended|disabled|deleted)|verification\s+code|2fa|password\s+reset)\b/i,
  },
  {
    tag: 'performance_battery',
    pattern:
      /\b(?:slow|lag(?:gy|ging|s)?|battery\s+drain|drains?\s+battery|overheat(?:s|ing)?|heavy|sluggish|takes?\s+forever|high\s+cpu|memory\s+leak|buffer(?:ing)?)\b/i,
  },
  {
    tag: 'customer_support',
    pattern:
      /\b(?:customer\s+(?:service|support)|no\s+response|never\s+replied|unhelpful\s+support|bot\s+reply|support\s+team|ticket|ignored\s+my\s+email)\b/i,
  },
  {
    tag: 'ui_ux',
    pattern:
      /\b(?:confusing\s+(?:ui|interface|layout)|hard\s+to\s+use|clunky|ugly\s+(?:ui|design)|terrible\s+update|ruined\s+the\s+(?:ui|layout|app)|bring\s+back\s+the\s+old|unintuitive|navigation)\b/i,
  },
  {
    tag: 'privacy_security',
    pattern:
      /\b(?:privacy|tracking|data\s+collect(?:ion|ing)|spyware|permissions?|creepy|security|hacked|breach|sell(?:s|ing)?\s+(?:my|our|user)\s+data)\b/i,
  },
  {
    tag: 'sync_data_loss',
    pattern:
      /\b(?:lost\s+(?:all\s+)?(?:my\s+)?data|deleted\s+my|won't\s+sync|sync(?:ing)?\s+(?:issue|bug|failed|broken)|backup|disappeared|missing\s+(?:files|notes|messages|history))\b/i,
  },
  {
    tag: 'feature_request',
    pattern:
      /\b(?:wish\s+(?:it|there|you)|please\s+add|would\s+be\s+(?:nice|great)\s+(?:if|to\s+have)|missing\s+feature|needs?\s+dark\s+mode|feature\s+request|should\s+allow|can\s+you\s+add)\b/i,
  },
];

/**
 * Fast, deterministic, zero-cost sentiment & product pain-point classifier for app reviews.
 * Combines verified star rating prior with lexical polarity and 10 actionable SaaS/App complaint tags.
 */
export function analyzeReviewSentiment(
  text: string,
  rating?: number,
): ReviewAnalysisResult {
  const normalized = (text || '').trim();
  const posMatches = normalized.match(POSITIVE_WORDS)?.length ?? 0;
  const negMatches = normalized.match(NEGATIVE_WORDS)?.length ?? 0;

  // Star prior maps 1..5 -> -0.8..+0.8
  let prior = 0;
  if (typeof rating === 'number' && Number.isFinite(rating)) {
    const clamped = Math.min(5, Math.max(1, rating));
    prior = ((clamped - 3) / 2) * 0.75;
  }

  const totalLex = posMatches + negMatches;
  const lexScore = totalLex > 0 ? ((posMatches - negMatches) / Math.max(2, totalLex)) * 0.45 : 0;

  const rawScore = Math.max(-1, Math.min(1, prior + lexScore));
  const sentimentScore = Math.round(rawScore * 100) / 100;

  let sentiment: ReviewSentiment = 'neutral';
  if (sentimentScore >= 0.2) {
    sentiment = 'positive';
  } else if (sentimentScore <= -0.2) {
    sentiment = 'negative';
  }

  const painPointTags: string[] = [];
  for (const rule of PAIN_POINT_RULES) {
    if (rule.pattern.test(normalized)) {
      painPointTags.push(rule.tag);
    }
  }

  return {
    sentiment,
    sentimentScore,
    painPointTags,
  };
}
