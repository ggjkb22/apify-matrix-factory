# Greenhouse, Lever & Ashby Tech Jobs Scraper (Official JSON + MCP)

Extract real-time job openings directly from **Greenhouse, Lever, and Ashby** public company career boards (covering thousands of top tech & AI companies including OpenAI, Anthropic, Stripe, Figma, Databricks, Spotify, and more) via **100% official public JSON APIs** — zero proxies, zero HTML breakage, built-in Standby MCP Server (`/mcp`).

## Key Features
- **3 Major ATS Platforms in One Actor**: Accepts `greenhouse:anthropic`, `lever:spotify`, `ashby:openai`, full career board URLs, or bare company slugs with automatic ATS detection.
- **Precision Filtering**: Filter by job title/department keyword, location, or `remoteOnly: true`.
- **Pay-Per-Event Pricing**: `$1.80 / 1,000` active jobs (`job-scraped`), down to `$1.26 / 1,000` on GOLD tier. Empty boards incur no job event.
- **Built-In Standby MCP Server (`/mcp`)**: Tool `search_ats_tech_jobs` ready for AI recruiting, job search, and B2B hiring-signal agents.

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
