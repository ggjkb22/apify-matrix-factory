export interface StoreEventTieredPrice {
  tieredEventPriceUsd?: number;
}

export interface StoreChargeEvent {
  eventTitle?: string;
  eventDescription?: string;
  isOneTimeEvent?: boolean;
  isPrimaryEvent?: boolean;
  eventPriceUsd?: number;
  eventTieredPricingUsd?: Record<string, StoreEventTieredPrice>;
}

export interface StorePricingInfo {
  pricingModel?: string;
  pricePerUnitUsd?: number;
  unitName?: string;
  pricingPerEvent?: {
    actorChargeEvents?: Record<string, StoreChargeEvent>;
  };
}

export interface StoreActorStats {
  totalUsers?: number;
  totalRuns?: number;
  totalUsers7Days?: number;
  totalUsers30Days?: number;
  totalUsers90Days?: number;
  actorReviewRating?: number;
  actorReviewCount?: number;
}

export interface StoreActorItem {
  id: string;
  name: string;
  username: string;
  title: string;
  description?: string;
  categories?: string[];
  isVerified?: boolean;
  currentPricingInfo?: StorePricingInfo;
  stats?: StoreActorStats;
  url?: string;
}

export interface StoreListResponse {
  data: {
    total: number;
    count: number;
    offset: number;
    limit: number;
    items: StoreActorItem[];
  };
}

export function parseRadarFilters(scan: string, minUsers: string, freshness: string) {
  const scanTotal = Number(scan);
  const minUsers30Days = Number(minUsers);
  const minFreshness = Number(freshness);
  if (!scan.trim() || !Number.isSafeInteger(scanTotal) || scanTotal < 1 || scanTotal > 10_000 ||
      !minUsers.trim() || !Number.isSafeInteger(minUsers30Days) || minUsers30Days < 0 ||
      !freshness.trim() || !Number.isFinite(minFreshness) || minFreshness < 0 || minFreshness > 1) {
    throw new Error('scan 必须为 1 至 10000 的正整数，min-users 为非负整数，min-freshness 取值为 0 至 1');
  }
  return { scanTotal, minUsers30Days, minFreshness };
}

/**
 * Official Apify & first-party ecosystem accounts excluded from indie breakout discovery.
 */
export const OFFICIAL_MONOPOLY_USERNAMES = new Set([
  'apify',
  'compass',
  'clockworks',
  'lukaskrivka',
  'drobnikj',
  'voyager',
  'pocesar',
  'petrpatek',
  'jakubbalada',
  'vdrmota',
  'mtrunkat',
  'zuzka',
  'jancurn',
]);

export interface BreakoutCandidate {
  fullName: string;
  title: string;
  zhSummary: string;
  difficultyTag: '免登录易做' | '社媒强风控' | '常规采集';
  opportunityTag: '低评分' | '暂无评价' | '月活达标';
  users30d: number;
  users7d: number;
  totalUsers: number;
  freshness: number;
  weeklyVelocityRatio: number;
  totalRuns: number;
  rating: number | null;
  reviewCount: number;
  pricingSummary: string;
  zhPricingSummary: string;
  url: string;
}

