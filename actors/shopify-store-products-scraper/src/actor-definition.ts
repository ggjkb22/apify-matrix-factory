import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  ProxyConfigurationSchema,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import {
  normalizeStoreOrigin,
  scrapeShopifyStoreProducts,
  ShopifyCatalogError,
  streamShopifyStoreProducts,
  type ShopifyProductRecord,
} from './shopify-client.js';

export const ShopifyProductsInputSchema = z.object({
  storeUrls: cleanStringList(1)
    .default(['https://www.allbirds.com'])
    .describe('One or more Shopify store domains or URLs (e.g., allbirds.com, gymshark.com, colourpop.com)'),
  collectionHandle: z
    .string()
    .optional()
    .describe('Optional Shopify collection handle (e.g. "best-sellers", "mens-runners")'),
  maxProductsPerStore: z.number().int().min(1).max(2000).default(25),
  onlyInStock: z
    .boolean()
    .default(false)
    .describe('Return only products with at least 1 in-stock variant'),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const shopifyProductsActorDefinition: DualModeActorDefinition<
  typeof ShopifyProductsInputSchema
> = {
  name: 'shopify-store-products-scraper',
  version: '1.0.0',
  description:
    'Extract full product catalogs, SKU variants, min/max pricing, discount percentages, inventory status, tags, and images from any public Shopify store via pure HTTP + Standby MCP.',
  inputSchema: ShopifyProductsInputSchema,
  events: {
    'product-scraped': {
      priceUsd: 0.0005, // $0.50 / 1,000 products (penetration floor pricing)
      title: 'Shopify Product Scraped',
      description: 'Charged once per verified Shopify product catalog record returned.',
      requiredFields: ['storeDomain', 'productId', 'title', 'productUrl'],
      validator: (item: ShopifyProductRecord) =>
        Boolean(item.productId && item.title && item.productUrl.startsWith('http'))
          ? { valid: true }
          : { valid: false, reason: 'Invalid Shopify product record' },
    },
  },
  httpOptions: {
    maxConcurrency: 8,
    maxRetries: 2,
    timeoutMs: 18_000,
    maxResponseBytes: 20 * 1024 * 1024, // 250-item Shopify Plus /products.json pages can exceed 5MB
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let totalEmitted = 0;
    const seenProducts = new Set<string>();
    const storeResults: Array<{
      domain: string | null;
      status: 'succeeded' | 'failed' | 'partial' | 'interrupted';
      productsEmitted: number;
      reason?: string;
    }> = [];
    let stopReason: 'budget' | 'cancelled' | undefined;
    const shouldStop = () => {
      if (billing.isBudgetExhausted()) stopReason = 'budget';
      else if (isAborting()) stopReason = 'cancelled';
      return stopReason !== undefined;
    };

    // Pre-deduplicate valid (domain, collection) pairs to avoid re-streaming multi-MB catalogs
    const seenStoreTargets = new Set<string>();
    const dedupedStoreUrls: string[] = [];
    for (const rawUrl of input.storeUrls) {
      const norm = normalizeStoreOrigin(rawUrl);
      if (!norm) {
        dedupedStoreUrls.push(rawUrl);
        continue;
      }
      const effectiveCollection = (input.collectionHandle?.trim() || norm.collectionHandle || '').toLowerCase();
      const targetKey = `${norm.domain}::${effectiveCollection}`;
      if (seenStoreTargets.has(targetKey)) continue;
      seenStoreTargets.add(targetKey);
      dedupedStoreUrls.push(rawUrl);
    }

    for (const storeUrl of dedupedStoreUrls) {
      if (shouldStop()) break;
      const domain = normalizeStoreOrigin(storeUrl)?.domain ?? null;
      const affordable = billing.estimateMaxAffordableItems('product-scraped');
      const pageLimitHint =
        Number.isFinite(affordable) && affordable > 0
          ? Math.min(250, Math.min(input.maxProductsPerStore, affordable))
          : undefined;
      let storePushed = 0;
      try {
        const products = streamShopifyStoreProducts(http, {
          storeUrl,
          collectionHandle: input.collectionHandle,
          maxProducts: input.maxProductsPerStore,
          pageLimitHint,
          onlyInStock: input.onlyInStock,
          shouldStop,
        });
        for await (const prod of products) {
          if (shouldStop()) break;
          const key = `${prod.storeDomain}/${prod.productId}`;
          if (seenProducts.has(key)) continue;
          const { pushed } = await billing.chargeAndPush(prod, { eventName: 'product-scraped' });
          if (pushed) {
            seenProducts.add(key);
            storePushed++;
            totalEmitted++;
          }
        }
      } catch (err) {
        if (!(err instanceof ShopifyCatalogError)) throw err;
        if (!shouldStop()) {
          storeResults.push({ domain, status: storePushed ? 'partial' : 'failed', productsEmitted: storePushed, reason: err.message });
          log.warning(`[ShopifyProducts] ${err.message}`);
          continue;
        }
      }
      if (stopReason) {
        storeResults.push({ domain, status: 'interrupted', productsEmitted: storePushed, reason: stopReason });
        break;
      }
      storeResults.push({ domain, status: 'succeeded', productsEmitted: storePushed });
      log.info(`[ShopifyProducts] Store "${domain}" -> pushed ${storePushed} products.`);
    }

    const storesInterrupted = storeResults.filter((s) => s.status === 'interrupted').length;
    const summary = {
      storesAttempted: storeResults.length,
      storesProcessed: storeResults.length - storesInterrupted,
      storesSucceeded: storeResults.filter((s) => s.status === 'succeeded').length,
      storesPartial: storeResults.filter((s) => s.status === 'partial').length,
      storesFailed: storeResults.filter((s) => s.status === 'failed').length,
      storesInterrupted,
      storesNotAttempted: dedupedStoreUrls.length - storeResults.length,
      stopReason: stopReason ?? null,
      totalProductsEmitted: totalEmitted,
      storeResults,
    };
    if (summary.storesFailed > 0 && summary.storesFailed === dedupedStoreUrls.length) {
      log.error('[ShopifyProducts] All requested stores failed', summary);
      throw new Error(`All ${summary.storesFailed} requested Shopify stores failed. ${storeResults[0]?.reason}`);
    }
    return summary;
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'scrape_shopify_store_products',
      description:
        'Extract products, prices, discounts, SKU variants, and stock availability from any public Shopify store domain.',
      inputShape: {
        storeUrl: z.string().min(1).describe('Shopify store domain or URL (e.g., "allbirds.com")'),
        collectionHandle: z.string().optional().describe('Optional collection slug'),
        maxProducts: z.number().int().min(1).max(100).default(15),
        onlyInStock: z.boolean().default(false),
      },
      handler: async ({ args, http, billing, isAborting }) => {
        const affordable = billing.estimateMaxAffordableItems('product-scraped');
        if (affordable <= 0) {
          return {
            items: [],
            chargeEventName: 'product-scraped',
            summaryText: `Budget insufficient to extract products from Shopify store "${args.storeUrl}".`,
          };
        }
        const maxProducts = Math.min(args.maxProducts, affordable);
        const products = await scrapeShopifyStoreProducts(http, {
          storeUrl: args.storeUrl,
          collectionHandle: args.collectionHandle,
          maxProducts,
          pageLimitHint: maxProducts,
          onlyInStock: args.onlyInStock,
          shouldStop: () => Boolean(isAborting?.()) || billing.isBudgetExhausted(),
        });
        return {
          items: products,
          chargeEventName: 'product-scraped',
          summaryText: `Extracted ${products.length} products from Shopify store "${args.storeUrl}".`,
        };
      },
    }),
  ],
};
