# Google Play Store & Customer Reviews Scraper (Android ASO + Pain-Point NLP + MCP)

Extract **Android app metadata, install counts, star ratings, ASO search rankings, and paginated 1–5 star customer reviews with developer replies** from Google Play Store via pure HTTP (`batchexecute` RPC) — **zero headless browser, zero login, and no result event for empty results**.

Every customer review is automatically enriched at zero latency with **sentiment polarity (`sentiment`, `sentimentScore`)** and **10 product pain-point tags** (`crash_bug`, `pricing_paywall`, `ads_spam`, `login_account`, `performance_battery`, `customer_support`, `ui_ux`, `privacy_security`, `sync_data_loss`, `feature_request`). Built-in **Standby MCP Server (`/mcp`)** lets Claude Desktop, Cursor, and product-research AI agents mine competitor complaints on demand.

---

## Why Use Google Play Store Scraper & Key Use Cases

- **Android Competitor Review & Bug Intelligence**: Extract paginated Google Play reviews with 1–5 star filtering, built-in sentiment scoring, `painPointTags`, and developer replies.
- **Mobile ASO & Release Monitoring**: Track Android app ratings, install brackets, category rankings, and update cadence across global Play Store locales without browsers.
- **Product Feedback Automation**: Sync negative Android reviews directly into Jira, Linear, Notion, or Slack via n8n and webhooks.
- **AI Product Analyst Tooling (Standby MCP)**: Query live Google Play app metadata and customer pain points directly from Claude or Cursor over `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled sample (`com.instagram.android`), or customize your own apps and ASO queries:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `appIdsOrUrls` | `string[]` | `["https://play.google.com/store/apps/details?id=com.instagram.android"]` | Google Play app URLs or package IDs (e.g. `com.spotify.music`) |
| `searchTerms` | `string[]` | `[]` | Android ASO keyword search queries |
| `country` | `string` | `"US"` | 2-letter ISO storefront country code (`US`, `GB`, `DE`, `JP`, `BR`, `IN`...) |
| `language` | `string` | `"en"` | Storefront language code (`en`, `es`, `de`, `ja`, `pt`...) |
| `includeReviews` | `boolean` | `true` | Fetch paginated customer reviews for targeted package IDs |
| `maxAppsPerSearch` | `integer` | `8` | Maximum apps returned per ASO search keyword (`1`–`30`) |
| `maxReviewsPerApp` | `integer` | `25` | Maximum reviews to fetch per app (up to `2,000` with cursor pagination) |
| `reviewSortBy` | `enum` | `"newest"` | Sort reviews by `"newest"` or `"relevant"` |
| `minRating` | `integer` | *(optional)* | Minimum star rating filter (`1`–`5`) |
| `maxRating` | `integer` | *(optional)* | Set to `3` to isolate 1–3 star user complaints |
| `onlyWithPainPoints` | `boolean` | `false` | Return and charge **only** reviews containing detected product pain-point tags |
| `maxTotalChargeUsd` | `number` | *(optional)* | Hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "appIdsOrUrls": [
    "https://play.google.com/store/apps/details?id=com.instagram.android"
  ],
  "country": "US",
  "language": "en",
  "includeReviews": true,
  "maxReviewsPerApp": 50,
  "reviewSortBy": "newest",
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
  "appId": "com.instagram.android",
  "title": "Instagram",
  "developer": "Instagram",
  "genre": "Social",
  "rating": 4.42,
  "ratingCount": 158400000,
  "installs": "5,000,000,000+",
  "priceText": "Free",
  "playStoreUrl": "https://play.google.com/store/apps/details?id=com.instagram.android&hl=en&gl=US",
  "country": "US",
  "language": "en",
  "scrapedAt": "2026-12-14T10:00:00.000Z"
}
```

### Customer Review Record (`recordType: "review"`)

```json
{
  "recordType": "review",
  "appId": "com.instagram.android",
  "reviewId": "eb81d4c2-91f0-4a33-b812-0c7742a9e011",
  "author": "Alex M.",
  "rating": 2,
  "content": "App keeps crashing after the latest update and every second post is an ad.",
  "thumbsUpCount": 14,
  "appVersion": "358.1.0.42.90",
  "sentiment": "negative",
  "sentimentScore": -0.72,
  "painPointTags": ["crash_bug", "ads_spam"],
  "developerReplyText": null,
  "developerReplyAt": null,
  "updatedAt": "2026-12-01T14:22:10.000Z",
  "country": "US",
  "language": "en",
  "scrapedAt": "2026-12-01T15:00:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: empty searches or filtered-out reviews trigger **zero result charges**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `review-scraped` *(Primary)* | **$0.50 / 1,000** | **$0.45 / 1,000** | **$0.40 / 1,000** | **$0.35 / 1,000** | Per verified Google Play customer review returned |
| `app-scraped` | **$2.50 / 1,000** | **$2.25 / 1,000** | **$2.00 / 1,000** | **$1.75 / 1,000** | Per verified Android app metadata profile returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Connect this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "google-play-store": {
      "type": "streamable-http",
      "url": "https://furry-mead--google-play-store-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `scrape_google_play_and_reviews`

---

## 5. FAQ

- **Does it require proxies or browser sessions?**
  No. It calls Google Play's lightweight pure-HTTP endpoints directly for sub-second speed and minimal compute usage.
- **How does `onlyWithPainPoints` save money?**
  When enabled, generic reviews like `"good app"` are filtered out **before** billing, so you only pay for actionable product feedback tagged with bugs, pricing complaints, UX friction, or feature requests.
- **Can I combine ASO search and review mining?**
  Yes. Supply `searchTerms` to discover ranking apps alongside `appIdsOrUrls` for deep review extraction in a single run.
