# Bulk Email Verifier & MX/SPF/DMARC Validator (+ Standby MCP)

Validate and clean B2B cold-email lists at **$0.80 / 1,000 emails** with zero browser overhead and built-in **Streamable HTTP MCP (`/mcp`)** for AI SDRs & automation pipelines.

## Key Features
- **Live DNS-over-HTTPS Verification**: Queries real MX, SPF (`v=spf1`), and DMARC (`v=DMARC1`) records with automatic domain caching and Google/Cloudflare DoH redundancy.
- **Mail Provider Fingerprinting**: Identifies Google Workspace, Microsoft 365, Proton Mail, Zoho, Amazon SES, Mimecast, Proofpoint, Cloudflare Email Routing, and more.
- **Bounce & Trap Protection**: Flags disposable/burner domains, role accounts (`info@`, `noreply@`), free webmail providers, and common domain typos (`gmial.com` -> `gmail.com`).
- **Bulk CSV / Paste Support**: Paste raw CSV rows or spreadsheet columns directly into `bulkEmailsText` — automatically extracted and deduplicated so duplicates are never double-charged.
- **Native Standby MCP Server (`/mcp`)**: Call `verify_emails` directly from Claude, Cursor, Windsurf, or n8n.

## Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.
- `email-verified`: **$0.0008 / email** ($0.80 per 1,000 unique verified emails; automatic Bronze/Silver/Gold tier discounts).
