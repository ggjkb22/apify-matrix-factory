import { isAbortError, type HttpEngine } from '@factory/actor-core';

export interface ShopifyVariantInfo {
  variantId: string;
  title: string;
  sku: string | null;
  price: number | null;
  compareAtPrice: number | null;
  available: boolean | null;
}

export interface ShopifyProductRecord {
  [key: string]: unknown;
  storeDomain: string;
  productId: string;
  handle: string;
  title: string;
  vendor: string;
  productType: string;
  tags: string[];
  priceMin: number | null;
  priceMax: number | null;
  compareAtPriceMax: number | null;
  discountPct: number | null;
  inStock: boolean | null;
  availableVariantCount: number;
  totalVariantCount: number;
  variants: ShopifyVariantInfo[];
  primaryImageUrl: string | null;
  imageCount: number;
  productUrl: string;
  descriptionText: string;
  publishedAt: string | null;
  updatedAt: string | null;
  scrapedAt: string;
}

export function normalizeStoreOrigin(raw: string): {
  origin: string;
  domain: string;
  collectionHandle?: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    if (!['https:', 'http:'].includes(u.protocol) || !u.hostname || !u.hostname.includes('.')) {
      return null;
    }
    if (u.username || u.password) return null;
    const colMatch = u.pathname.match(/^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/collections\/([^/?#]+)/i);
    let collectionHandle: string | undefined;
    if (colMatch?.[1]) {
      try {
        collectionHandle = decodeURIComponent(colMatch[1]).trim() || undefined;
      } catch {
        collectionHandle = colMatch[1].trim() || undefined;
      }
    }
    return {
      origin: `${u.protocol}//${u.host}`,
      domain: u.hostname.replace(/^www\./i, '').toLowerCase(),
      ...(collectionHandle ? { collectionHandle } : {}),
    };
  } catch {
    return null;
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, dec: string) => {
      const cp = hex ? parseInt(hex, 16) : Number(dec);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAmount(value: unknown): number | null {
  if (typeof value === 'string' && /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    value = Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function normalizeShopifyProduct(
  raw: Record<string, any>,
  storeOrigin: string,
  storeDomain: string,
): ShopifyProductRecord | null {
  const productId = raw?.id != null ? String(raw.id) : '';
  const handle = typeof raw?.handle === 'string' ? raw.handle.trim() : '';
  const title = typeof raw?.title === 'string' ? raw.title.trim() : '';
  if (!productId || !handle || !title) return null;

  const rawVariants = Array.isArray(raw.variants) ? (raw.variants as Array<Record<string, any>>) : [];
  const variants: ShopifyVariantInfo[] = rawVariants.filter((v) => v != null).map((v) => {
    const compareAtPrice = parseAmount(v.compare_at_price);
    return {
      variantId: String(v.id ?? ''),
      title: String(v.title ?? 'Default'),
      sku: typeof v.sku === 'string' && v.sku.trim() ? v.sku.trim() : null,
      price: parseAmount(v.price),
      compareAtPrice: compareAtPrice === 0 ? null : compareAtPrice,
      available: typeof v.available === 'boolean' ? v.available : null,
    };
  });

  const prices = variants.map((v) => v.price).filter((n): n is number => n !== null);
  const priceMin = prices.length > 0 ? Math.min(...prices) : null;
  const priceMax = prices.length > 0 ? Math.max(...prices) : null;

  const cmpPrices = variants
    .map((v) => v.compareAtPrice)
    .filter((n): n is number => n !== null);
  const compareAtPriceMax = cmpPrices.length > 0 ? Math.max(...cmpPrices) : null;
  const discounts = variants.flatMap(({ price, compareAtPrice }) => {
    if (price === null || compareAtPrice === null || compareAtPrice <= price) return [];
    // Decimal prices can put a tie just below the rounding boundary (15.99 vs 20.00).
    const fraction = (compareAtPrice - price) / compareAtPrice;
    return [Math.round((fraction + Number.EPSILON) * 1000) / 10];
  });
  const discountPct = discounts.length ? Math.max(...discounts) : null;

  const availableVariantCount = variants.filter((v) => v.available).length;
  const allUnavailable = variants.length > 0 && variants.every((v) => v.available === false);
  const images = Array.isArray(raw.images) ? raw.images : [];
  const rawImgSrc =
    typeof images[0]?.src === 'string' && images[0].src.trim()
      ? images[0].src.trim()
      : typeof raw?.image?.src === 'string' && raw.image.src.trim()
        ? raw.image.src.trim()
        : '';
  const primaryImageUrl = rawImgSrc
    ? rawImgSrc.startsWith('//')
      ? `https:${rawImgSrc}`
      : rawImgSrc
    : null;
  const imageCount = images.length > 0 ? images.length : primaryImageUrl ? 1 : 0;

  const rawTags = Array.isArray(raw.tags)
    ? raw.tags.map((t: unknown) => String(t).trim()).filter(Boolean)
    : typeof raw.tags === 'string'
      ? raw.tags
          .split(',')
          .map((t: string) => t.trim())
          .filter(Boolean)
      : [];

  return {
    storeDomain,
    productId,
    handle,
    title,
    vendor: typeof raw.vendor === 'string' ? raw.vendor.trim() : '',
    productType: typeof raw.product_type === 'string' ? raw.product_type.trim() : '',
    tags: rawTags,
    priceMin,
    priceMax,
    compareAtPriceMax,
    discountPct,
    inStock: availableVariantCount > 0 ? true : allUnavailable ? false : null,
    availableVariantCount,
    totalVariantCount: variants.length,
    variants,
    primaryImageUrl,
    imageCount,
    productUrl: `${storeOrigin}/products/${encodeURIComponent(handle)}`,
    descriptionText:
      typeof raw.body_html === 'string' ? stripHtml(raw.body_html).slice(0, 1200) : '',
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : null,
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    scrapedAt: new Date().toISOString(),
  };
}

export class ShopifyCatalogError extends Error {}

interface ShopifyCatalogOptions {
  storeUrl: string;
  collectionHandle?: string;
  maxProducts?: number;
  pageLimitHint?: number;
  onlyInStock?: boolean;
  shouldStop?: () => boolean;
}

export async function* streamShopifyStoreProducts(
  http: HttpEngine,
  params: ShopifyCatalogOptions,
): AsyncGenerator<ShopifyProductRecord> {
  const normalized = normalizeStoreOrigin(params.storeUrl);
  if (!normalized) {
    throw new ShopifyCatalogError('Invalid Shopify store URL');
  }

  const maxProducts = Math.min(2000, Math.max(1, params.maxProducts ?? 30));
  const effectiveCollection = params.collectionHandle?.trim() || normalized.collectionHandle;
  const collectionPath = effectiveCollection
    ? `/collections/${encodeURIComponent(effectiveCollection)}/products.json`
    : '/products.json';

  let yielded = 0;
  const seenIds = new Set<string>();
  const limit = Math.min(
    250,
    Math.max(
      1,
      params.onlyInStock
        ? Math.max(20, maxProducts)
        : params.pageLimitHint !== undefined
          ? Math.max(1, Math.min(maxProducts, params.pageLimitHint))
          : Math.max(20, maxProducts),
    ),
  );
  const maxPages = Math.min(
    80,
    Math.max(20, Math.ceil((maxProducts * (params.onlyInStock ? 2 : 1)) / 25) + 2),
  );
  let firstPageRawCount: number | null = null;

  for (let page = 1; page <= maxPages; page++) {
    if (params.shouldStop?.()) return;
    let res;
    try {
      res = await http.getJson<{ products?: Array<Record<string, any>> }>(`${normalized.origin}${collectionPath}`, {
        publicTarget: true,
        searchParams: { limit, page },
        http2: false,
        maxRetries: 3,
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new ShopifyCatalogError(`${normalized.domain} page ${page}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (res.statusCode !== 200) {
      throw new ShopifyCatalogError(`${normalized.domain} page ${page} returned HTTP ${res.statusCode}`);
    }
    if (!Array.isArray(res.data?.products)) {
      throw new ShopifyCatalogError(`${normalized.domain} page ${page} did not return a products array`);
    }

    if (res.data.products.length === 0) break;
    if (firstPageRawCount === null) firstPageRawCount = res.data.products.length;

    let validOnPage = 0;
    let newIdsOnPage = 0;
    for (const rawProd of res.data.products) {
      const rec = normalizeShopifyProduct(rawProd, normalized.origin, normalized.domain);
      if (!rec) continue;
      validOnPage++;
      if (seenIds.has(rec.productId)) continue;
      seenIds.add(rec.productId);
      newIdsOnPage++;
      if (params.onlyInStock && !rec.inStock) continue;
      if (params.shouldStop?.()) return;
      yield rec;
      if (++yielded >= maxProducts) return;
    }
    if (!validOnPage) throw new ShopifyCatalogError(`${normalized.domain} page ${page} contained no readable product records`);
    if (newIdsOnPage === 0) break;
    const effectivePageSize = firstPageRawCount >= 25 ? Math.min(limit, firstPageRawCount) : limit;
    if (res.data.products.length < effectivePageSize) break;
  }
}

export async function scrapeShopifyStoreProducts(http: HttpEngine, params: ShopifyCatalogOptions): Promise<ShopifyProductRecord[]> {
  const collected: ShopifyProductRecord[] = [];
  for await (const record of streamShopifyStoreProducts(http, params)) collected.push(record);
  return collected;
}
