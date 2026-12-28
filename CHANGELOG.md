# Changelog

## Unreleased

### Fixed

- The Shopify scraper now ignores malformed variant prices when calculating price ranges and discounts. A boolean `false` no longer produces a false 100% discount. Zero prices remain valid, and a 20.05% discount now rounds to 20.1%. Output fields and billing are unchanged. No migration is required.
- The YouTube transcript extractor now reports `UPSTREAM_ERROR` when player requests fail without returning a playability status or a block signal. These skips remain free. Consumers filtering `PRIVATE_OR_UNAVAILABLE` should handle temporary upstream failures separately.
- Failed cloud checks can now show the YouTube skip code or Shopify catalog HTTP error from the run summary. Raw summaries stay out of Actions logs. No configuration or billing changes are required.
- The direct and optional cloud Shopify checks now use the Dawn demo catalog after Allbirds rate-limited the daily check. Both checks verify that the sample includes a variant ID and price. Actor defaults, billing and retry limits are unchanged. No migration is required.
- The optional GitHub Actions cloud canary retries interrupted HTTP/2 status and dataset reads once over HTTP/1.1. It never retries run creation. Alerts now distinguish missing dataset IDs, failed reads, invalid responses and empty datasets. Actor inputs, outputs and billing are unchanged. No migration is required.