const PLATFORM_DICT: Array<[RegExp, string, 'easy' | 'hard' | 'normal']> = [
  [/youtube/i, 'YouTube 视频', 'easy'],
  [/reddit/i, 'Reddit 海外社区', 'hard'],
  [/google\s*ads?\s*transparen/i, 'Google 广告透明度库', 'easy'],
  [/google\s*autocomplete|google\s*suggest/i, 'Google 下拉联想词', 'easy'],
  [/google\s*news/i, 'Google 新闻资讯', 'easy'],
  [/google\s*trends/i, 'Google 趋势热度', 'hard'],
  [/google\s*maps?/i, 'Google 地图商家', 'normal'],
  [/google\s*flights?/i, 'Google 机票比价', 'normal'],
  [/google\s*images?/i, 'Google 图片搜索', 'easy'],
  [/google\s*play|apple\s*app\s*store|\bapp\s*store\b/i, '应用商店与差评', 'easy'],
  [/google\s*search|serp/i, 'Google 搜索结果', 'normal'],
  [/facebook\s*ads?|meta\s*ads?/i, 'Facebook/Meta 广告库', 'hard'],
  [/tiktok\s*shop/i, 'TikTok 电商小店', 'hard'],
  [/tiktok\s*creative/i, 'TikTok 创意广告中心', 'hard'],
  [/tiktok/i, 'TikTok 短视频', 'hard'],
  [/instagram/i, 'Instagram 社媒', 'hard'],
  [/facebook/i, 'Facebook 社媒', 'hard'],
  [/linkedin\s*ads?\s*library/i, 'LinkedIn 官方广告库', 'easy'],
  [/linkedin/i, 'LinkedIn 领英职场', 'hard'],
  [/threads/i, 'Threads 社媒', 'hard'],
  [/twitter|tweet|\bx\.com\b/i, 'X (推特)', 'hard'],
  [/trustpilot/i, 'Trustpilot 企业口碑点评', 'hard'],
  [/greenhouse|lever|ashby/i, '科技大厂 ATS 招聘板', 'easy'],
  [/email\s*verif|email\s*valid|\bdmarc\b|\bspf\b/i, '批量邮箱真伪验证', 'easy'],
  [/markdown|\brag\b|sitemap/i, '网页与 Sitemap 提取', 'easy'],
  [/shopify/i, 'Shopify 独立站', 'easy'],
  [/aliexpress/i, '速卖通跨境商品', 'normal'],
  [/amazon/i, '亚马逊电商', 'normal'],
  [/shopee/i, 'Shopee 虾皮电商', 'hard'],
  [/lazada/i, 'Lazada 东南亚电商', 'hard'],
  [/zillow/i, 'Zillow 美国房产', 'hard'],
  [/booking/i, 'Booking 酒店预订', 'normal'],
  [/airbnb/i, 'Airbnb 民宿', 'normal'],
  [/skyscanner|kayak/i, '海外机票比价', 'normal'],
  [/semrush|ahrefs|keyword/i, 'SEO 关键词与搜索量', 'normal'],
  [/indeed|glassdoor|seek/i, '海外招聘岗位', 'normal'],
  [/yelp/i, 'Yelp 本地商家点评', 'normal'],
  [/etsy|ebay/i, '海外电商平台', 'normal'],
  [/g2|capterra/i, '海外 SaaS 软件点评', 'normal'],
  [/product\s*hunt/i, 'Product Hunt 创投产品', 'easy'],
  [/apollo|leads?/i, 'B2B 客户线索', 'normal'],
];

const CAPABILITY_DICT: Array<[RegExp, string]> = [
  [/transcript|subtitle|caption|script/i, '口播字幕提取'],
  [/markdown|\brag\b|sitemap/i, '纯净 Markdown 与 RAG 提取'],
  [/verif|valid|deliverab|\bmx\b/i, '真伪校验与送达率检测'],
  [/ads?\s*library|transparen|creative/i, '竞品广告素材采集'],
  [/search|monitor/i, '关键词搜索监控'],
  [/comment/i, '评论抓取'],
  [/review/i, '评价与口碑采集'],
  [/reel|short|video/i, '短视频数据提取'],
  [/story|stories/i, '快拍动态采集'],
  [/profile|user/i, '账号主页资料提取'],
  [/post/i, '帖子内容抓取'],
  [/product|price|store/i, '商品价格与销量采集'],
  [/place|business|contact|email|lead/i, '商家电话/邮箱线索挖掘'],
  [/keyword|volume|metric/i, '关键词热度与指标查询'],
  [/job/i, '招聘岗位信息抓取'],
  [/flight/i, '机票航班价格监控'],
  [/hotel|property/i, '酒店房源价格抓取'],
  [/image|photo/i, '图片素材批量采集'],
];

export function summarizeActorInChinese(fullName: string, title: string): {
  zhSummary: string;
  difficultyTag: '免登录易做' | '社媒强风控' | '常规采集';
} {
  const text = `${fullName} ${title}`;
  let platform = '海外站点';
  let diff: 'easy' | 'hard' | 'normal' = 'normal';

  for (const [re, label, d] of PLATFORM_DICT) {
    if (re.test(text)) {
      platform = label;
      diff = d;
      break;
    }
  }

  const caps: string[] = [];
  for (const [re, label] of CAPABILITY_DICT) {
    if (re.test(text) && !caps.includes(label)) {
      caps.push(label);
      if (caps.length >= 2) break;
    }
  }

  const action = caps.length > 0 ? caps.join(' / ') : '公开数据采集接口';
  const difficultyTag =
    diff === 'easy' ? '免登录易做' : diff === 'hard' ? '社媒强风控' : '常规采集';

  return {
    zhSummary: `${platform} · ${action}`,
    difficultyTag,
  };
}

