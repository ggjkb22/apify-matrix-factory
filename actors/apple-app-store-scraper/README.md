# Apple App Store & Customer Reviews Scraper (Pay-Per-Event + MCP Server)

Extract **iOS app metadata, ASO search rankings, ratings, versions, release notes, and verified customer reviews** across 175+ Apple App Store storefronts in seconds — **zero login, zero browser overhead, and no result event for empty results**. Built-in **Standby MCP Server (`/mcp`)** lets Claude, Cursor, and product-research AI Agents mine competitor 1–3 star user complaints on demand.

---

## 1. Input Overview

Click **Start** right away using the pre-filled sample (`id389801252`), or configure your own targets:

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `appIdsOrUrls` | `string[]` | `["https://apps.apple.com/us/app/instagram/id389801252"]` | App Store URLs or numeric App IDs |
| `searchTerms` | `string[]` | `[]` | ASO keyword search queries |
| `country` | `string` | `"us"` | 2-letter ISO storefront (`us`, `gb`, `jp`, `de`, `ca`, `au`, `fr`...) |
| `includeReviews` | `boolean` | `true` | Fetch customer reviews for each targeted App ID |
| `maxReviewsPerApp` | `integer` | `25` | Up to `500` latest/most helpful reviews per storefront |
| `maxRating` | `integer` | *(optional)* | Set to `3` to extract only 1–3 star pain-point reviews |

---

## 2. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `review-scraped` *(Primary)* | **$0.50 / 1,000** | **$0.45 / 1,000** | **$0.40 / 1,000** | **$0.35 / 1,000** | Per verified App Store customer review returned |
| `app-scraped` | **$2.50 / 1,000** | **$2.25 / 1,000** | **$2.00 / 1,000** | **$1.75 / 1,000** | Per verified App Store app metadata record returned |

---

## 3. Connect to Claude / Cursor via Standby MCP

```json
{
  "mcpServers": {
    "apple-app-store": {
      "type": "streamable-http",
      "url": "https://<YOUR-APIFY-USERNAME>--apple-app-store-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `search_app_store_and_reviews`
