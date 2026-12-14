# YouTube Search & Comments Scraper (Fast Pure-HTTP Innertube + MCP)

Search YouTube videos by keyword and extract **paginated viewer comments** (authors, comment text, likes, reply counts, publish dates) via **pure-HTTP YouTube Innertube JSON APIs** — **zero headless browser, zero YouTube Data API key quotas, and no result event for empty results**.

Ideal for content research, audience pain-point mining, brand sentiment monitoring, and AI agent workflows via the built-in **Standby MCP Server (`/mcp`)**.

---

## Why Use YouTube Search & Comments Scraper & Key Use Cases

- **Audience & Product Sentiment Mining**: Search YouTube by keyword and extract paginated viewer comments, likes, and reply counts to capture unfiltered user questions and objections.
- **Topic & Trend Discovery**: Benchmark top-ranking videos, channel URLs, durations, and view counts for any niche keyword via pure HTTP InnerTube calls.
- **UGC & Content Ideation Workflows**: Pipe top viewer comments directly into n8n or LLM clustering pipelines to generate high-converting video scripts and FAQ docs.
- **AI Research & Social Listening Agents (Standby MCP)**: Equip Claude or Cursor to search YouTube and inspect viewer discussions in real time via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled search query (`"AI agents tutorial"`), or pass your own keywords and target video URLs:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `searchQueries` | `string[]` | `["AI agents tutorial"]` | YouTube search keywords to discover matching videos |
| `videoUrls` | `string[]` | `[]` | YouTube watch URLs, Shorts URLs, or 11-character video IDs for comment extraction |
| `maxVideosPerQuery` | `integer` | `10` | Maximum video search results returned per keyword query |
| `maxCommentsPerVideo` | `integer` | `15` | Maximum top-level viewer comments extracted per video |
| `country` | `string` | `"US"` | 2-letter region code (`US`, `GB`, `DE`, `JP`, `CA`...) |
| `language` | `string` | `"en"` | Preferred interface language code (`en`, `es`, `de`, `ja`...) |
| `maxTotalChargeUsd` | `number` | *(optional)* | Optional hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "searchQueries": ["AI agents tutorial", "n8n automation"],
  "videoUrls": ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  "maxVideosPerQuery": 10,
  "maxCommentsPerVideo": 25,
  "country": "US",
  "language": "en"
}
```

---

## 2. Sample JSON Output

```json
{
  "recordType": "video",
  "query": "AI agents tutorial",
  "videoId": "dQw4w9WgXcQ",
  "title": "Build Production AI Agents in 15 Minutes",
  "channelName": "AI Builder Lab",
  "channelId": "UCuAXFkgsw1L7xaCfnd5JJOw",
  "channelUrl": "https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw",
  "viewCountText": "142,300 views",
  "publishedTimeText": "2 weeks ago",
  "durationText": "15:24",
  "descriptionSnippet": "Step-by-step walkthrough building MCP tool-calling AI agents.",
  "thumbnailUrl": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  "videoUrl": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "scrapedAt": "2026-12-01T12:00:00.000Z"
}
```

```json
{
  "recordType": "comment",
  "videoId": "dQw4w9WgXcQ",
  "commentId": "UgzX9abc123def456",
  "channelName": "@viewer_handle",
  "authorChannelId": "UC9x0AN7BWHpCDHSm9NiJFJQ",
  "text": "The step-by-step walkthrough at 4:20 saved us hours!",
  "publishedTimeText": "3 days ago",
  "likeCountText": "1.2K",
  "replyCount": 14,
  "videoUrl": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "scrapedAt": "2026-12-01T12:00:02.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: videos with disabled comments or empty searches incur **zero result charges**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `video-scraped` *(Primary)* | **$1.50 / 1,000** | **$1.35 / 1,000** | **$1.20 / 1,000** | **$1.05 / 1,000** | Per verified YouTube search video result returned |
| `comment-scraped` | **$0.50 / 1,000** | **$0.45 / 1,000** | **$0.40 / 1,000** | **$0.35 / 1,000** | Per verified YouTube viewer comment returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "youtube-search-comments": {
      "type": "streamable-http",
      "url": "https://furry-mead--youtube-search-comments-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `search_youtube_and_comments`

---

## 5. FAQ

- **Do I need a Google Cloud or YouTube Data API key?**
  No. The Actor communicates directly with YouTube's public Innertube JSON endpoints with zero quota limits.
- **Can I run only keyword search or only comment extraction?**
  Yes. Pass only `searchQueries` to search videos without fetching comments, or pass only `videoUrls` to pull comments for specific videos.
- **Are video streams downloaded?**
  Never. Only lightweight JSON metadata and comment payloads are fetched, keeping runs fast and memory usage minimal.