export function formatPricingSummaryZh(pricing?: StorePricingInfo): string {
  if (!pricing?.pricingModel) return '免费';
  const model = pricing.pricingModel;

  if (model === 'PAY_PER_EVENT') {
    const events = pricing.pricingPerEvent?.actorChargeEvents ?? {};
    const entries = rankedResultEvents(events);
    if (entries.length === 0) return '按结果计费 (自定义)';

    const [, ev] = entries[0]!;
    if (typeof ev.eventPriceUsd === 'number') {
      return `按条收费：每千条 $${(ev.eventPriceUsd * 1000).toFixed(2)}`;
    }
    const tiers = ev.eventTieredPricingUsd ?? {};
    const freeTier = tiers.FREE?.tieredEventPriceUsd;
    const lowestTier =
      tiers.DIAMOND?.tieredEventPriceUsd ??
      tiers.PLATINUM?.tieredEventPriceUsd ??
      tiers.GOLD?.tieredEventPriceUsd ??
      tiers.SILVER?.tieredEventPriceUsd ??
      tiers.BRONZE?.tieredEventPriceUsd;
    if (typeof freeTier === 'number' && typeof lowestTier === 'number' && freeTier !== lowestTier) {
      return `阶梯按条：每千条 $${(freeTier * 1000).toFixed(2)} ~ $${(lowestTier * 1000).toFixed(2)}`;
    }
    if (typeof freeTier === 'number') {
      return `按条收费：每千条 $${(freeTier * 1000).toFixed(2)}`;
    }
    const firstTier = Object.values(tiers)[0]?.tieredEventPriceUsd;
    if (typeof firstTier === 'number') {
      return `按条收费：每千条 $${(firstTier * 1000).toFixed(2)}`;
    }
    return '按条阶梯收费';
  }

  if (model === 'PRICE_PER_DATASET_ITEM' && typeof pricing.pricePerUnitUsd === 'number') {
    return `按数据集行：每千条 $${(pricing.pricePerUnitUsd * 1000).toFixed(2)}`;
  }

  if (model === 'FLAT_PRICE_PER_MONTH' && typeof pricing.pricePerUnitUsd === 'number') {
    return `包月订阅：$${pricing.pricePerUnitUsd}/月`;
  }

  return model;
}

export function formatPricingSummary(pricing?: StorePricingInfo): string {
  if (!pricing?.pricingModel) return 'FREE';
  const model = pricing.pricingModel;

  if (model === 'PAY_PER_EVENT') {
    const events = pricing.pricingPerEvent?.actorChargeEvents ?? {};
    const sorted = rankedResultEvents(events);
    if (!sorted.length) return 'PPE (custom)';

    const parts = sorted.slice(0, 2).map(([eventKey, ev]) => {
      if (typeof ev.eventPriceUsd === 'number') {
        return `${eventKey}: $${ev.eventPriceUsd} ($${(ev.eventPriceUsd * 1000).toFixed(2)}/1k)`;
      }
      const tiers = ev.eventTieredPricingUsd ?? {};
      const freeTier = tiers.FREE?.tieredEventPriceUsd;
      const lowestTier =
        tiers.DIAMOND?.tieredEventPriceUsd ??
        tiers.PLATINUM?.tieredEventPriceUsd ??
        tiers.GOLD?.tieredEventPriceUsd ??
        tiers.SILVER?.tieredEventPriceUsd ??
        tiers.BRONZE?.tieredEventPriceUsd;
      if (typeof freeTier === 'number' && typeof lowestTier === 'number' && freeTier !== lowestTier) {
        return `${eventKey}: $${freeTier}~$${lowestTier} ($${(freeTier * 1000).toFixed(2)}->$${(lowestTier * 1000).toFixed(2)}/1k)`;
      }
      if (typeof freeTier === 'number') {
        return `${eventKey}: $${freeTier} ($${(freeTier * 1000).toFixed(2)}/1k)`;
      }
      const firstTier = Object.values(tiers)[0]?.tieredEventPriceUsd;
      if (typeof firstTier === 'number') {
        return `${eventKey}: $${firstTier}`;
      }
      return `${eventKey}: tiered`;
    });

    const extra = sorted.length > 2 ? ` +${sorted.length - 2} ev` : '';
    return `PPE [${parts.join('; ')}${extra}]`;
  }

  if (model === 'PRICE_PER_DATASET_ITEM' && typeof pricing.pricePerUnitUsd === 'number') {
    return `PPDI [$${(pricing.pricePerUnitUsd * 1000).toFixed(2)}/1k]`;
  }

  if (model === 'FLAT_PRICE_PER_MONTH' && typeof pricing.pricePerUnitUsd === 'number') {
    return `RENTAL [$${pricing.pricePerUnitUsd}/mo]`;
  }

  return model;
}

