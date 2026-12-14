# Google News Real-Time Scraper & AI Monitor (Pay-Per-Event + MCP Server)

Monitor **breaking global news, brand mentions, competitor announcements, stock tickers, and market catalysts** from Google News in milliseconds — **zero headless browser, zero blocks, automatic cross-query deduplication, and built-in Standby MCP Server (`/mcp`)** for Claude, Cursor, n8n, and automated daily AI news briefings.

Supports Google News search operators (`"exact phrase"`, `OR`, `-exclude`, `site:reuters.com`) and recency filters (`1h`, `1d`, `7d`, `30d`) across global editions (`US`, `GB`, `DE`, `FR`, `JP`, `SG`, `HK`, `TW`, `CN`, `IN`, `CA`, `AU`...).

---

## Why Use Google News RSS Scraper & Key Use Cases

- **Real-Time Brand, PR & Crisis Monitoring**: Track breaking headlines for brands, executives, or competitors across 50+ country editions with `1h`, `1d`, `7d`, and `30d` recency windows.
- **Financial & Market Intelligence Feeds**: Monitor stock tickers, M&A announcements, and sector shifts with clean JSON output and cross-query deduplication at $0.40 / 1,000 articles.
- **Automated Daily Newsletters & Digests**: Pipe deduplicated headlines, publishers, and timestamps into n8n, Slack, Discord, or LLM summarizers.
- **Live News Grounding for AI Agents (Standby MCP)**: Equip Claude, Cursor, or research agents with up-to-the-minute verified headlines via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled topics (`"artificial intelligence"`, `"Shopify"`), or pass your own keywords and boolean queries:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `queries` | `string[]` | `["artificial intelligence", "Shopify"]` | Keywords, brand names, stock tickers, or boolean queries (`"OpenAI OR Anthropic"`) |
| `country` | `string` | `"US"` | 2-letter ISO country edition (`US`, `GB`, `CA`, `AU`, `DE`, `FR`, `JP`, `SG`, `HK`, `TW`, `IN`...) |
| `language` | `string` | *(auto)* | Optional BCP-47 language override (`en-US`, `zh-TW`, `zh-CN`, `ja`, `de`); defaults from `country` |
| `timeWindow` | `enum` | `"7d"` | Recency window: `"ANY"`, `"1h"`, `"1d"`, `"7d"`, or `"30d"` |
| `maxArticlesPerQuery` | `integer` | `15` | Maximum deduplicated news articles returned per query (`1`–`100`) |
| `maxTotalChargeUsd` | `number` | *(optional)* | Hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "queries": [
    "OpenAI OR Anthropic",
    "Shopify earnings"
  ],
  "country": "US",
  "timeWindow": "7d",
  "maxArticlesPerQuery": 20
}
```

---

## 2. Sample JSON Output

```json
{
  "query": "OpenAI OR Anthropic",
  "guid": "CBMiigFBVV95cUxOMk9...",
  "title": "Anthropic expands enterprise AI agent integrations - Reuters",
  "headline": "Anthropic expands enterprise AI agent integrations",
  "publisher": "Reuters",
  "publisherUrl": "https://www.reuters.com",
  "googleNewsUrl": "https://news.google.com/rss/articles/CBMiigFBVV95cUxOMk9...",
  "publishedAt": "2026-12-02T07:45:00.000Z",
  "timeWindow": "7d",
  "country": "US",
  "language": "en-US",
  "summary": "Anthropic expands enterprise AI agent integrations  Reuters",
  "scrapedAt": "2026-12-02T08:15:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Overlapping articles across multiple queries are **deduplicated by `guid` before billing** — you never pay twice for the same news item.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `article-scraped` *(Primary)* | **$0.40 / 1,000** | **$0.36 / 1,000** | **$0.32 / 1,000** | **$0.28 / 1,000** | Per verified deduplicated news article returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "google-news-monitor": {
      "type": "streamable-http",
      "url": "https://furry-mead--google-news-rss-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `search_google_news`

---

## 5. FAQ

- **Are duplicate articles across related queries billed twice?**
  No. Articles are deduplicated globally by Google News `guid` within each run prior to charging `article-scraped`.
- **Does it support hourly breaking-news alerts?**
  Yes. Set `timeWindow: "1h"` or `"1d"` and pair with Apify Schedules or n8n for real-time PR and market monitoring.
- **Can I monitor Chinese, Japanese, or European news editions?**
  Yes. Set `country` (`TW`, `HK`, `CN`, `JP`, `DE`, `FR`...) and optionally override `language` (`zh-TW`, `zh-CN`, `ja`, `de`).
