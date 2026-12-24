# Contributing

Issues and pull requests are welcome in English or Chinese. For sensitive reports, follow [SECURITY.md](SECURITY.md).

## Set up and verify

Use Node.js 22.12+ or 20.19+ on the 20.x line. From the repository root, run `npm ci` and then `npm run check`. This builds the shared runtime and Actor bundles before type checking and running Vitest. The offline suite does not need an Apify account.

| Change | Where to start |
| --- | --- |
| HTTP, budgets or MCP transport | [Shared runtime](packages/actor-core/src) |
| Source-specific parsing | `actors/<slug>/src/` and [regression tests](tests/actor-regressions.test.ts) |
| Actor parameters and output fields | `actors/<slug>/.actor/` and `src/actor-definition.ts` |
| Workbench and cloud upload | [Web console](tools/web-console) |
| New project template | [Scaffolder](tools/create-actor/src/generator.ts) |

## Add an Actor

1. Run `npm run create-actor -- my-page-titles --event page-read --price 2.5`. Choose a new slug. The `--force` flag overwrites template files in an existing directory.
2. Run `npm install` from the root to register the new workspace in `package-lock.json`.
3. Edit the generated Actor definition. Keep batch validation, MCP arguments, event names, schemas and README examples consistent. Use synthetic fixtures for parser tests.
4. Run `npm run build -w my-page-titles` to rebuild one Actor. Run `npm run check` before opening a pull request.
5. Commit the source, schemas, README, lockfile and rebuilt `dist/main.js`. The standalone Docker build copies this file directly. Source maps stay local. A shared runtime change may require rebuilding all 14 bundles.

## Test a change

Use `npm test -- tests/publish-batch.test.ts` for a focused offline test. Add a regression test when fixing a bug. Keep network calls mocked in the unit suite.

`npm run test:live -- --actor=google-news-rss-scraper` contacts the upstream service with simulated event charges. Omit the filter to run the full live suite. A new scaffold needs an explicit case in [smoke-live.ts](scripts/smoke-live.ts) before it can use this command. Live tests depend on network access and upstream availability.

For filtered networks, set `HTTPS_PROXY` to a trusted proxy if needed. The workbench and live checks can detect local port 7890 and use Google DNS over HTTPS for Fake-IP DNS. Set `ACTOR_PUBLIC_DNS_RESOLVER_URL` to choose your own trusted HTTPS JSON resolver.

## Open a pull request

Explain the observed behavior, the change and the checks you ran. Include sanitized examples for schema changes and a logged-out screenshot for workbench changes. Do not upload local storage, credentials, personal data or raw cloud logs. Cloud deployment and Store publication are unnecessary for contributing.

## 中文速查

欢迎使用中文提交 Issue 和 PR。先运行 `npm ci` 和 `npm run check`。新增项目后用 `npm install` 更新锁文件。提交源码时一并提交重新生成的 `dist/main.js`，保留本地的 source map。修复问题请补充回归测试，说明验证结果。无需部署或上架。敏感信息请通过[私密渠道](SECURITY.md)反馈。
