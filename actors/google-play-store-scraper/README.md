# Google Play Store & Customer Reviews Scraper (Android ASO + MCP)

Extract Android app metadata, install counts, star ratings, ASO keyword search rankings, and **paginated 1–5 star customer reviews with developer replies** from Google Play Store via pure HTTP (`batchexecute` RPC) — no headless browser required.

## Key Features
- **Deep Cursor Pagination**: Pull up to 2,000 customer reviews per app sorted by newest or most relevant.
- **Competitor Pain-Point Mining**: Set `maxRating: 3` to isolate 1–3 star user complaints and feature requests for product research.
- **Global Storefront Support**: Query any Google Play country (`US`, `GB`, `DE`, `JP`, `BR`, `IN`...) and language (`en`, `es`, `de`, `ja`...).
- **Pay-Per-Event Pricing**: `$0.50 / 1,000` reviews (`review-scraped`) & `$2.50 / 1,000` app profiles (`app-scraped`), with automatic Bronze/Silver/Gold discounts.
- **Built-In Standby MCP Server (`/mcp`)**: Tool `scrape_google_play_and_reviews` ready for Claude, Cursor, and AI research agents.

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