function rankedResultEvents(events: Record<string, StoreChargeEvent>) {
  const nonStart = Object.entries(events).filter(([name]) => name !== 'apify-actor-start');
  const recurring = nonStart.filter(([, event]) => !event.isOneTimeEvent);
  const pool = recurring.length > 0 ? recurring : nonStart;
  return pool.sort(([, a], [, b]) => Number(Boolean(b.isPrimaryEvent)) - Number(Boolean(a.isPrimaryEvent)));
}

function uniqueActors(items: StoreActorItem[]): StoreActorItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function normalizeStoreRating(stats?: StoreActorStats): number | null {
  const reviewCount = stats?.actorReviewCount ?? 0;
  const raw = stats?.actorReviewRating;
  if (reviewCount <= 0 || typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return null;
  }
  return Math.round(raw * 100) / 100;
}

export function filterBreakoutActors(
  items: StoreActorItem[],
  options: { minUsers30Days?: number; minFreshness?: number } = {},
): BreakoutCandidate[] {
  const minUsers30Days = options.minUsers30Days ?? 300;
  const minFreshness = options.minFreshness ?? 0.35;

  const seenIds = new Set<string>();
  const results: BreakoutCandidate[] = [];

  for (const item of items) {
    if (!item.id || seenIds.has(item.id)) continue;
    seenIds.add(item.id);

    const owner = (item.username ?? '').toLowerCase();
    if (OFFICIAL_MONOPOLY_USERNAMES.has(owner)) continue;

    if (item.currentPricingInfo?.pricingModel !== 'PAY_PER_EVENT') continue;

    const users30d = item.stats?.totalUsers30Days ?? 0;
    const totalUsers = item.stats?.totalUsers ?? 0;
    const users7d = item.stats?.totalUsers7Days ?? 0;

    if (users30d < minUsers30Days || totalUsers <= 0) continue;

    const freshness = Math.min(1, users30d / totalUsers);
    if (freshness < minFreshness) continue;

    // Unique active users over overlapping windows; this ratio measures concentration, not growth.
    const weeklyVelocityRatio = users30d > 0 ? (users7d * (30 / 7)) / users30d : 0;
    const fullName = `${item.username}/${item.name}`;
    const ratingVal = normalizeStoreRating(item.stats);
    const reviewCount = item.stats?.actorReviewCount ?? 0;
    const { zhSummary, difficultyTag } = summarizeActorInChinese(fullName, item.title);

    let opportunityTag: BreakoutCandidate['opportunityTag'] = '月活达标';
    if (ratingVal !== null && ratingVal > 0 && ratingVal <= 3.8) {
      opportunityTag = '低评分';
    } else if (reviewCount === 0) {
      opportunityTag = '暂无评价';
    }

    results.push({
      fullName,
      title: item.title,
      zhSummary,
      difficultyTag,
      opportunityTag,
      users30d,
      users7d,
      totalUsers,
      freshness: Math.round(freshness * 10000) / 10000,
      weeklyVelocityRatio: Math.round(weeklyVelocityRatio * 100) / 100,
      totalRuns: item.stats?.totalRuns ?? 0,
      rating: ratingVal,
      reviewCount,
      pricingSummary: formatPricingSummary(item.currentPricingInfo),
      zhPricingSummary: formatPricingSummaryZh(item.currentPricingInfo),
      url: `https://apify.com/${encodeURIComponent(item.username)}/${encodeURIComponent(item.name)}`,
    });
  }

  return results.sort((a, b) => {
    if (b.users30d !== a.users30d) return b.users30d - a.users30d;
    return b.freshness - a.freshness;
  });
}

