# Google Ads Transparency Center Scraper (Pay-Per-Event + MCP Server)

Extract **live competitor Google Search, Display, Shopping & YouTube ads** directly from the official **Google Ads Transparency Center** in milliseconds — **no login cookies, no headless browser overhead, and no result event for empty results**. Built-in **Standby MCP Server (`/mcp`)** lets Claude Desktop, Cursor, n8n, and marketing AI Agents spy on competitor ad campaigns on demand.

---

## Why Use Google Ads Transparency Scraper & Key Use Cases

- **Competitor Paid Search & YouTube Ad Intelligence**: Monitor active Search, Display, and YouTube creatives by competitor domain, brand name, or Google `AR...` advertiser ID.
- **Creative Copy & Landing Page Teardowns**: Enable `enrichDetails: true` to extract headlines, ad copy, destination landing URLs, YouTube video links, and EU/regional impression brackets.
- **Agency & Performance Marketing Dashboards**: Feed live active-creative counts and active-day longevity into Looker, BigQuery, n8n, or Slack alerts.
- **Autonomous Marketing Agents (Standby MCP)**: Give Claude, Cursor, or AI growth copilots instant access to live competitor Google Ads via `/mcp`.

---

## 1. What Goes In (Input)

Click **Start** immediately with the pre-filled sample (`shopify.com`), or pass your own targets:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `domains` | `string[]` | `["shopify.com"]` | Competitor domains (full URLs are normalized automatically) |
| `advertiserNames` | `string[]` | `[]` | Brand or legal entity names (auto-resolved via `SearchSuggestions`) |
| `advertiserIds` | `string[]` | `[]` | Exact Google `AR...` advertiser IDs |
| `region` | `string` | `"US"` | ISO country code (`US`, `GB`, `DE`, `CA`, `AU`, `FR`, `JP`...) or `"ALL"` |
| `adFormat` | `enum` | `"ALL"` | `"ALL"`, `"TEXT"`, `"IMAGE"`, or `"VIDEO"` |
| `maxAdsPerTarget` | `integer` | `15` | Max verified creatives per domain/advertiser (`1`–`2000`) |
| `enrichDetails` | `boolean` | `false` | Also extract ad headline, copy, YouTube ad video ID, and regional impression breakdown |
| `maxTotalChargeUsd` | `number` | *(optional)* | Hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "domains": ["shopify.com", "monday.com"],
  "region": "US",
  "adFormat": "ALL",
  "maxAdsPerTarget": 15,
  "enrichDetails": false
}
```

---

## 2. Sample JSON Output

```json
{
  "searchQuery": "monday.com",
  "searchType": "domain",
  "advertiserId": "AR15972262369074085889",
  "advertiserName": "monday.com LTD",
  "advertiserVerified": true,
  "advertiserLegalCountry": "IL",
  "domain": "monday.com",
  "landingPageUrl": "https://www.monday.com/",
  "creativeId": "CR14761461240941248513",
  "format": "TEXT",
  "firstShownAt": "2026-09-14T11:20:03.000Z",
  "lastShownAt": "2026-12-01T08:52:10.000Z",
  "totalDaysShown": 78,
  "targetRegion": "US",
  "transparencyUrl": "https://adstransparency.google.com/advertiser/AR15972262369074085889/creative/CR14761461240941248513",
  "previewImageUrl": null,
  "previewScriptUrl": "https://displayads-formats.googleusercontent.com/ads/preview/content.js?...",
  "enrichedDetails": {
    "legalEntityName": "monday.com LTD",
    "headline": "Eliminate Manual Tasks",
    "adCopy": "Unlock your team's full potential with task management on monday.com. Start today!",
    "displayUrl": "www.monday.com/",
    "landingPageUrl": "https://www.monday.com/",
    "youtubeVideoId": null,
    "youtubeUrl": null,
    "variationCount": 4,
    "regionalBreakdown": [
      {
        "regionCode": "US",
        "geoCriteriaId": 2840,
        "impressionsLowerBound": 10000,
        "firstShownDate": "2026-09-14",
        "lastShownDate": "2026-12-01"
      }
    ]
  },
  "scrapedAt": "2026-12-01T09:05:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing (Per 1,000 Creatives)

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Zero monthly rental fees. Protected by `BillingGuard` — if a domain has 0 active ads or fails validation, no ad event is charged:

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ad-scraped` | **$2.00 / 1,000** | **$1.80 / 1,000** | **$1.60 / 1,000** | **$1.40 / 1,000** | Per verified active creative returned |
| `ad-detail-enriched` *(optional)* | **$3.00 / 1,000** | **$2.70 / 1,000** | **$2.40 / 1,000** | **$2.10 / 1,000** | Only when `enrichDetails: true` extracts deep copy/video/region data |

---

## 4. Real-Time AI Agent Integration (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "google-ads-transparency": {
      "type": "streamable-http",
      "url": "https://furry-mead--google-ads-transparency-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

- **Exposed MCP Tool**: `search_google_ads_by_domain`
  - Example prompt in Claude/Cursor: *"Use `search_google_ads_by_domain` to compare the latest 15 US video and text ads run by `shopify.com` and `monday.com` with `enrichDetails=true`."*

---

## 5. FAQ

- **Does this require Google login cookies or expensive residential proxies?**
  No. It talks directly to Google Ads Transparency Center's public RPC endpoints over pure HTTPS (~1–2 KB per ad).
- **What if an advertiser has no active ads in the selected country?**
  No ad event is charged for an empty result.
- **How do I uncover hidden YouTube unlisted ad videos?**
  Set `adFormat: "VIDEO"` and `enrichDetails: true` — the scraper extracts `enrichedDetails.youtubeUrl` directly from the creative payload!
