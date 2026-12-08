export type ReviewSentiment = 'positive' | 'neutral' | 'negative';

export interface ReviewAnalysisResult {
  sentiment: ReviewSentiment;
  sentimentScore: number;
  painPointTags: string[];
}

const POSITIVE_WORDS =
  /\b(?:love|loved|loving|great|awesome|amazing|excellent|fantastic|perfect|best|helpful|smooth|smoothly|clean|fast|intuitive|reliable|wonderful|useful|recommend|recommended|brilliant|superb|easy|enjoy|enjoyed|enjoying)\b/gi;

const NEGATIVE_WORDS =
  /\b(?:hate|hated|terrible|horrible|awful|worst|trash|garbage|useless|broken|crash|crashes|crashing|crashed|freeze|freezes|freezing|bug|bugs|buggy|slow|lag|laggy|scam|ripoff|spam|annoying|frustrating|disappointed|disappointing|sucks|unusable|glitch|glitches|error|errors|fail|failed|failing|won't\s+work|doesn't\s+work|not\s+working|stopped\s+working|cant\s+log\s*in|can't\s+log\s*in|cannot\s+log\s*in|waste)\b/gi;

const NEGATION_BEFORE_POSITIVE =
  /(?:^|[\s,;:!?.()-])(?:not|no|never|neither|hardly|barely|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|won't|wouldn't|can't|cannot|couldn't|shouldn't)\s+(?:very\s+|really\s+|too\s+|so\s+|at\s+all\s+|even\s+)?$/i;

const NEGATION_BEFORE_NEGATIVE =
  /(?:^|[\s,;:!?.()-])(?:not|no|zero|without|never|neither|free\s+(?:of|from))\s+(?:any\s+|more\s+|a\s+single\s+)?$/i;

const SELF_NEGATED_PHRASE = /^(?:won't|doesn't|not|cant|can't|cannot)\b/i;

const NEGATED_PAIN_CLAUSE =
  /\b(?:no|zero|without(?:\s+any)?|never(?:\s+any|\s+had|\s+experienced)?|free\s+(?:of|from))\s+(?:more\s+|any\s+|annoying\s+|constant\s+)?(?:crash(?:es|ed|ing)?|freez(?:e|es|ing)|bugs?|buggy|glitch(?:es|y)?|lags?|laggy|slow(?:ness)?|ads?|pop-?up\s+ads?|commercials|spam(?:my)?|paywalls?|subscriptions?|hidden\s+fees?|issues?|errors?|problems?|battery\s+drain|data\s+loss)\b/gi;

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
      /\b(?:(?:can't|cannot|cant|won't|unable\s+to|failed\s+to|trouble|problem)\s+(?:log\s*in|logging\s+in|sign\s*in|signing\s+in)|(?:login|log-in|sign-in|signin)\s+(?:issue|bug|error|failed|failure|problem|loop)s?|locked\s+out|account\s+(?:banned|suspended|disabled|deleted|locked)|verification\s+code|2fa|password\s+reset)\b/i,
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
      /\b(?:confusing\s+(?:ui|interface|layout|design)|hard\s+to\s+use|clunky|ugly\s+(?:ui|design|interface|layout)|terrible\s+update|ruined\s+the\s+(?:ui|layout|app|design|interface)|bring\s+back\s+the\s+old|unintuitive|(?:bad|poor|confusing|clunky|broken|awful|terrible|horrible|hard)\s+navigation|navigation\s+(?:is\s+)?(?:confusing|clunky|broken|awful|terrible|horrible|bad|poor))\b/i,
  },
  {
    tag: 'privacy_security',
    pattern:
      /\b(?:(?:no|bad|poor|zero|lack\s+of|invades?|violates?|sketchy|questionable|concerning)\s+(?:privacy|security)|(?:privacy|security)\s+(?:issue|concern|risk|flaw|hole|nightmare|violation|problem|warning)s?|tracking|data\s+collect(?:ion|ing)|spyware|(?:too\s+many|excessive|unnecessary|invasive|creepy)\s+permissions?|creepy|hacked|breach|sell(?:s|ing)?\s+(?:my|our|user)\s+data)\b/i,
  },
  {
    tag: 'sync_data_loss',
    pattern:
      /\b(?:lost\s+(?:all\s+)?(?:my\s+)?data|deleted\s+my|(?:won't|doesn't|can't|cannot|failed\s+to)\s+sync|sync(?:ing)?\s+(?:issue|bug|error|failed|broken|problem)s?|(?:backup\s+(?:failed|broken|issue|error|lost|missing|corrupt(?:ed)?)|(?:no|failed|broken)\s+backup)|disappeared|missing\s+(?:files|notes|messages|history))\b/i,
  },
  {
    tag: 'feature_request',
    pattern:
      /\b(?:wish\s+(?:it|there|you)|please\s+add|would\s+be\s+(?:nice|great)\s+(?:if|to\s+have)|missing\s+feature|needs?\s+dark\s+mode|feature\s+request|should\s+allow|can\s+you\s+add)\b/i,
  },
];

/**
 * Fast, deterministic, zero-cost sentiment & product pain-point classifier for app reviews.
 * Combines verified star rating prior with negation-aware lexical polarity and 10 actionable SaaS/App complaint tags.
 */
export function analyzeReviewSentiment(
  text: string,
  rating?: number,
): ReviewAnalysisResult {
  const normalized = (text || '').replace(/[\u2018\u2019\u201B`]/g, "'").trim();

  let posMatches = 0;
  let negMatches = 0;

  if (normalized.length > 0) {
    POSITIVE_WORDS.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = POSITIVE_WORDS.exec(normalized)) !== null) {
      const prefix = normalized.slice(Math.max(0, match.index - 36), match.index);
      if (NEGATION_BEFORE_POSITIVE.test(prefix)) {
        negMatches += 1;
      } else {
        posMatches += 1;
      }
    }

    NEGATIVE_WORDS.lastIndex = 0;
    while ((match = NEGATIVE_WORDS.exec(normalized)) !== null) {
      if (SELF_NEGATED_PHRASE.test(match[0])) {
        negMatches += 1;
        continue;
      }
      const prefix = normalized.slice(Math.max(0, match.index - 36), match.index);
      if (!NEGATION_BEFORE_NEGATIVE.test(prefix)) {
        negMatches += 1;
      }
    }
  }

  // Star prior maps 1..5 -> -0.75..+0.75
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
  if (normalized.length > 0) {
    const complaintText = normalized.replace(NEGATED_PAIN_CLAUSE, ' ');
    for (const rule of PAIN_POINT_RULES) {
      if (rule.pattern.test(complaintText)) {
        painPointTags.push(rule.tag);
      }
    }
  }

  return {
    sentiment,
    sentimentScore,
    painPointTags,
  };
}
