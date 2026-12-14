# Bulk Email Verifier & MX/SPF/DMARC Validator (+ Standby MCP)

Validate, score, and clean B2B cold-email lists at **$0.80 / 1,000 unique emails** via live DNS-over-HTTPS (Google & Cloudflare DoH redundancy) — **zero browser overhead, automatic duplicate removal, and native Streamable HTTP MCP (`/mcp`)** for AI SDRs, CRM enrichment, and lead-gen pipelines.

Every email is checked for **RFC syntax validity, live MX mail-server records, mail provider fingerprinting** (Google Workspace, Microsoft 365, Proton Mail, Zoho, Amazon SES, Mimecast, Proofpoint, Cloudflare Email Routing...), **SPF & DMARC policies, disposable/burner domains, role accounts (`info@`, `noreply@`), free webmail providers, and common typos (`gmial.com` → `gmail.com`)**.

---

## Why Use Bulk Email Verifier & Key Use Cases

- **Cold Outreach Bounce Protection**: Clean CSV lead lists via live Google & Cloudflare DNS-over-HTTPS MX, SPF, and DMARC checks before launching outbound campaigns.
- **Disposable & Role-Inbox Filtering**: Automatically flag throwaway domains (`mailinator.com`, `yopmail.com`, etc.), catch-all risks, and shared role accounts (`info@`, `noreply@`) with 0–100 deliverability scores.
- **Signup Typo Recovery**: Detect high-frequency domain typos (`gmial.com`, `hotmial.com`, `yaho.com`) and return actionable `suggestedFix` values.
- **AI SDR & CRM Enrichment (Standby MCP)**: Validate lead emails in real time inside Claude, Cursor, or n8n workflows at $0.80 / 1,000 unique addresses.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled sample emails, or paste raw CSV/spreadsheet columns directly into `bulkEmailsText`:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `emails` | `string[]` | `["jan@apify.com", "hello@apify.com", "demo@mailinator.com", "contact@gmial.com"]` | Array of email addresses to validate |
| `bulkEmailsText` | `string` | *(optional)* | Paste raw CSV rows, newline lists, or mixed text — emails are automatically extracted and deduplicated |
| `checkSpfDmarc` | `boolean` | `true` | Perform live TXT DNS checks for `v=spf1` and `v=DMARC1` domain policies |
| `onlyDeliverable` | `boolean` | `false` | Return and charge **only** deliverable/valid addresses (skips invalid & disposable traps) |
| `maxTotalChargeUsd` | `number` | *(optional)* | Optional hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "emails": [
    "jan@apify.com",
    "demo@mailinator.com",
    "contact@gmial.com"
  ],
  "bulkEmailsText": "sales@stripe.com, info@notion.so",
  "checkSpfDmarc": true,
  "onlyDeliverable": false
}
```

---

## 2. Sample JSON Output

```json
{
  "email": "jan@apify.com",
  "localPart": "jan",
  "domain": "apify.com",
  "status": "valid",
  "deliverabilityScore": 100,
  "isValidSyntax": true,
  "hasMxRecords": true,
  "mxHosts": ["aspmx.l.google.com", "alt1.aspmx.l.google.com"],
  "mailProvider": "Google Workspace",
  "isDisposable": false,
  "isRoleAccount": false,
  "isFreeProvider": false,
  "hasSpf": true,
  "hasDmarc": true,
  "suggestedFix": null,
  "reason": "Business domain with verified MX records",
  "verifiedAt": "2026-12-01T10:00:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Duplicates across `emails` and `bulkEmailsText` are **deduplicated before billing**, so identical addresses are never double-charged.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `email-verified` *(Primary)* | **$0.80 / 1,000** | **$0.72 / 1,000** | **$0.64 / 1,000** | **$0.56 / 1,000** | Per unique verified email record returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Connect this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "email-verifier": {
      "type": "streamable-http",
      "url": "https://furry-mead--email-verifier-validator.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `verify_emails`

---

## 5. FAQ

- **How are DNS checks performed reliably in the cloud?**
  All MX, SPF, and DMARC lookups use encrypted DNS-over-HTTPS with domain-level caching and automatic failover between Google and Cloudflare resolvers. Transient DNS errors are never misclassified as invalid domains.
- **Will duplicate emails in a pasted CSV be charged twice?**
  No. Inputs are normalized to lowercase and deduplicated before any DNS query or charge occurs.
- **How does `onlyDeliverable: true` work?**
  Invalid syntax, missing MX, and disposable/burner emails are filtered out prior to billing so you only pay for clean, send-ready leads.
