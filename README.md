# Apify Matrix Factory

[![CI](https://github.com/ggjkb22/apify-matrix-factory/actions/workflows/daily-canary.yml/badge.svg?branch=main&event=push)](https://github.com/ggjkb22/apify-matrix-factory/actions/workflows/daily-canary.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-167047.svg)](LICENSE)

**English** · [简体中文](README.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Run a data extractor as a batch job or expose it to an AI client through the Model Context Protocol (MCP). This TypeScript monorepo includes [14 Apify Actors](#actor-catalog), a local workbench and a generator for new Actors.

Each Actor defines its inputs, batch handler, MCP tools and billable events in `src/actor-definition.ts`. The [shared runtime](packages/actor-core/src) handles HTTP requests, validates records before charging and tracks pay-per-event (PPE) budgets. Each build bundles the runtime into the Actor's own `dist/main.js`.

## Try a local MCP server

Use Node.js 22.12+ or 20.19+ on the 20.x line, with npm. No Apify account is needed for these steps.

```sh
git clone https://github.com/ggjkb22/apify-matrix-factory.git
cd apify-matrix-factory
npm ci
npm run check
npm run start:standby -w google-news-rss-scraper
```

`npm run check` builds all workspaces, checks types and runs the offline tests. Leave the server running and open [the health endpoint](http://127.0.0.1:8080/health). Look for `"status": "ok"` and `search_google_news` in the tool list.

Connect an MCP client using **Streamable HTTP** at `http://127.0.0.1:8080/mcp`. To retrieve up to three recent headlines, call `search_google_news` with these arguments. The tool contacts Google News.

```json
{ "query": "renewable energy", "country": "US", "timeWindow": "7d", "maxArticles": 3 }
```

Press Ctrl+C to stop. Set `ACTOR_STANDBY_PORT` to choose a different port.

## Run a batch

Save this JSON as `actors/google-news-rss-scraper/storage/key_value_stores/default/INPUT.json`. Create the parent directories if needed. Batch input accepts a list of queries.

```json
{ "queries": ["renewable energy"], "country": "US", "timeWindow": "7d", "maxArticlesPerQuery": 3 }
```

Run `npm start -w google-news-rss-scraper` from the repository root. With default local storage, look under the Actor's `storage/datasets/default/` for records and `storage/key_value_stores/default/RUN_SUMMARY.json` for run metrics. Local runs simulate event charges. External services and configured proxies may have their own costs.

## Actor catalog

Each link opens the Actor's input, output and MCP examples. Hosted URLs in those examples belong to the original deployment. Replace them with your own endpoint when self-hosting.

| Actor | Output |
| --- | --- |
| [Apple App Store](actors/apple-app-store-scraper/README.md) | App metadata and reviews |
| [Google Play](actors/google-play-store-scraper/README.md) | Android apps and reviews |
| [Google News](actors/google-news-rss-scraper/README.md) | Headlines by query, country and time window |
| [Google Autocomplete](actors/google-autocomplete-scraper/README.md) | Search suggestions |
| [Google Ads](actors/google-ads-transparency-scraper/README.md) | Ad creatives and advertiser details |
| [LinkedIn Ads](actors/linkedin-ad-library-scraper/README.md) | Ad library results |
| [Shopify](actors/shopify-store-products-scraper/README.md) | Products, variants, prices and availability |
| [YouTube transcripts](actors/youtube-transcript-extractor/README.md) | Available video captions |
| [YouTube channels](actors/youtube-channel-videos-scraper/README.md) | Channel profiles, videos and Shorts |
| [YouTube search](actors/youtube-search-comments-scraper/README.md) | Video search results and comments |
| [Job boards](actors/ats-tech-jobs-scraper/README.md) | Greenhouse, Lever and Ashby listings |
| [Website Markdown](actors/website-markdown-rag-scraper/README.md) | Page content in Markdown and token estimates |
| [Website contacts](actors/website-contact-email-scraper/README.md) | Public business contacts and social links |
| [Email checks](actors/email-verifier-validator/README.md) | Syntax and domain DNS checks, without mailbox confirmation |

## Develop and deploy

Run `npm run web` and open [the workbench](http://127.0.0.1:3300). The Chinese-language UI lists local Actors, shows build status and offers live debugging, scaffolding and optional cloud deployment. It can restore a saved Apify login. Keep it on loopback.

![Local workbench showing the Actor list, build status and deployment controls](assets/workbench.png)

| Task | Command from the repository root |
| --- | --- |
| Generate a starter Actor | `npm run create-actor -- my-page-titles --event page-read --price 2.5` |
| Rebuild one Actor | `npm run build -w google-news-rss-scraper` |
| Run one live check | `npm run test:live -- --actor=google-news-rss-scraper` |
| Search the Apify Store | `npm run radar -- niche "job boards"` |

The generator's price is in USD per **1,000 events**. After adding a workspace, run `npm install` and commit the updated lockfile. See [Contributing](CONTRIBUTING.md) for the build and test workflow.

### Cloud operations

Review the target account, example data and pricing before deploying. The workbench can create or update a cloud version and start a build. Publishing a listing is a separate operation.

- For cloud access, set `APIFY_TOKEN` in the process environment or use your saved Apify CLI login. The tools also accept `APIFY_API_TOKEN`. Keep credentials out of the repository.
- `npm run publish:dry-run` checks nine existing cloud Actors in [batch 2](scripts/publish-batch-2.ts) and [batch 3](scripts/publish-batch-3.ts) under the signed-in account. It makes no visibility changes.
- **`npm run publish:remaining` makes eligible private Actors in those batches public.** It requires `APIFY_USERNAME` to match the authenticated owner. Review the target lists first. Publication can partially succeed if a later Actor fails.

The [workflow](.github/workflows/daily-canary.yml) runs offline checks on pushes to `main` and pull requests. Scheduled and manual runs also contact live data sources. Scheduled runs can start **billable cloud runs** when both `APIFY_API_TOKEN` and `APIFY_USERNAME` are configured as GitHub Actions secrets. Manual runs require the cloud option to be selected. The requested cap is $0.01 per Actor run.

Use data sources you have permission to access. Respect site terms, rate limits and privacy obligations. Third-party sites can change or restrict access. Estimates in the workbench depend on your configuration.

## License

[MIT](LICENSE) © 2026 ggjkb22. The license covers the project code. Third-party services, data and trademarks remain subject to their own terms.