export interface NicheAnalysisResult {
  keyword: string;
  totalMatchingActors: number;
  top10Users30dSum: number;
  top5Users30dSum: number;
  isFakeBlueOcean: boolean;
  verdict: string;
  ppeAdoptionCount: number;
  topActors: Array<{
    rank: number;
    fullName: string;
    title: string;
    zhSummary: string;
    users30d: number;
    users7d: number;
    freshnessPct: number;
    rating: number | null;
    pricingModel: string;
    pricingSummary: string;
    zhPricingSummary: string;
  }>;
}

export function analyzeNicheDemand(
  keyword: string,
  items: StoreActorItem[],
  totalMatchingActors: number,
): NicheAnalysisResult {
  const TLD_STOPWORDS = new Set(['com', 'org', 'net', 'io', 'co', 'dev', 'www', 'http', 'https']);
  const GENERIC_NOISE_STOPWORDS = new Set([
    'scraper',
    'scrapers',
    'extractor',
    'crawler',
    'actor',
    'actors',
    'apify',
    'api',
    'tool',
  ]);
  const SINGLE_CHAR_ALLOW = new Set(['x']);
  const rawTokens = [...new Set(keyword
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => (t.length >= 2 && !TLD_STOPWORDS.has(t)) || SINGLE_CHAR_ALLOW.has(t)))];
  const meaningfulTokens = rawTokens.filter((t) => !GENERIC_NOISE_STOPWORDS.has(t));
  const tokens = meaningfulTokens.length > 0 ? meaningfulTokens : rawTokens;

  // Filter out unrelated Apify Store fuzzy OR-fallback noise when searching multi-token phrases
  const relevantItems =
    tokens.length
      ? uniqueActors(items).filter((item) => {
          const hay = `${item.name} ${item.title} ${item.description ?? ''}`.toLowerCase();
          const words = hay.split(/[^a-z0-9]+/);
          const matched = tokens.filter((t) => t.length <= 2 ? words.includes(t) : hay.includes(t)).length;
          return matched >= Math.min(2, tokens.length);
        })
      : uniqueActors(items);

  const top10 = relevantItems.slice(0, 10);
  const top5 = top10.slice(0, 5);

  const top10Users30dSum = top10.reduce((sum, x) => sum + (x.stats?.totalUsers30Days ?? 0), 0);
  const top5Users30dSum = top5.reduce((sum, x) => sum + (x.stats?.totalUsers30Days ?? 0), 0);
  const isFakeBlueOcean = top5Users30dSum < 150;

  const ppeAdoptionCount = top10.filter(
    (x) => x.currentPricingInfo?.pricingModel === 'PAY_PER_EVENT',
  ).length;

  let verdict: string;
  if (isFakeBlueOcean) {
    verdict = `[伪蓝海警告] “${keyword}”取前 ${top5.length} 个相关结果，月活合计 ${top5Users30dSum}，低于筛选阈值 150。搜索量与付费情况仍需单独核实。`;
  } else if (top5Users30dSum >= 1500) {
    verdict = `[高活跃样本] “${keyword}”前 ${top5.length} 个相关项目月活合计 ${top5Users30dSum}，样本中 ${ppeAdoptionCount}/${top10.length} 个采用 PPE。跨项目用户可能重叠。`;
  } else {
    verdict = `[月活达标] “${keyword}”前 ${top5.length} 个相关项目月活合计 ${top5Users30dSum}，达到筛选阈值 150。付费转化仍需核实。`;
  }

  return {
    keyword,
    totalMatchingActors,
    top10Users30dSum,
    top5Users30dSum,
    isFakeBlueOcean,
    verdict,
    ppeAdoptionCount,
    topActors: top10.map((item, index) => {
      const users30d = item.stats?.totalUsers30Days ?? 0;
      const totalUsers = item.stats?.totalUsers ?? 0;
      const fullName = `${item.username}/${item.name}`;
      return {
        rank: index + 1,
        fullName,
        title: item.title,
        zhSummary: summarizeActorInChinese(fullName, item.title).zhSummary,
        users30d,
        users7d: item.stats?.totalUsers7Days ?? 0,
        freshnessPct: totalUsers > 0 ? Math.min(100, Math.round((users30d / totalUsers) * 1000) / 10) : 0,
        rating: normalizeStoreRating(item.stats),
        pricingModel: item.currentPricingInfo?.pricingModel ?? 'FREE',
        pricingSummary: formatPricingSummary(item.currentPricingInfo),
        zhPricingSummary: formatPricingSummaryZh(item.currentPricingInfo),
      };
    }),
  };
}

