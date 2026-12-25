# Changelog

## Unreleased

### Fixed

- The optional GitHub Actions cloud canary retries interrupted HTTP/2 status and dataset reads once over HTTP/1.1. It never retries run creation. Alerts now distinguish missing dataset IDs, failed reads, invalid responses and empty datasets. Actor inputs, outputs and billing are unchanged. No migration is required.
