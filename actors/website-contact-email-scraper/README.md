# Website Contact, Email, Social & Tech Stack Scraper (+ Standby MCP)

Turn any list of company domains or Google Maps websites into verified **B2B sales leads** — extracting business emails, phone numbers, social media profiles (LinkedIn, X/Twitter, Instagram, Facebook, YouTube, TikTok, GitHub, Discord), and website technology stacks in milliseconds via **pure HTTP** (zero headless browser overhead).

## Why Choose This Contact Extractor?
- **Auto-Discovers High-Value Subpages**: Crawls the homepage plus automatically detected `/contact`, `/about`, `/team`, `/imprint`, and `/support` pages on the same domain.
- **Zero Junk Email Noise**: Strips image filenames (`.png`, `.svg`), `sentry.io`, `wixpress.com`, and placeholder domains, and automatically ranks business contact addresses (`hello@`, `sales@`, `contact@`) as `primaryEmail`.
- **Bonus Tech Stack Detection**: Automatically flags `Shopify`, `WordPress`, `WooCommerce`, `Webflow`, `Next.js`, `HubSpot`, `Stripe`, `Intercom`, `Zendesk`, `Klaviyo`, `Google Analytics`, and `Meta Pixel`.
- **Fair Pay-Per-Event Pricing**: Charged per reachable enriched domain (`$2.50 / 1,000 domains` on FREE tier, down to `$1.75 / 1,000` on GOLD). Unreachable domains and 404 pages incur no domain event.
- **Built-In Standby MCP Server (`/mcp`)**: Ready for Claude, Cursor, LangChain, and AI B2B SDR agents (`extract_website_contacts`).

## Quick Start Input
```json
{
  "urls": ["https://apify.com", "https://www.shopify.com"],
  "maxPagesPerDomain": 3
}
```

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
