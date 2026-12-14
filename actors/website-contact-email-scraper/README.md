# Website Contact, Email, Social & Tech Stack Scraper (+ Standby MCP)

Turn any list or CSV paste of company domains and Google Maps websites into verified **B2B sales leads** — extracting business emails (including **Cloudflare `data-cfemail` de-obfuscation**), phone numbers, contact forms, 8 social profile platforms, and **33+ website technology stack signals** in milliseconds via **pure HTTP** (zero headless browser overhead).

Built for B2B lead enrichment, agency prospecting, CRM enrichment, and AI SDR agents via the built-in **Standby MCP Server (`/mcp`)**.

---

## Why Use Website Contact & Email Scraper & Key Use Cases

- **B2B Lead List Enrichment at $0.80 / 1,000 Domains**: Paste CSVs or domain lists to extract verified business emails (including Cloudflare-obfuscated and JSON-LD contacts), phone numbers, and contact form URLs.
- **Technographic Account Qualification**: Fingerprint 33+ technologies (Shopify, HubSpot, Stripe, Next.js, Klaviyo, Intercom, Cloudflare, and more) alongside LinkedIn, X, GitHub, and Discord links.
- **Outbound Sales Automation**: Plug straight into n8n, Clay, Make, or HubSpot workflows with automatic domain deduplication and zero charges for dead/unreachable sites.
- **AI Prospecting Copilots (Standby MCP)**: Let Claude or AI SDR agents enrich any company domain in seconds via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled domains (`https://apify.com`, `https://www.shopify.com`), or paste thousands of domains directly into `bulkDomainsText`:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `urls` | `string[]` | `["https://apify.com", "https://www.shopify.com"]` | Company domains or website URLs to enrich |
| `bulkDomainsText` | `string` | *(optional)* | Paste raw CSV rows, newline lists, or comma-separated domains (merged & deduplicated with `urls`) |
| `maxPagesPerDomain` | `integer` | `3` | Max high-value pages crawled per domain (`1`–`8`, auto-prioritizing `/contact`, `/about`, `/team`, `/imprint`, `/support`) |
| `maxTotalChargeUsd` | `number` | *(optional)* | Hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "urls": [
    "https://apify.com",
    "https://www.shopify.com"
  ],
  "bulkDomainsText": "stripe.com\nlinear.app",
  "maxPagesPerDomain": 3
}
```

---

## 2. Sample JSON Output

```json
{
  "domain": "apify.com",
  "startUrl": "https://apify.com/",
  "companyName": "Apify",
  "title": "Apify: Full-stack web scraping and data extraction platform",
  "metaDescription": "Cloud platform for web scraping, browser automation, and data for AI.",
  "primaryEmail": "hello@apify.com",
  "emails": ["hello@apify.com", "support@apify.com"],
  "phones": [],
  "contactFormUrl": "https://apify.com/contact",
  "hasContactForm": true,
  "linkedin": "https://www.linkedin.com/company/apifytech",
  "twitterX": "https://x.com/apify",
  "instagram": null,
  "facebook": null,
  "youtube": "https://www.youtube.com/@Apify",
  "tiktok": null,
  "github": "https://github.com/apify",
  "discord": "https://discord.com/invite/jyEM2PRvMU",
  "techStack": ["Next.js", "Intercom", "Google Analytics / GTM", "Cloudflare"],
  "pagesCrawled": 3,
  "crawledUrls": [
    "https://apify.com/",
    "https://apify.com/contact",
    "https://apify.com/about"
  ],
  "scrapedAt": "2026-12-02T08:25:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: unreachable domains, DNS errors, and 4xx/5xx dead sites incur **zero `domain-enriched` charges**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `domain-enriched` *(Primary)* | **$0.80 / 1,000** | **$0.72 / 1,000** | **$0.64 / 1,000** | **$0.56 / 1,000** | Per reachable company domain enriched with contacts & tech stack |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "website-contacts": {
      "type": "streamable-http",
      "url": "https://furry-mead--website-contact-email-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `extract_website_contacts`

---

## 5. FAQ

- **Does it decode Cloudflare Email Address Obfuscation (`[email protected]`)?**
  Yes. Both `data-cfemail` attributes and `/cdn-cgi/l/email-protection#` links are decoded automatically in pure HTTP.
- **How does it avoid junk emails like `icon@2x.png` or `sentry.io`?**
  Executable script bundles are stripped before scanning, asset/retina suffixes and tracker domains (`sentry.io`, `wixpress.com`) are filtered out, and decision-maker/contact prefixes (`hello@`, `sales@`, `contact@`) are ranked first as `primaryEmail`.
- **Am I charged per page crawled or per company domain?**
  Only once per reachable company domain (`domain-enriched`), even when up to `maxPagesPerDomain` subpages (`/contact`, `/about`, `/team`) are crawled!
