# Fast YouTube Channel Profile, Videos & Shorts Scraper (+ Standby MCP)

Pure-HTTP YouTube InnerTube JSON scraper for extracting complete **channel stats, descriptions, business emails/links, long-form videos, and YouTube Shorts** — zero YouTube Data API quota, zero headless browser, and native **Streamable HTTP MCP (`/mcp`)**.

## Key Features
- **Full Channel Intelligence**: Extracts channel ID, handle, subscriber count, total video count, RSS feed, avatar, bio emails, and external links.
- **Videos + Shorts Dual Extraction**: Pulls both long-form videos (with duration, view counts, and relative publish date) and vertical Shorts with automatic InnerTube continuation pagination.
- **Zero Quota & Zero Browser**: Calls YouTube's lightweight InnerTube JSON API directly for sub-second speed and ultra-low bandwidth.
- **Native Standby MCP Server (`/mcp`)**: Exposes `scrape_youtube_channel_videos` for AI content research, creator scouting, and competitor tracking.

## Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
- `video-scraped` (Primary): **$0.0012 / video or Short** ($1.20 / 1,000)
- `channel-scraped`: **$0.0025 / channel profile** ($2.50 / 1,000)
