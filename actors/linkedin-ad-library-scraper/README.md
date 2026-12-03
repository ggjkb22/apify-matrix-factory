# LinkedIn Ad Library B2B Ads Scraper (No Cookies + Standby MCP)

Extract B2B competitor ads directly from **LinkedIn Ad Library** with zero LinkedIn login cookies, zero browser overhead, and native **Streamable HTTP MCP (`/mcp`)** for marketing & sales intelligence agents.

## Key Features
- **Search by Advertiser or Keyword**: Pull active B2B ad creatives for any SaaS/enterprise brand (`accountOwner`) or topic keyword (`keyword`).
- **Country & Time Window Filters**: Filter by 2-letter ISO country code (`US`, `GB`, `DE`, `ALL`) and recency window (`last-30-days`, `current-year`, `last-year`, `all-time`).
- **Optional Deep Detail Enrichment**: Enable `enrichDetails` to fetch `/ad-library/detail/<id>` for full untruncated copy, ad format classification, paid-for-by disclosures, and impressions ranges.
- **Native Standby MCP Server (`/mcp`)**: Call `search_linkedin_ad_library` live from Claude, Cursor, or n8n.

## Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
- `ad-scraped`: **$0.002 / ad creative** ($2.00 / 1,000 ads; no ad event when zero ads match).
