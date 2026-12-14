# Shopify Store Products, Prices & Stock Scraper (Pay-Per-Event + MCP Server)

Extract **full Shopify product catalogs, SKU variants, min/max prices, compare-at discounts, stock availability, tags, descriptions, and high-res product images** in seconds via pure HTTP — **zero headless browser, zero login, and no product-event charge on non-Shopify or empty stores**.

Built for e-commerce competitive pricing intelligence, dropshipping catalog research, inventory monitoring, and AI shopping agents via the built-in **Standby MCP Server (`/mcp`)**.

---

## Why Use Shopify Store Products Scraper & Key Use Cases

- **E-Commerce Price & Discount Monitoring**: Extract full Shopify product catalogs, SKU variants, min/max prices, compare-at discounts, and live stock availability at $0.50 / 1,000 products.
- **DTC Assortment & New-Launch Alerts**: Track specific collections (e.g., `best-sellers`, `new-arrivals`) and detect restocks or price drops in n8n or Make.
- **Product Feed & Merchandising Analytics**: Build clean vendor, tag, and SKU datasets for competitive benchmarking or BI dashboards without headless browsers.
- **AI Shopping & Merchandising Agents (Standby MCP)**: Connect Claude, Cursor, or e-commerce copilots directly to live Shopify store catalogs via `/mcp`.

---

## 1. Input Configuration

Click **Start** right away using the pre-filled store (`https://www.allbirds.com`), or pass any list of Shopify store domains or `/collections/<handle>` URLs:

| Input Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `storeUrls` | `string[]` | `["https://www.allbirds.com"]` | Shopify store domains, full URLs, or `/collections/<handle>` URLs |
| `collectionHandle` | `string` | *(optional)* | Optional collection handle filter (e.g. `"best-sellers"`, `"mens-runners"`) |
| `maxProductsPerStore` | `integer` | `25` | Maximum verified products returned per store (`1`–`2000`) |
| `onlyInStock` | `boolean` | `false` | Return and charge **only** products with at least 1 available SKU variant |
| `maxTotalChargeUsd` | `number` | *(optional)* | Hard USD spend cap; stops cleanly once reached |

### Example Input JSON

```json
{
  "storeUrls": [
    "https://www.allbirds.com",
    "https://www.gymshark.com"
  ],
  "maxProductsPerStore": 50,
  "onlyInStock": true
}
```

---

## 2. Sample JSON Output

```json
{
  "storeDomain": "allbirds.com",
  "productId": "7841290387664",
  "handle": "mens-tree-runners",
  "title": "Men's Tree Runners",
  "vendor": "Allbirds",
  "productType": "Shoes",
  "tags": ["mens", "runners", "lightweight"],
  "priceMin": 98,
  "priceMax": 98,
  "compareAtPriceMax": 110,
  "discountPct": 10.9,
  "inStock": true,
  "availableVariantCount": 8,
  "totalVariantCount": 10,
  "variants": [
    {
      "variantId": "43198201921744",
      "title": "Jet Black / 10",
      "sku": "TR2MJBK100",
      "price": 98,
      "compareAtPrice": 110,
      "available": true
    }
  ],
  "primaryImageUrl": "https://cdn.shopify.com/s/files/1/1104/4168/files/...",
  "imageCount": 6,
  "productUrl": "https://www.allbirds.com/products/mens-tree-runners",
  "descriptionText": "Breathable everyday sneaker made with responsibly sourced eucalyptus tree fiber.",
  "publishedAt": "2026-09-10T16:00:00-07:00",
  "updatedAt": "2026-12-01T12:30:00-08:00",
  "scrapedAt": "2026-12-02T08:20:00.000Z"
}
```

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate `apify-actor-start` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

Protected by `BillingGuard`: non-Shopify domains, password-locked stores, or out-of-stock products skipped by `onlyInStock: true` incur **zero `product-scraped` charges**.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | Trigger Condition |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `product-scraped` *(Primary)* | **$0.50 / 1,000** | **$0.45 / 1,000** | **$0.40 / 1,000** | **$0.35 / 1,000** | Per verified Shopify product catalog record returned |

---

## 4. Connect to Claude, Cursor & n8n (Standby MCP Server)

Add this Actor directly to **Claude Desktop**, **Cursor**, **Windsurf**, or **n8n** via Apify Standby Streamable HTTP MCP:

```json
{
  "mcpServers": {
    "shopify-products": {
      "type": "streamable-http",
      "url": "https://furry-mead--shopify-store-products-scraper.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
```

**Exposed MCP Tool:** `scrape_shopify_store_products`

---

## 5. FAQ

- **What happens if a domain in my list is not a Shopify store?**
  It is cleanly skipped with a warning log and zero `product-scraped` charges.
- **Can I pass a specific collection URL like `https://store.com/collections/sale`?**
  Yes. Both `/collections/<handle>` URLs and the `collectionHandle` input parameter are supported automatically.
- **Does `onlyInStock: true` filter before charging?**
  Yes. Sold-out products are filtered out prior to billing so you only pay for in-stock items.
