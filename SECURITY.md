# Security

Please [report a security issue privately](https://github.com/ggjkb22/apify-matrix-factory/security/advisories/new). Reports in English or Chinese are welcome. Include the affected component, commit, environment, impact and a minimal example with synthetic data.

Do not post tokens, cookies, personal records, private URLs or raw logs in a public issue or pull request. If a credential has been exposed, revoke or rotate it at the provider.

## Local and cloud configuration

- Keep the workbench on loopback. It can access the Apify CLI login, change local project files and deploy cloud versions.
- Supply secrets through the environment or the CLI. Keep local storage and private configuration out of Git and uploaded Actor directories.
- Review Actor inputs, deployment files and target account before uploading. Configure only the Actions secrets needed for the checks you intend to run.
- Use `main` for testing fixes and include the commit ID in reports.

## 中文反馈

请使用 [GitHub 私密报告](https://github.com/ggjkb22/apify-matrix-factory/security/advisories/new)，注明涉及的模块、提交版本、环境和影响。请用模拟数据说明问题，切勿在公开 Issue 中粘贴令牌、个人信息或完整日志。
