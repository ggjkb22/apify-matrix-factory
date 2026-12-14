# Google Autocomplete & SEO Long-Tail Keyword Expander (A–Z + MCP)

Mine hundreds of real-time **Google Web, YouTube, News, and Shopping** autocomplete suggestions in milliseconds (`<1 KB` per request, pure HTTP, zero proxies) with built-in **A–Z alphabet expansion** and **question/buyer-intent modifiers** (`how`, `what`, `best`, `vs`, `for`, `alternative`).

Built for SEO keyword research, programmatic content planning, PPC negative/long-tail discovery, and AI content agents via the built-in **Standby MCP Server (`/mcp`)**.

---

## Why Use Google Autocomplete Scraper & Key Use Cases

- **Long-Tail SEO & Content Brief Ideation**: Expand any seed keyword using buyer-intent question modifiers (`how`, `best`, `vs`, `alternative`) and A–Z suffixes at just $0.25 / 1,000 deduplicated keywords.
- **Multi-Vertical Demand Research**: Switch between Google `web`, `youtube`, `news`, and `shopping` autocomplete engines across any country and language.
- **Programmatic SEO Pipelines**: Connect directly to n8n, Airtable, or Google Sheets to build fresh keyword clusters with automatic pre-charge deduplication.
- **AI SEO Copilots (Standby MCP)**: Let Claude or Cursor expand keyword clusters in real time during content drafting via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled seed keywords (`"ai agent"`, `"shopify"`), or supply your own niche seeds:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `seedKeywords` | `string[]` | `["ai agent", "shopify"]` | Base seed keywords to expand into real-time autocomplete suggestions |
| `expansionMode` | `enum` | `"QUESTIONS"` | Expansion strategy: `"NONE"`, `"QUESTIONS"` (how/what/best/vs/for/alternative), `"ALPHABET_AZ"`, or `"BOTH"` |
| `source` | `enum` | `"web"` | Target suggestion engine: `"web"`, `"youtube"`, `"news"`, or `"shopping"` |
| `country` | `string` | `"US"` | 2-letter ISO country code (`US`, `GB`, `CA`, `AU`, `DE`, `FR`...) |
| `language` | `string` | `"en"` | 2-letter ISO language code (`en`, `es`, `de`, `fr`, `ja`...) |
| `maxSuggestionsPerSeed` | `integer` | `30` | Maximum deduplicated suggestions returned per seed keyword |
| `maxTotalChargeUsd` | `number` | *(optional)* | Optional hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "seedKeywords": ["ai agent", "shopify"],
  "expansionMode": "QUESTIONS",
  "source": "web",
  "country": "US",
  "language": "en",
  "maxSuggestionsPerSeed": 40
}
```

---

## 2. Sample JSON Output

```json
{
  "seedKeyword": "ai agent",
  "querySent": "best ai agent",
  "modifier": "best",
  "suggestion": "best ai agent frameworks for python",
  "rank": 1,
  "source": "web",
  "country": "US",
  "language": "en",
  "scrapedAt": "2026-12-01T09:15:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Overlapping suggestions across modifiers are **automatically deduplicated before billing** — you never pay twice for the same keyword.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `keyword-expanded` *(Primary)* | **$0.25 / 1,000** | **$0.22 / 1,000** | **$0.20 / 1,000** | **$0.18 / 1,000** | Per unique autocomplete keyword suggestion returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "google-autocomplete": {
      "type": "streamable-http",
      "url": "https://furry-mead--google-autocomplete-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `expand_google_autocomplete_keywords`

---

## 5. FAQ

- **How fast is it?**
  Each autocomplete query returns `<1 KB` of JSON over pure HTTP, so expanding 30–100 deduplicated long-tail keywords typically completes in under 1 second.
- **What is the difference between `QUESTIONS`, `ALPHABET_AZ`, and `BOTH`?**
  `QUESTIONS` focuses on high-intent buyer and informational modifiers (`best`, `vs`, `how`, `alternative`); `ALPHABET_AZ` appends letters `a`–`z` for broad topic coverage; `BOTH` combines both.
- **Can I pull YouTube or Google Shopping keywords?**
  Yes. Simply switch `source` to `"youtube"`, `"shopping"`, or `"news"` to target that vertical's autocomplete engine.
