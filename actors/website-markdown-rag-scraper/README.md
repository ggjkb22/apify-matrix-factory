# Fast Website & Sitemap to LLM Markdown Extractor (+ Standby MCP)

Turn any public webpage or **XML Sitemap** into clean, boilerplate-free **LLM-ready Markdown** in milliseconds — **zero headless browser compute waste, automatic token count estimation, and native Streamable HTTP MCP (`/mcp`)** for RAG pipelines, documentation ingestion, and AI agents.

Strips `<nav>`, `<footer>`, `<aside>`, scripts, cookie banners, and ads while preserving semantic headings (`#`–`######`), fenced code blocks, Markdown tables, lists, blockquotes, and resolved absolute links (including CJK/Chinese content and unquoted HTML5 attributes).

---

## Why Use Website Markdown RAG Scraper & Key Use Cases

- **Clean LLM & RAG Knowledge Ingestion**: Convert documentation sites, blogs, or entire XML sitemaps into boilerplate-free Markdown with preserved fenced/inline code blocks and headings.
- **Token-Budgeted Vector Indexing**: Use built-in multilingual `wordCount`, `estimatedTokens`, and `maxCharsPerPage` caps to feed Pinecone, Qdrant, Supabase, or LangChain cleanly.
- **Zero-Browser Speed & Cost Efficiency**: Fetch and parse pure HTTP pages at $1.50 / 1,000 pages with automatic WAF/soft-block rejection so garbage HTML never pollutes your vector DB.
- **Real-Time Web Reader for AI Agents (Standby MCP)**: Give Claude, Cursor, or autonomous coding agents an instant clean-Markdown URL reader via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled documentation URLs, or feed your own pages or `sitemap.xml` URLs:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `urls` | `string[]` | `["https://docs.apify.com/platform/actors", "https://modelcontextprotocol.io/introduction"]` | Webpage URLs or XML sitemap URLs (`sitemap.xml`) to extract |
| `crawlSitemap` | `boolean` | `false` | Automatically discover and crawl linked URLs from XML sitemaps (supports nested sitemap indexes) |
| `maxPagesPerSite` | `integer` | `10` | Maximum number of pages extracted per input URL / sitemap |
| `maxCharsPerPage` | `integer` | `50000` | Character limit per extracted Markdown document to protect LLM context budgets |
| `includeLinks` | `boolean` | `true` | Preserve resolved absolute Markdown hyperlinks (`[text](https://...)`) in output |
| `maxTotalChargeUsd` | `number` | *(optional)* | Optional hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "urls": [
    "https://docs.apify.com/platform/actors",
    "https://modelcontextprotocol.io/introduction"
  ],
  "crawlSitemap": false,
  "maxPagesPerSite": 10,
  "maxCharsPerPage": 50000,
  "includeLinks": true
}
```

---

## 2. Sample JSON Output

```json
{
  "url": "https://modelcontextprotocol.io/introduction",
  "canonicalUrl": "https://modelcontextprotocol.io/introduction",
  "domain": "modelcontextprotocol.io",
  "title": "Introduction - Model Context Protocol",
  "metaDescription": "Get started with the Model Context Protocol (MCP).",
  "author": null,
  "publishedAt": null,
  "ogImage": null,
  "language": "en",
  "headings": ["Introduction", "Why MCP?", "General architecture"],
  "wordCount": 642,
  "estimatedTokens": 856,
  "markdown": "# Introduction\n\nMCP is an open protocol that standardizes how applications provide context to LLMs...",
  "links": ["https://modelcontextprotocol.io/quickstart"],
  "httpStatus": 200,
  "scrapedAt": "2026-12-01T10:20:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: HTTP 4xx/5xx failures, empty pages, or unreadable binaries incur **zero page events**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `page-extracted` *(Primary)* | **$1.50 / 1,000** | **$1.35 / 1,000** | **$1.20 / 1,000** | **$1.05 / 1,000** | Per verified clean Markdown page returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "website-markdown-rag": {
      "type": "streamable-http",
      "url": "https://furry-mead--website-markdown-rag-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `fetch_webpage_markdown`

---

## 5. FAQ

- **How is this faster and cheaper than headless-browser crawlers?**
  It uses pure-HTTP fetching with streaming response size guards and semantic HTML-to-Markdown parsing, completing most pages in under 1 second without spinning up Chromium.
- **Does it handle nested XML sitemaps?**
  Yes. Passing a `<sitemapindex>` URL with `crawlSitemap: true` automatically expands child sitemaps up to `maxPagesPerSite`.
- **Does it work with non-English / Chinese documentation sites?**
  Yes. Both word/character counting and token estimation (`estimatedTokens`) accurately account for CJK and Latin scripts.