export interface CreatorPortfolioAnalysis {
  username: string;
  totalActors: number;
  totalUsers30d: number;
  totalUsers7d: number;
  totalRuns: number;
  hitCount100Plus: number;
  hitRate100PlusPct: number;
  hitCount20Plus: number;
  hitRate20PlusPct: number;
  pricingBreakdown: Record<string, number>;
  cashCows: Array<{
    rank: number;
    fullName: string;
    title: string;
    zhSummary: string;
    users30d: number;
    users7d: number;
    totalRuns: number;
    freshnessPct: number;
    rating: number | null;
    pricingSummary: string;
    zhPricingSummary: string;
  }>;
}

export function analyzeCreatorPortfolio(
  username: string,
  items: StoreActorItem[],
): CreatorPortfolioAnalysis {
  const normalizedUsername = username.trim().replace(/^@+/, '').trim();
  items = uniqueActors(items.filter((item) => item.username.toLowerCase() === normalizedUsername.toLowerCase()));
  const totalActors = items.length;
  let totalUsers30d = 0;
  let totalUsers7d = 0;
  let totalRuns = 0;
  let hitCount100Plus = 0;
  let hitCount20Plus = 0;
  const pricingBreakdown: Record<string, number> = {};

  for (const item of items) {
    const u30 = item.stats?.totalUsers30Days ?? 0;
    const u7 = item.stats?.totalUsers7Days ?? 0;
    const runs = item.stats?.totalRuns ?? 0;
    totalUsers30d += u30;
    totalUsers7d += u7;
    totalRuns += runs;

    if (u30 >= 100) hitCount100Plus += 1;
    if (u30 >= 20) hitCount20Plus += 1;

    const model = item.currentPricingInfo?.pricingModel ?? 'FREE';
    pricingBreakdown[model] = (pricingBreakdown[model] ?? 0) + 1;
  }

  const sorted = [...items].sort(
    (a, b) => (b.stats?.totalUsers30Days ?? 0) - (a.stats?.totalUsers30Days ?? 0),
  );

  return {
    username: normalizedUsername,
    totalActors,
    totalUsers30d,
    totalUsers7d,
    totalRuns,
    hitCount100Plus,
    hitRate100PlusPct: totalActors > 0 ? Math.round((hitCount100Plus / totalActors) * 10000) / 100 : 0,
    hitCount20Plus,
    hitRate20PlusPct: totalActors > 0 ? Math.round((hitCount20Plus / totalActors) * 10000) / 100 : 0,
    pricingBreakdown,
    cashCows: sorted.slice(0, 15).map((item, idx) => {
      const u30 = item.stats?.totalUsers30Days ?? 0;
      const uTotal = item.stats?.totalUsers ?? 0;
      const fullName = `${item.username}/${item.name}`;
      return {
        rank: idx + 1,
        fullName,
        title: item.title,
        zhSummary: summarizeActorInChinese(fullName, item.title).zhSummary,
        users30d: u30,
        users7d: item.stats?.totalUsers7Days ?? 0,
        totalRuns: item.stats?.totalRuns ?? 0,
        freshnessPct: uTotal > 0 ? Math.min(100, Math.round((u30 / uTotal) * 1000) / 10) : 0,
        rating: normalizeStoreRating(item.stats),
        pricingSummary: formatPricingSummary(item.currentPricingInfo),
        zhPricingSummary: formatPricingSummaryZh(item.currentPricingInfo),
      };
    }),
  };
}
