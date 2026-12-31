# Changesets

每个需要发版的改动在 PR 里运行 `pnpm changeset`，选择受影响的包、bump 类型并填写说明。
合并到 `main` 后由 Changesets action 生成 Version Packages PR；合并该 PR 后才真正发版。

- 包之间独立版本；内部依赖用 `workspace:^`，发布后为 `^x.y.z`。
- 被内联或被 CLI 聚合的包，其容器包由 `scripts/version-packages.mjs` 在 version 阶段自动补 patch changeset（见 `scripts/lib/release-graph.mjs` 的依赖图元数据）。
- 私有包（`ginkgo-browser`、`app-general`）也会推进版本；它们由 Changesets 版本化，但不发布到 npm。
- 不要手工运行 `changeset tag`/`git-tag` 作为发布标记：发布 tag 由 `scripts/publish-packages.mjs` 在成功发布后创建。
- 具体发布流程与命令见 `docs/package-publishing.md` 与 `docs/package-independent-versioning-plan.md`。
