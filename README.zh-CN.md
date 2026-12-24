# Apify Matrix Factory

[![CI](https://github.com/ggjkb22/apify-matrix-factory/actions/workflows/daily-canary.yml/badge.svg?branch=main&event=push)](https://github.com/ggjkb22/apify-matrix-factory/actions/workflows/daily-canary.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-167047.svg)](LICENSE)

[English](README.md) · **简体中文** · [贡献指南](CONTRIBUTING.md) · [安全问题反馈](SECURITY.md)

同一个数据采集项目可以按批次执行，也可以通过 MCP 提供给 AI 客户端调用。仓库内有 14 个用 TypeScript 编写的 Apify Actor、一套中文工作台和一个新项目生成器。

每个 Actor 的 `src/actor-definition.ts` 定义输入、批处理逻辑、MCP 工具和计费事件。[共享核心库](packages/actor-core/src) 负责 HTTP 请求、计费前的结果校验和按事件计费（PPE）的预算控制。构建时，核心库会打包到每个 Actor 的 `dist/main.js` 中。

## 在本机启动 MCP 服务

准备 Node.js 22.12 以上版本或 20.19 及以上的 20.x 版本，以及 npm。以下步骤无需登录 Apify。

```sh
git clone https://github.com/ggjkb22/apify-matrix-factory.git
cd apify-matrix-factory
npm ci
npm run check
npm run start:standby -w google-news-rss-scraper
```

`npm run check` 会构建全部项目，检查 TypeScript 类型并运行离线测试。保持最后一个命令运行，打开[健康检查页面](http://127.0.0.1:8080/health)。正常情况下，页面会返回 `"status": "ok"`，工具列表中包含 `search_google_news`。

在 MCP 客户端中选择 **Streamable HTTP**，填入 `http://127.0.0.1:8080/mcp`。用以下参数调用 `search_google_news`，即可向 Google News 请求最近一周的新闻，最多返回三条。

```json
{ "query": "renewable energy", "country": "US", "timeWindow": "7d", "maxArticles": 3 }
```

按 Ctrl+C 停止服务。端口被占用时，可以设置环境变量 `ACTOR_STANDBY_PORT` 后再启动。

## 批量采集并查看结果

批处理支持多个关键词。将以下 JSON 保存为 `actors/google-news-rss-scraper/storage/key_value_stores/default/INPUT.json`，目录不存在时请先创建。

```json
{ "queries": ["renewable energy"], "country": "US", "timeWindow": "7d", "maxArticlesPerQuery": 3 }
```

在仓库根目录运行 `npm start -w google-news-rss-scraper`。默认情况下，结果保存在该 Actor 目录下的 `storage/datasets/default/`，运行统计保存在 `storage/key_value_stores/default/RUN_SUMMARY.json`。本地运行会模拟事件计费，第三方服务和自备代理可能产生费用。

## Actor 目录

点击项目名可查看输入、输出和 MCP 示例。各项目文档中的云端地址指向原部署，自己部署时请替换成自己的服务地址。

| Actor | 输出内容 |
| --- | --- |
| [Apple App Store](actors/apple-app-store-scraper/README.md) | 应用信息和用户评论 |
| [Google Play](actors/google-play-store-scraper/README.md) | 安卓应用和用户评论 |
| [Google News](actors/google-news-rss-scraper/README.md) | 按关键词、国家和时间筛选的新闻 |
| [Google Autocomplete](actors/google-autocomplete-scraper/README.md) | 搜索建议和长尾词 |
| [Google Ads](actors/google-ads-transparency-scraper/README.md) | 广告素材和广告主信息 |
| [LinkedIn Ads](actors/linkedin-ad-library-scraper/README.md) | 广告资料库记录 |
| [Shopify](actors/shopify-store-products-scraper/README.md) | 商品、规格、价格和库存状态 |
| [YouTube transcripts](actors/youtube-transcript-extractor/README.md) | 视频字幕 |
| [YouTube channels](actors/youtube-channel-videos-scraper/README.md) | 频道信息、视频和 Shorts |
| [YouTube search](actors/youtube-search-comments-scraper/README.md) | 视频搜索结果和评论 |
| [Job boards](actors/ats-tech-jobs-scraper/README.md) | Greenhouse、Lever 和 Ashby 职位 |
| [Website Markdown](actors/website-markdown-rag-scraper/README.md) | 网页正文、Markdown 和估算的 token 数 |
| [Website contacts](actors/website-contact-email-scraper/README.md) | 公开的企业联系方式及社交链接 |
| [Email checks](actors/email-verifier-validator/README.md) | 邮箱格式和域名 DNS 检查，无法确认收件箱是否存在 |

## 本地工作台与开发命令

运行 `npm run web`，访问 [http://127.0.0.1:3300](http://127.0.0.1:3300)。工作台支持查看项目、实网调试、生成代码和部署到 Apify。它会尝试恢复本机保存的登录状态，仅限本机使用。

![未登录的中文工作台，显示项目列表、构建状态和部署选项](assets/workbench.png)

| 操作 | 在仓库根目录执行 |
| --- | --- |
| 生成项目骨架 | `npm run create-actor -- my-page-titles --event page-read --price 2.5` |
| 单独构建 | `npm run build -w google-news-rss-scraper` |
| 单个项目实网验证 | `npm run test:live -- --actor=google-news-rss-scraper` |
| 查询 Apify 商店 | `npm run radar -- niche "job boards"` |

生成器中的 `--price` 表示每 **1,000 次事件**的美元价格。新增项目后执行 `npm install` 并提交更新后的锁文件。开发流程见[贡献指南](CONTRIBUTING.md)。

## 云端部署和公开发布

上传前请核对目标账号、示例数据和计费配置。工作台上传会创建或更新云端版本并启动构建。公开上架需要另行操作。

- 云端操作可使用环境变量 `APIFY_TOKEN`、`APIFY_API_TOKEN` 或 Apify CLI 保存的登录信息。请勿将凭证提交到仓库。
- `npm run publish:dry-run` 对当前账号下[第二批](scripts/publish-batch-2.ts)和[第三批](scripts/publish-batch-3.ts)清单中的 9 个云端 Actor 进行只读预检。
- **`npm run publish:remaining` 会将这两批中符合条件的私有 Actor 公开。** 运行前请核对清单，并将 `APIFY_USERNAME` 设置为当前登录用户名。后续项目失败时，已公开的项目会保持公开。

[GitHub Actions](.github/workflows/daily-canary.yml) 在推送到 `main` 或提交 PR 时运行离线检查。定时和手动运行还会访问外部数据源。若同时配置 `APIFY_API_TOKEN` 和 `APIFY_USERNAME` 两个 Actions 密钥，定时任务会发起**可能产生费用的云端运行**，每个 Actor 每次请求的费用上限为 0.01 美元。手动运行时需要主动选择云端检查。

请仅访问有权使用的数据源，遵守网站条款、频率限制和隐私要求。外部站点可能变更接口或限制访问，工作台中的成本和收益估算取决于实际配置。

## 许可证

[MIT](LICENSE) © 2026 ggjkb22。第三方服务、数据和商标遵循各自的使用条款。
