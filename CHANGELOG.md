# Changelog

## Unreleased

### Fixed

- The direct and optional cloud Shopify checks now use the Dawn demo catalog after Allbirds rate-limited the daily check. Both checks verify that the sample includes a variant ID and price. Actor defaults, billing and retry limits are unchanged. No migration is required.
- The optional GitHub Actions cloud canary retries interrupted HTTP/2 status and dataset reads once over HTTP/1.1. It never retries run creation. Alerts now distinguish missing dataset IDs, failed reads, invalid responses and empty datasets. Actor inputs, outputs and billing are unchanged. No migration is required.
