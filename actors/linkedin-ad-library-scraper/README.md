# LinkedIn Ad Library B2B Ads Scraper (No Cookies + Standby MCP)

Extract **live B2B competitor ads** directly from the public **LinkedIn Ad Library** — **zero LinkedIn login cookies, zero account ban risk, zero browser overhead, and no result event when zero ads match**.

Search by **advertiser/company name** or **keyword**, filter by **country** and **time window**, and optionally enrich each ad with full untruncated copy, ad format classification, paid-for-by disclosures, and impressions ranges. Built-in **Standby MCP Server (`/mcp`)** connects directly to Claude Desktop, Cursor, and marketing intelligence agents.

---

## Why Use LinkedIn Ad Library Scraper & Key Use Cases

- **B2B Competitor Ad Monitoring (Zero Cookies)**: Track active Sponsored Content, Video, Carousel, and Document ads by advertiser name or keyword without risking LinkedIn accounts.
- **Messaging & Positioning Analysis**: Capture full ad copy, headlines, CTA labels, preview media, unwrapped landing URLs, and optional EU impression/payer disclosures.
- **RevOps & GTM Competitive Briefs**: Schedule weekly snapshots of target B2B competitors into Notion, Airtable, or n8n pipelines.
- **AI Marketing & Sales Research (Standby MCP)**: Let Claude or Cursor inspect a prospect's or competitor's live LinkedIn ad strategy on demand via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled advertiser (`"Shopify"`), or search any B2B brand or topic keyword:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `advertisers` | `string[]` | `["Shopify"]` | Company or advertiser names to search in LinkedIn Ad Library (e.g., `"HubSpot"`, `"Datadog"`) |
| `keywords` | `string[]` | `[]` | Topic or product keywords to discover active B2B ad campaigns |
| `country` | `string` | `"ALL"` | 2-letter ISO country code (`US`, `GB`, `DE`, `FR`, `CA`, `AU`...) or `"ALL"` |
| `dateOption` | `enum` | `"last-30-days"` | Recency window: `"last-30-days"`, `"current-year"`, `"last-year"`, or `"all-time"` |
| `maxAdsPerQuery` | `integer` | `20` | Maximum verified ad creatives returned per advertiser or keyword query |
| `enrichDetails` | `boolean` | `false` | Fetch `/ad-library/detail/<id>` for full untruncated copy, paid-for-by info, and detailed metadata |
| `maxTotalChargeUsd` | `number` | *(optional)* | Optional hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "advertisers": ["Shopify", "HubSpot"],
  "keywords": [],
  "country": "US",
  "dateOption": "last-30-days",
  "maxAdsPerQuery": 20,
  "enrichDetails": false
}
```

---

## 2. Sample JSON Output

```json
{
  "adId": "548291034",
  "query": "Shopify",
  "queryType": "advertiser",
  "advertiserName": "Shopify",
  "advertiserUrl": "https://www.linkedin.com/company/shopify",
  "promotedBy": "Shopify",
  "paidForBy": "Shopify Inc.",
  "adFormat": "Single Image Ad",
  "adCopy": "Scale your enterprise commerce stack faster with lower total cost of ownership.",
  "headline": "Built for Enterprise Commerce",
  "ctaText": "Learn more",
  "landingUrl": "https://www.shopify.com/enterprise",
  "previewImageUrl": "https://media.licdn.com/dms/image/...",
  "impressionsRange": "100k-500k",
  "detailUrl": "https://www.linkedin.com/ad-library/detail/548291034",
  "enriched": true,
  "scrapedAt": "2026-12-01T16:10:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: queries with zero matching ads incur **zero result charges**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ad-scraped` *(Primary)* | **$2.00 / 1,000** | **$1.80 / 1,000** | **$1.60 / 1,000** | **$1.40 / 1,000** | Per verified LinkedIn B2B ad creative returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "linkedin-ad-library": {
      "type": "streamable-http",
      "url": "https://furry-mead--linkedin-ad-library-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `search_linkedin_ad_library`

---

## 5. FAQ

- **Do I need to supply LinkedIn cookies or an account login?**
  No. The Actor scrapes only publicly accessible LinkedIn Ad Library endpoints without logging in, so your personal LinkedIn account is never exposed.
- **When should I enable `enrichDetails`?**
  Leave `enrichDetails: false` for fast, high-volume scanning of creatives and landing pages; turn it on when you want complete untruncated long-form copy and `paidForBy` disclosures from each ad's detail page.
- **Can I monitor multiple B2B competitors on a schedule?**
  Yes. Pass a list of competitor names in `advertisers` with `dateOption: "last-30-days"` and pair with Apify Schedules or n8n for automated weekly ad digests.
