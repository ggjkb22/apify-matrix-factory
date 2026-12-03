# Fast Website & Sitemap to LLM Markdown Extractor (+ Standby MCP)

Turn any webpage or XML sitemap into clean, boilerplate-free **Markdown for RAG pipelines & AI Agents** in milliseconds — zero headless browser compute waste, automatic token count estimation, and native **Streamable HTTP MCP (`/mcp`)**.

## Key Features
- **Semantic Main-Content Extraction**: Strips `<nav>`, `<footer>`, `<aside>`, scripts, and ads while preserving headings (`#`–`######`), fenced code blocks, tables, lists, blockquotes, and absolute links.
- **XML Sitemap Discovery**: Feed any `sitemap.xml` URL or enable `crawlSitemap` to automatically ingest entire documentation sites for vector databases.
- **LLM Metadata & Token Budgeting**: Returns `title`, `metaDescription`, `canonicalUrl`, `author`, `publishedAt`, `headings`, `wordCount`, and `estimatedTokens` with configurable `maxCharsPerPage`.
- **Native Standby MCP Server (`/mcp`)**: Exposes `fetch_webpage_markdown` so Claude, Cursor, or LangChain agents can read live webpages cleanly.

## Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
- `page-extracted`: **$0.0015 / page** ($1.50 / 1,000 clean Markdown pages; no page event for HTTP 4xx/5xx or empty pages).
