# Fast YouTube Channel Profile, Videos & Shorts Scraper (+ Standby MCP)

Pure-HTTP YouTube **InnerTube JSON** scraper for extracting complete **channel profiles, subscriber counts, descriptions, business contact emails, long-form videos, and YouTube Shorts** — **zero YouTube Data API quota, zero headless browser, and no result event for empty channels**.

Supports `@handles`, full channel URLs, and `UC...` channel IDs with automatic InnerTube continuation pagination. Built-in **Standby MCP Server (`/mcp`)** lets Claude Desktop, Cursor, and creator-scouting agents analyze channels on demand.

---

## Why Use YouTube Channel & Videos Scraper & Key Use Cases

- **Creator Discovery & Influencer Vetting**: Extract channel subscriber counts, descriptions, public business emails, external links, and RSS feeds without YouTube Data API quota limits.
- **Content Strategy & Shorts Benchmarking**: Paginate both long-form Videos and vertical Shorts with view counts, durations, thumbnails, and publish timing.
- **Automated Competitor Upload Tracking**: Schedule recurring n8n or webhook runs to monitor rival channels and spot viral breakout topics early.
- **AI Creator Research Agents (Standby MCP)**: Let Claude or Cursor pull a creator's channel profile and latest videos/Shorts on demand via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled channel (`"@Apify"`), or pass any YouTube `@handle`, channel URL, or `UC...` ID:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `channels` | `string[]` | `["@Apify"]` | YouTube `@handles`, channel URLs (`youtube.com/@handle`), or `UC...` channel IDs |
| `includeChannelProfile` | `boolean` | `true` | Emit a channel metadata record (subscribers, description, business emails, external links) |
| `includeVideos` | `boolean` | `true` | Extract paginated long-form videos from the channel's Videos tab |
| `maxVideosPerChannel` | `integer` | `20` | Maximum long-form videos to collect per channel |
| `includeShorts` | `boolean` | `true` | Extract paginated vertical Shorts from the channel's Shorts tab |
| `maxShortsPerChannel` | `integer` | `15` | Maximum YouTube Shorts to collect per channel |
| `maxTotalChargeUsd` | `number` | *(optional)* | Optional hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "channels": ["@Apify", "https://www.youtube.com/@OpenAI"],
  "includeChannelProfile": true,
  "includeVideos": true,
  "maxVideosPerChannel": 25,
  "includeShorts": true,
  "maxShortsPerChannel": 15
}
```

---

## 2. Sample JSON Output

```json
{
  "recordType": "channel",
  "channelId": "UCd6MoB9NC6uYN2grvUNT-Zg",
  "channelTitle": "Apify",
  "title": "Apify",
  "handle": "@Apify",
  "description": "Tutorials on web scraping, browser automation, and AI agent MCP servers.",
  "subscriberCountText": "18.5K subscribers",
  "videoCountText": "340 videos",
  "avatarUrl": "https://yt3.googleusercontent.com/...",
  "rssUrl": "https://www.youtube.com/feeds/videos.xml?channel_id=UCd6MoB9NC6uYN2grvUNT-Zg",
  "url": "https://www.youtube.com/@Apify",
  "businessEmails": ["hello@apify.com"],
  "externalLinks": ["https://apify.com", "https://docs.apify.com"],
  "keywords": "web scraping ai agents mcp",
  "scrapedAt": "2026-12-01T11:00:00.000Z"
}
```

```json
{
  "recordType": "video",
  "channelId": "UCd6MoB9NC6uYN2grvUNT-Zg",
  "channelTitle": "Apify",
  "handle": "@Apify",
  "videoId": "abc123XYZ89",
  "title": "Build AI Agents with Remote MCP Servers",
  "isShort": false,
  "viewsText": "12K views",
  "viewsCountApprox": 12000,
  "durationText": "11:42",
  "publishedTimeText": "5 days ago",
  "thumbnailUrl": "https://i.ytimg.com/vi/abc123XYZ89/hqdefault.jpg",
  "url": "https://www.youtube.com/watch?v=abc123XYZ89",
  "scrapedAt": "2026-12-01T11:00:01.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: nonexistent channels or empty tabs incur **zero result charges**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `video-scraped` *(Primary)* | **$1.20 / 1,000** | **$1.08 / 1,000** | **$0.96 / 1,000** | **$0.84 / 1,000** | Per verified long-form video or Short returned |
| `channel-scraped` | **$2.50 / 1,000** | **$2.25 / 1,000** | **$2.00 / 1,000** | **$1.75 / 1,000** | Per verified YouTube channel profile returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Connect this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "youtube-channel-videos": {
      "type": "streamable-http",
      "url": "https://furry-mead--youtube-channel-videos-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `scrape_youtube_channel_videos`

---

## 5. FAQ

- **Does this consume YouTube Data API v3 quota?**
  No. It queries YouTube's public InnerTube JSON API directly (`navigation/resolve_url` + `browse`), so no API key is required.
- **Can I extract creator contact emails for influencer outreach?**
  Yes. When `includeChannelProfile: true`, any publicly visible emails listed in the channel bio/description are automatically parsed into `businessEmails`.
- **Does it handle both new YouTube `lockupViewModel` and Shorts layouts?**
  Yes. The parser supports modern `lockupViewModel`, `shortsLockupViewModel`, and legacy `videoRenderer` responses seamlessly.
