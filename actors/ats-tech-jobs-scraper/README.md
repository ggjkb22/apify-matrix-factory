# Greenhouse, Lever & Ashby Tech Jobs Scraper (Official JSON + MCP)

Extract real-time job openings directly from **Greenhouse, Lever, and Ashby** public company career boards (covering thousands of leading tech & AI companies including OpenAI, Anthropic, Stripe, Figma, Databricks, Spotify, and more) via **100% official public JSON APIs** — **zero proxies, zero HTML fragility, and no result event for empty boards**.

Built for recruiting intelligence, B2B buying-signal tracking (e.g., spotting companies hiring specific tech stacks), job aggregators, and AI agents via the built-in **Standby MCP Server (`/mcp`)**.

---

## Why Use ATS Tech Jobs Scraper & Key Use Cases

- **Recruiting & Executive Search Intelligence**: Pull structured live engineering, AI, and GTM openings directly from Greenhouse, Lever, and Ashby JSON APIs with zero anti-bot friction.
- **Competitor Roadmap & Hiring Signals**: Track which departments, locations, and remote roles fast-growing tech companies are scaling week over week.
- **B2B Sales Intent Triggers**: Enrich CRM accounts in n8n or Make when target companies open security, data, or RevOps roles with published salary ranges.
- **Real-Time AI Recruiting Assistants (Standby MCP)**: Connect Claude or custom job-matching agents via `/mcp` to filter live tech openings by keyword, location, and remote status.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled boards (`greenhouse:anthropic`, `lever:spotify`), or enter your own target companies:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `boards` | `string[]` | `["greenhouse:anthropic", "lever:spotify"]` | Board identifiers (`greenhouse:<slug>`, `lever:<slug>`, `ashby:<slug>`), full career board URLs, or bare company slugs (auto-detected) |
| `keywordFilter` | `string` | *(optional)* | Case-insensitive filter matched against job title and department (e.g. `"engineer"`, `"sales"`, `"AI"`) |
| `locationFilter` | `string` | *(optional)* | Filter jobs by city, state, or country substring (e.g. `"San Francisco"`, `"London"`) |
| `remoteOnly` | `boolean` | `false` | Return only remote-eligible job openings |
| `maxJobsPerBoard` | `integer` | `15` | Maximum active openings returned per company board |
| `maxTotalChargeUsd` | `number` | *(optional)* | Optional hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "boards": [
    "greenhouse:anthropic",
    "lever:spotify",
    "ashby:openai"
  ],
  "keywordFilter": "engineer",
  "remoteOnly": false,
  "maxJobsPerBoard": 20
}
```

---

## 2. Sample JSON Output

```json
{
  "atsProvider": "greenhouse",
  "companySlug": "anthropic",
  "jobId": "4412345008",
  "title": "Software Engineer, Inference",
  "department": "Engineering",
  "team": null,
  "location": "San Francisco, CA",
  "isRemote": false,
  "employmentType": "Full-time",
  "compensationSummary": "$260,000 - $350,000 USD",
  "applyUrl": "https://boards.greenhouse.io/anthropic/jobs/4412345008",
  "updatedAt": "2026-12-01T18:30:00.000Z",
  "scrapedAt": "2026-12-01T18:35:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: empty boards or queries returning zero matching roles incur **zero job events**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `job-scraped` *(Primary)* | **$1.80 / 1,000** | **$1.62 / 1,000** | **$1.44 / 1,000** | **$1.26 / 1,000** | Per verified active tech job posting returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "ats-tech-jobs": {
      "type": "streamable-http",
      "url": "https://furry-mead--ats-tech-jobs-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `search_ats_tech_jobs`

---

## 5. FAQ

- **What if I don't know whether a company uses Greenhouse, Lever, or Ashby?**
  Pass the bare slug (e.g., `"stripe"` or `"openai"`) or paste their full public jobs board URL — the Actor automatically detects the right ATS provider.
- **Why official JSON APIs instead of scraping LinkedIn/Indeed?**
  Direct ATS APIs return cleaner structured fields (`department`, `applyUrl`, `updatedAt`) with sub-second latency, zero login walls, and near-100% uptime.
- **Does filtering happen before charging?**
  Yes. Roles filtered out by `keywordFilter`, `locationFilter`, or `remoteOnly` are never charged.
