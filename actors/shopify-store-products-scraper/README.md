# Shopify Store Products, Prices & Stock Scraper (Pay-Per-Event + MCP Server)

Extract **full Shopify product catalogs, SKU variants, min/max prices, compare-at discounts, stock availability, tags, and high-res product images** in seconds — **zero headless browser, zero login, and no product-event charge on non-Shopify or empty stores**. Includes built-in **Standby MCP Server (`/mcp`)** for dropshipping research, price-monitoring automations, and AI shopping agents.

---

## 1. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `product-scraped` *(Primary)* | **$2.50 / 1,000** | **$2.25 / 1,000** | **$2.00 / 1,000** | **$1.75 / 1,000** | Per verified Shopify product returned |

---

## 2. Connect to Claude / Cursor / n8n via Standby MCP

```json
{
  "mcpServers": {
    "shopify-products": {
      "type": "streamable-http",
      "url": "https://<YOUR-APIFY-USERNAME>--shopify-store-products-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `scrape_shopify_store_products`
