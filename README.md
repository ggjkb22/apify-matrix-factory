# `apify-matrix-factory` — High-Margin Apify PPE & Standby MCP Matrix Monorepo

Production-grade TypeScript (Node.js 20+) monorepo engineered to build, verify, and scale **Apify Pay-Per-Event (PPE)** commercial data scrapers with built-in **Standby Streamable HTTP MCP Servers (`/mcp`)**.

---

## Repository Structure (14 Commercial Actors)

```text
apify-matrix-factory/
├── packages/
│   └── actor-core/                         # BillingGuard, pure-HTTP HttpEngine, Review NLP, Batch+Standby DualModeRunner
├── assets/
│   └── icons/                              # 14 unified 512x512 glassmorphic PNG Actor Store cover icons
├── tools/
│   ├── web-console/                        # Local visual Matrix Workbench (Chinese Docs, Live Debugger, Radar, One-Click Cloud Push)
│   ├── market-radar/                       # Quantitative Apify Store v2 API market & competitor teardown CLI
│   └── create-actor/                       # 1-second commercial PPE + Standby MCP Actor scaffolding generator
├── actors/
│   ├── google-ads-transparency-scraper/    # Google Ads Transparency Center Competitor Ads Intelligence + MCP
│   ├── youtube-transcript-extractor/       # <15KB/video YouTube & Shorts Multilingual Transcripts + MCP
│   ├── apple-app-store-scraper/            # Apple App Store Metadata, ASO & Reviews (with Sentiment + Pain-Point NLP) + MCP
│   ├── google-news-rss-scraper/            # Real-Time Google News Keyword & Brand Monitor (1h/1d/7d/30d) + MCP
│   ├── shopify-store-products-scraper/     # Shopify Store Products, SKU Variants, Prices & Stock + MCP
│   ├── website-contact-email-scraper/      # Company Emails, CSV Bulk Paste, Cloudflare De-Obfuscation & 33+ Tech Stack + MCP
│   ├── google-play-store-scraper/          # Google Play Android Apps & Reviews (with Sentiment + Pain-Point NLP) + MCP
│   ├── youtube-search-comments-scraper/    # YouTube Keyword Search & Paginated Viewer Comments + MCP
│   ├── google-autocomplete-scraper/        # Google/YouTube/News/Shopping A–Z & Question Long-Tail Keywords + MCP
│   ├── ats-tech-jobs-scraper/              # Greenhouse, Lever & Ashby Official Tech Jobs JSON Boards + MCP
│   ├── email-verifier-validator/           # Bulk Email Verifier & Live DoH MX/SPF/DMARC Deliverability Validator + MCP
│   ├── youtube-channel-videos-scraper/     # YouTube Channel Profile, Bio Emails, Paginated Videos & Shorts + MCP
│   ├── linkedin-ad-library-scraper/        # LinkedIn Ad Library B2B Competitor Ads Scraper (No Cookies) + MCP
│   └── website-markdown-rag-scraper/       # Website & XML Sitemap to Clean LLM-Ready Markdown & Token Estimator + MCP
├── scripts/
│   ├── generate-icons.ts                   # Reproducible SVG -> 512x512 PNG studio icon generator for all 14 Actors
│   ├── smoke-live.ts                       # Full 14-Actor real-network canary verification & >=70% estimated net margin gate
│   ├── publish-batch.ts                    # Store readiness preflight (PPE, SEO, icon, categories, build) & batch publisher
│   ├── publish-batch-2.ts                  # One-click public release script for Batch 2 (#6–#10)
│   └── publish-batch-3.ts                  # One-click public release script for Batch 3 (#11–#14)
├── tests/                                  # Vitest suite (BillingGuard, Standby MCP, 14-Actor Bundle Isolation, Parsers)
├── .github/workflows/daily-canary.yml      # Daily automated upstream & Apify Cloud canary for all 14 Actors
```

---

## Quick Commands

Use Node.js 20.19+ on the 20.x line or 22.12+ and run `npm ci` from the repository root. Build all Actors before running the bundle-integrity tests. In local Clash Fake-IP mode (`198.18.0.0/15`), `npm run test:live` and `npm run web` automatically detect Fake-IP DNS and configure `ACTOR_PUBLIC_DNS_RESOLVER_URL=https://dns.google/resolve`.

- **Public MCP Server & n8n Templates**: `https://github.com/ggjkb22/web-data-mcp-n8n-templates` (Live on [Glama.ai](https://glama.ai/mcp/servers/ggjkb22/web-data-mcp-n8n-templates), rated `A`; submitted to [awesome-mcp-servers#22959](https://github.com/punkpeye/awesome-mcp-servers/pull/22959))

```bash
# 1. Start local visual Matrix Workbench (http://127.0.0.1:3300)
npm run web

# 2. Build core & all 14 standalone Actor bundles (inlines @factory/actor-core into actors/*/dist/main.js)
npm run build

# 3. Typecheck + automated unit, MCP protocol, and 14-Actor standalone bundle isolation tests
npm run typecheck && npm test

# 4. Run full 14-Actor real-network live smoke verification & >=70% estimated net margin gate
npm run test:live
# Local Clash Fake-IP mode requires a trusted HTTPS DNS JSON resolver.
HTTPS_PROXY=http://127.0.0.1:7890 ACTOR_PUBLIC_DNS_RESOLVER_URL=https://dns.google/resolve npm run test:live

npm run publish:dry-run
npm run publish:remaining

# 6. Regenerate unified 512x512 PNG Store cover icons for all Actors
npm run generate-icons

# 7. Quantitative Market Radar
HTTPS_PROXY=http://127.0.0.1:7890 npm run radar -- breakouts --scan 500
HTTPS_PROXY=http://127.0.0.1:7890 npm run radar -- niche "email verifier"

# 8. Scaffold a new standalone commercial Actor in <1 second
npm run create-actor -- my-new-scraper --event item-scraped --price 2.5
```

