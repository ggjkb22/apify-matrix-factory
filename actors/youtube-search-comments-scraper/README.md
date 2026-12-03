# YouTube Search & Comments Scraper (Fast Pure-HTTP Innertube + MCP)

Search YouTube videos by keyword and extract paginated viewer comments (authors, comment text, likes, reply counts, publish dates) via **pure HTTP Innertube API** — zero headless browser, zero YouTube API key quotas, built-in Standby MCP Server (`/mcp`).

## Key Features
- **Keyword Video Discovery**: Returns structured video IDs, titles, channel names/URLs, view counts, durations, thumbnails, and publish times.
- **Paginated Comment Mining**: Pulls top-level viewer comments for sentiment analysis, product research, and audience pain-point discovery.
- **Pay-Per-Event Pricing**: `$1.50 / 1,000` videos (`video-scraped`) & `$0.50 / 1,000` comments (`comment-scraped`), with automatic Bronze/Silver/Gold discounts.
- **Standby MCP Tool**: `search_youtube_and_comments` ready for Claude, Cursor, and AI workflows.

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
