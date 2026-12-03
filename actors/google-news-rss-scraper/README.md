# Google News Real-Time Scraper & AI Monitor (Pay-Per-Event + MCP Server)

Monitor **breaking global news, brand mentions, competitor announcements, and market catalysts** from Google News in milliseconds — **zero headless browser, zero blocks, automatic cross-query deduplication, and built-in Standby MCP Server (`/mcp`)** for Claude, Cursor, n8n, and automated daily AI news briefings.

---

## 1. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `article-scraped` *(Primary)* | **$2.00 / 1,000** | **$1.80 / 1,000** | **$1.60 / 1,000** | **$1.40 / 1,000** | Per verified deduplicated news article returned |

---

## 2. Connect to Claude / Cursor / n8n via Standby MCP

```json
{
  "mcpServers": {
    "google-news-monitor": {
      "type": "streamable-http",
      "url": "https://<YOUR-APIFY-USERNAME>--google-news-rss-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `search_google_news`
