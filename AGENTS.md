## 仓库速览

- **项目**：Velo — 基于 Vue 3 + Tauri 2 + ProseMirror 的本地 Markdown 编辑器
- **主分支**：`master` ｜ **目录入口**：`src/`、`src-tauri/`
- **按需文档路由**（改动对应领域前先读）：
  - [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — 架构入口与全模块路由（`docs/architecture/*.md`）
  - [`docs/architecture/styles.md`](./docs/architecture/styles.md) — 样式分工、现代原生 CSS 约束、CSS 变量与暗色模式
  - [`docs/architecture/testing.md`](./docs/architecture/testing.md) — 测试规约、Tauri mock 边界与反过度测试原则
  - [`docs/ROADMAP.md`](./docs/ROADMAP.md) — 迭代计划与调研文档入口（`docs/research/*.md`）
  - [`docs/DECISIONS.md`](./docs/DECISIONS.md) — 重大架构决策 ADR ｜ [`docs/RELEASE_NOTES.md`](./docs/RELEASE_NOTES.md) — 用户版本日志
- **版本发布流程**：低频流程已收口至 [`.agents/skills/release/SKILL.md`](./.agents/skills/release/SKILL.md)（发版 / 整理 release PR 时按需读取或唤起 `release` skill）。

## 编码铁律

- **最小精确改动**：不顺手重构无关代码。
- **修 bug 先读红线**：先查对应架构模块的「红线 / 关键取舍」，很多看似 bug 的行为是有意设计（如 mermaid 走 widget、echo 哨兵、写盘前推进 `lastSavedContent`）。
- **克制注释**：只在「非显然的设计取舍」处写注释，不解释代码本身在做什么。
- **类型与测试**：TypeScript strict 模式；开发中只跑改动相关的测试文件，不主动跑全量测试或 `type-check`（commit 前建议跑 `npm run type-check && npm run test`）。
- **样式红线（Sass 只减不增）**：
  - 严禁新增 `.scss` / `.sass` 文件、`<style lang="scss">` 块或任何 Sass 专属语法（`$变量` / `@mixin` / `@extend` / Sass 颜色函数）。
  - 改动样式前必读 [`docs/architecture/styles.md`](./docs/architecture/styles.md)。
  - 涉及样式变动后跑 `npm run lint:sass` 与 `npm run lint:design-tokens`。
- **新增 Markdown 语法**：按 [`docs/architecture/editor.md`](./docs/architecture/editor.md)「新增语法支持 checklist」逐层核对。

## 文档同步触发条件

> **改动任何文档前，先读该文件头部的「维护规范」**；任务完成后未同步对应架构文档视为未完成。

| 变动范围 | 同步目标 |
| --- | --- |
| ProseMirror 插件 / NodeView / `allPlugins` 顺序 / schema / `markdownIO` | `docs/architecture/editor.md`（影响导出时同步 `export.md`） |
| `documentStore` 核心数据流、同步语义、新增 / 删除 / 重命名模块 | `docs/ARCHITECTURE.md` |
| FileTree / 搜索 / 导出 / Tauri / 样式 / 图标 / 文档 IO 等模块级改动 | 对应 `docs/architecture/<module>.md` |
| 非显然 bug 的踩坑沉淀 | 对应模块文档的「红线 / 关键取舍」 |
| 新增 / 删除测试文件、改动测试基建或测试规约（纯加用例不触发） | `docs/architecture/testing.md` |
| ROADMAP 条目全部交付 / 复杂功能开发前写调研 | `docs/ROADMAP.md` / `docs/research/<feature>.md` |

## Commit 格式

```text
<type>(<scope>): <lowercase imperative English summary>

- English bullet 1
- English bullet 2
```

- `type`：`feat` / `fix` / `perf` / `revert` / `docs` / `style` / `refactor` / `chore` / `test` / `build` / `ci`
- `scope`：模块名（如 `editor` / `sidebar` / `tauri` / `markdownIO` / `testing`）
- 可选 footer：`BREAKING CHANGE: <说明>`、`Closes #x`、`Deps: xxx@yyy`（依赖变更时）
