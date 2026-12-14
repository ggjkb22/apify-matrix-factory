# Apple App Store & Customer Reviews Scraper (iOS ASO + Pain-Point NLP + MCP)

Extract **iOS app metadata, ASO search rankings, ratings, versions, release notes, and paginated 1–5 star customer reviews** across 175+ Apple App Store storefronts in seconds via pure HTTP — **zero login, zero headless browser overhead, and no result event for empty results**.

Every customer review is automatically enriched at zero latency with **sentiment polarity (`sentiment`, `sentimentScore`)** and **10 product pain-point tags** (`crash_bug`, `pricing_paywall`, `ads_spam`, `login_account`, `performance_battery`, `customer_support`, `ui_ux`, `privacy_security`, `sync_data_loss`, `feature_request`). Built-in **Standby MCP Server (`/mcp`)** lets Claude Desktop, Cursor, and product-research AI agents mine competitor complaints on demand.

---

## Why Use Apple App Store Scraper & Key Use Cases

- **Competitor Pain-Point Mining**: Filter 1–3 star iOS reviews with built-in `painPointTags` (`crashes_bugs`, `pricing_billing`, `login_account`) to uncover churn drivers and feature gaps.
- **ASO & Storefront Tracking**: Monitor keyword search rankings, version release notes, pricing, and rating velocity across 175+ Apple storefronts without headless browsers.
- **Automated Voice-of-Customer Pipelines**: Stream fresh App Store reviews directly into n8n, Make, Slack, or Snowflake for weekly product triage.
- **AI Agent Tooling (Standby MCP)**: Let Claude, Cursor, or custom AI analysts query live App Store metadata and negative reviews on demand via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled sample (`id389801252`), or configure your own App IDs and ASO queries:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `appIdsOrUrls` | `string[]` | `["https://apps.apple.com/us/app/instagram/id389801252"]` | Apple App Store URLs or numeric App IDs (`389801252`) |
| `searchTerms` | `string[]` | `[]` | iOS ASO keyword search queries (e.g. `"ai note taker"`, `"habit tracker"`) |
| `country` | `string` | `"us"` | 2-letter ISO storefront country code (`us`, `gb`, `jp`, `de`, `ca`, `au`, `fr`...) |
| `includeReviews` | `boolean` | `true` | Fetch verified customer reviews for each targeted App ID |
| `maxAppsPerSearch` | `integer` | `10` | Maximum apps returned per ASO search keyword (`1`–`200`) |
| `maxReviewsPerApp` | `integer` | `25` | Maximum reviews to fetch per storefront (`1`–`2000`) |
| `reviewSortBy` | `enum` | `"mostrecent"` | Sort reviews by `"mostrecent"` or `"mosthelpful"` |
| `minRating` | `integer` | *(optional)* | Minimum star rating filter (`1`–`5`) |
| `maxRating` | `integer` | *(optional)* | Set to `3` to extract only 1–3 star user complaints |
| `onlyWithPainPoints` | `boolean` | `false` | Return and charge **only** reviews containing actionable product pain-point tags |
| `maxTotalChargeUsd` | `number` | *(optional)* | Hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "appIdsOrUrls": [
    "https://apps.apple.com/us/app/instagram/id389801252"
  ],
  "country": "us",
  "includeReviews": true,
  "maxReviewsPerApp": 50,
  "reviewSortBy": "mostrecent",
  "maxRating": 3,
  "onlyWithPainPoints": true
}
```

---

## 2. Sample JSON Output

### App Metadata Record (`recordType: "app"`)

```json
{
  "recordType": "app",
  "appId": "389801252",
  "bundleId": "com.burbn.instagram",
  "name": "Instagram",
  "developer": "Instagram, Inc.",
  "country": "US",
  "primaryGenre": "Photo & Video",
  "formattedPrice": "Free",
  "averageRating": 4.71,
  "ratingCount": 27450000,
  "version": "362.0",
  "appStoreUrl": "https://apps.apple.com/us/app/instagram/id389801252",
  "scrapedAt": "2026-12-14T10:00:00.000Z"
}
```

### Customer Review Record (`recordType: "review"`)

```json
{
  "recordType": "review",
  "appId": "389801252",
  "country": "US",
  "reviewId": "11984510293",
  "author": "alex_ios_user",
  "rating": 2,
  "title": "Freezes after update",
  "content": "Reels keep freezing on iOS 18 and battery drain is way worse after the latest update.",
  "appVersion": "358.0.0",
  "voteCount": 9,
  "voteSum": 8,
  "sentiment": "negative",
  "sentimentScore": -0.68,
  "painPointTags": ["crash_bug", "performance_battery"],
  "updatedAt": "2026-12-01T15:10:00-07:00",
  "reviewUrl": "https://itunes.apple.com/us/review?id=389801252&type=Purple%20Software",
  "scrapedAt": "2026-12-02T08:15:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: empty searches or filtered-out reviews trigger **zero result charges**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `review-scraped` *(Primary)* | **$0.50 / 1,000** | **$0.45 / 1,000** | **$0.40 / 1,000** | **$0.35 / 1,000** | Per verified App Store customer review returned |
| `app-scraped` | **$2.50 / 1,000** | **$2.25 / 1,000** | **$2.00 / 1,000** | **$1.75 / 1,000** | Per verified iOS app metadata profile returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "apple-app-store": {
      "type": "streamable-http",
      "url": "https://furry-mead--apple-app-store-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `search_app_store_and_reviews`

---

## 5. FAQ

- **How does it extract up to 2,000 reviews without hitting Apple's 500-review RSS ceiling?**
  It queries Apple's native storefront `MZStore.woa` customer reviews endpoint first and seamlessly falls back to official iTunes RSS feeds when needed.
- **How does `onlyWithPainPoints` save money?**
  Generic reviews without actionable complaints are filtered out **before** billing, so you only pay for reviews tagged with bugs, pricing friction, UX complaints, or feature requests.
- **Can I combine ASO keyword search with deep review mining?**
  Yes. Supply targeted `appIdsOrUrls` (with `includeReviews: true`) alongside `searchTerms` to mine customer reviews for specific apps and discover ASO keyword rankings in one run.
