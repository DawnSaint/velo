# Velo Roadmap

> **维护规范**:
>
> - 每条 `- [ ]` 完成后改 `- [x]`，不要删除条目
> - 实现过程中发现原计划无法落地或方案改了 → 用删除线 + `→` 注明实际走法
>
> **调研文档**（`docs/research/`）:
>
> - **如何引用**: 在对应功能条目末尾加 `—— [RESEARCH](./research/xxx.md)` 链接，ROADMAP 是调研文档的唯一入口
> - **文件命名**: `docs/research/<feature-name>.md`，一个功能一篇，不设总索引文件
> - **写什么**: 候选方案对比、第三方依赖评估、与现有架构的结合点、风险点、推荐路线；不写实现步骤（实现后进 architecture docs）

## I18N —— [RESEARCH](./research/i18n.md)

### Phase 0：基础设施搭建与架构红线解耦

- [ ] 创建 `src/i18n/` 核心引擎（`index.ts`、`types.ts`、`detect.ts`、`formatters.ts`）与空骨架词条目录。
- [ ] 更新 `.dependency-cruiser.cjs`，增加 `i18n-no-upper` 规则。
- [ ] 重构 `src/stores/export.ts`（L99 / L220）及 `src/stores/document.ts`，**消除对 `'未命名'` 字符串的业务逻辑依赖**。
- [ ] 接入持久化（`persistence.ts` 新增 `editor.locale`、`editor.ts` 桥接、`public/theme-boot.js` 首帧同步 `html[lang]`）。
- [ ] 在 `GeneralGroup.vue` 增加「语言 / Language」设置项，验证中英热切换链路打通。
- [ ] 搭建 `scripts/lint-i18n.mjs`（含 baseline 模式）并接入 `npm run ci`；在 `src/test/setup.ts` 锁定测试默认语言为 `zh-CN`，补齐 `src/i18n/__tests__/`。

### Phase 1：壳层、设置页、侧栏、通用组件与 Stores

- [ ] 改造 `settings/registry.ts`、`registerGroups.ts`、`SettingsPage.vue`、`SettingsItem.vue`、`useSettingsSearchIndex.ts` 支持响应式标题与语言热更新索引。
- [ ] 完成 4 个设置分组组件（`GeneralGroup` / `AppearanceGroup` / `EditorGroup` / `SystemGroup`）与 `SettingsSearchBox` / `VeloMultiSelect` 词条提取；将 `src/lib/cjkFormatter/types.ts` 的展示文案移出 `src/lib/`。
- [ ] 完成 `App.vue`、通用 UI 组件（`StatusCapsule`、`TabBar`、`TabContextMenu`、`FileMenuButton`、`WelcomeDialog`、`WindowControls`、`ZoomIndicator`、`QuickCommandPanel`、`WorkspaceSearchPanel`、`DiffView`、`ImagePreviewLightbox`、`ExportPanel`、`PdfPreviewPanel`、`ToastContainer`）。
- [ ] 完成 `Sidebar/` 全部 14 个文件词条提取与相对时间本地化。
- [ ] 完成 Pinia Stores（`document`、`export`、`confirm`、`imagePreview`、`versionHistory`）与 Composables（`useCommandPaletteItems`、`useUpdater`、`useWorkspaceSearch`、`useWorkspaceWatch`、`useStaleEntry`、`useZoom`），改造复合 Toast 为占位符分段插值。

### Phase 2：ProseMirror 与 CodeMirror 编辑器内核

- [ ] 在 `transactionMeta.ts` 引入 `LOCALE_CHANGED_META`，在 `EditorInner.vue` 监听 `currentLocale` 派发刷新事务。
- [ ] 改造 `CodeHighlightWidget`、`MermaidDecoration`、`FoldDecoration`、`TocDecoration`、`FrontmatterNodeView`、`MathNodeViews`、`HtmlNodeView`、`imageNodeView`、`imageErrorPlaceholder` 支持语言热更新。
- [ ] 改造 `slashCommands.ts`、`shortcuts/bindings.ts`、`blockDiff.ts`、`imageContextActions.ts`、`mermaidContextActions.ts` 及 5 个编辑器右键菜单组件。
- [ ] 改造共享编辑器组件：`FindReplace.vue`、`TableSizePicker.vue`、`cmMarkdownFold.ts`、`treeDrop.ts`、`SourceModeEditor.vue`。

### Phase 3：导出引擎、跨端（Rust / 壳集成 / NSIS）与示例文档

- [ ] 改造 `src/lib/export/`（`htmlRenderer.ts`、`pdfPreview/*`），将硬编码中文警告与错误转为结构化错误码，由上层翻译展示，保持 `src/lib/` 零上层依赖。
- [ ] 改造 `src-tauri/src/`（`workspace.rs`、`git.rs`、`fonts.rs`）面向用户的返回错误为标准错误码，并在 `src/utils/formatError.ts` 集中翻译。
- [ ] 改造 `src-tauri/src/folder_menu.rs` 与 `linux_menu.rs` 支持按语言写入右键菜单标签，切换语言时自动同步。
- [ ] 改造 `src-tauri/tauri.conf.json` 与 `src-tauri/nsis/installer-hooks.nsh`，新增英文安装器语言与 `LangString` 词条。
- [ ] 拆分 `src/assets/sample.md` 为 `sample.zh-CN.md` 与 `sample.en-US.md` 并按当前语言按需加载。

### Phase 4：走查、CI 收紧与文档同步

- [ ] **全界面英文走查**：在 1280×720 及侧栏最小宽度（200px）下逐页检查截断、换行与按钮溢出（重点：`StatusCapsule`、`SidebarSegmentedNav`、`FindReplace`、`PdfPreviewPanel`、所有右键菜单）。
- [ ] **CI 收紧**：将 `scripts/lint-i18n.mjs` baseline 归零，全量跑通 `npm run ci` 与 `cargo test`。
- [ ] **文档同步（严格遵循 `AGENTS.md`）**：
- 更新 `docs/ARCHITECTURE.md`（目录结构增加 `src/i18n/` 及模块路由）；
- 更新 `docs/architecture/document-io.md`（补充 `velo-settings.json` 的 `locale` 字段与 `theme-boot.js` 首帧语言缓存）、`docs/architecture/tauri.md`（壳集成与 NSIS 双语说明）、`docs/architecture/testing.md`（测试默认语言锁定约定）；
- 发版时将「自研轻量 i18n vs `vue-i18n`」及「ProseMirror Decoration 热更新策略」沉淀为 ADR 写入 `docs/DECISIONS.md`，更新 `docs/RELEASE_NOTES.md`，并按 `AGENTS.md` 规约移除调研文档。


## 样式架构演进：Sass 渐进式出清

**目标**：逐步移除项目中的 Sass 预处理器依赖，全面转向 **现代原生 CSS + CSS 变量（Design Tokens）**，实现编译期与运行时变量体系的单一收口，降低构建复杂度与 AI 辅助编码出错率。

**核心原则**：不“一刀切”批量重构；先止血、再搭安全网、最后按风险等级分批迁移，每阶段均可独立合并与回归验证。

### Phase 0：摸底盘点与增量止血
- [x] 全局盘点 Sass 真实使用范围（`.scss` 文件、`lang="scss"`、`@mixin`/`@include`/`@extend`、`$变量` 及颜色函数）
- [x] 核查受影响的工具链与模块：`vite.config.*`（尤其是 `preprocessorOptions.scss.additionalData`）、`scripts/lint-design-tokens.mjs`、`scripts/extract-theme-palettes.cjs` 以及导出/PDF 预览样式链路
- [x] 在 `AGENTS.md` 与 Lint 规范中明确约定：**所有新增组件与样式文件禁止使用 `lang="scss"`**

### Phase 1：兼容层与校验安全网
- [x] 在 Vite 中启用 Lightning CSS（或等效降级转译配置）并明确目标 WebView 版本，保障旧版 Linux WebKitGTK / macOS WKWebView 对原生 CSS Nesting 与 `color-mix()` 的兼容性
- [x] 升级 `scripts/lint-design-tokens.mjs` 与 `scripts/extract-theme-palettes.cjs`，使其无缝兼容 `.css` 与 `.scss` 文件并同步维护 Token 基线

### Phase 2：剥离 Sass 专属语法（保留编译兜底）
- [x] 将编译期 `$变量` 统一迁移至原生 CSS 变量（`--var`），收口到 Design Tokens 体系并与 `public/theme-boot.js` 保持一致（存量 `$变量` 仅 `_editor-diff.scss` 3 个选择器变量，已展开为原生 `:is(...)`）
- [x] 将 `rgba()`、`darken()`、`lighten()` 等 Sass 颜色函数替换为原生 `color-mix()`（已清零并通过 `lint:sass` 门禁锁定）
- [x] 拆解 `@mixin` 与 `@extend`（复用样式转为公共语义类或 CSS 变量，主题/响应式判断改为 `[data-theme="dark"] &` 或原生媒体查询）（已拆解 `_editor-diff.scss` 全部 3 个 `@mixin` / 6 处 `@include`，并通过 `lint:sass` 门禁锁定）
- [x] 移除 Vite 中 `preprocessorOptions.scss.additionalData` 的全局隐式注入（经核查 `vite.config.ts` 无此注入）

### Phase 3：Vue SFC 分批移除 `lang="scss"`
> 每批独立提交 PR，修正原生 CSS 不支持的 BEM 拼接写法（如 `&-item`），并执行 `lint-design-tokens` 与视觉抽检。

- [x] **第一批（低风险独立小组件）**：`Breadcrumbs`、`ContextMenuShell`、`WindowControls`、`VeloConfirmDialog`、`ToastContainer`、`ZoomIndicator`、`Settings*` 系列组件（均已为原生 `<style scoped>`）
- [x] **第二批（中等复杂度交互面板）**：`TabBar`、`Sidebar/*`（`AssetPanel`、`EditorOutline`、`VersionHistoryPanel` 等）、`QuickCommandPanel`、`WorkspaceSearchPanel`、`ImagePreviewLightbox`、`FindReplace`（移除 `TabBar.vue` 的 `lang="scss"`，其余均已为原生 CSS）
- [x] **第三批（高风险核心大文件）**：`App.vue`、`EditorInner.vue`、`SourceModeEditor.vue`、`FileTree.vue`、`DiffView.vue`、`WysiwygDiffView.vue`、`PdfPreviewPanel.vue`、`ExportPanel.vue`（移除 `FileTree.vue` 的 `lang="scss"`，其余均已为原生 CSS；`lint:sass` Vue 白名单已清零锁死）
- [x] 针对编辑器 `:deep()` 选择器与 ProseMirror/CodeMirror 样式进行权重核查，重点回归浅色/暗黑主题切换、表格手柄、折叠块、Diff 高亮、KaTeX 公式及 PDF 预览/导出（核查全库 3 处 `:deep()`：`SystemGroup.vue`、`ImagePreviewLightbox.vue`、`PdfPreviewPanel.vue`，确认构建产物中由 Vue scoped + Lightning CSS 展平且权重无漂移）

### Phase 4：全局样式表迁移与层叠治理
- [x] 将剩余全局 `.scss` 样式表逐一转为原生 `.css`（全部 23 个 `.scss` 转为原生 `.css`，其中 CM6 源码模式覆写拆出至 `src/styles/editor-cm.css`；`lint:sass` 白名单已全部清零）
- [x] 引入原生 `@layer`（`theme, tokens, base, components, editor, utilities`），显式管理 Tailwind、ProseMirror、共享组件与业务样式的层叠优先级；CM6 覆写（`editor-cm.css`）刻意保持无层以对抗 CM6 `style-mod` 运行时注入的无层样式

### Phase 5：依赖卸载与文档闭环
- [x] 全库核验已无 `.scss`/`.sass` 文件、`lang="scss"` 属性及 Sass 构建配置
- [x] 从 `package.json` 卸载 `sass`（或 `sass-embedded`），运行 `knip` 清理残留的无用样式文件与依赖
- [x] 更新 `docs/architecture/styles.md`、`AGENTS.md`，并在 `docs/DECISIONS.md` 中记录去 Sass 架构决策


## P3 — 远期方向


- [ ] **AI 辅助写作** `#ai-assist` `P3` `?` —— [RESEARCH](./research/ai.md)

- [ ] **主题市场** `#theme-market` `P3` `XL` `?`
  - 自定义颜色方案 / 字号规范 / 段落间距整套打包
  - 导入 / 导出主题 JSON
  - 社区分享（远期）

- [ ] **多种自带主题预设** `#theme-presets` `P3` `M`
  - 除当前两套外增加更多内置主题
  - 与主题市场共享主题数据格式

- [ ] **书签** `#bookmark` `P3` `S`
  - 在文档内标记位置，侧栏 / 命令面板快速跳回
  - per-file 书签列表，不跨文件（跨文件走大纲 / 标题跳转）

- [ ] **AI Coherence Layer 共享版本数据层** `#coherence-layer` `P3` `L` `← #local-timeline` —— [RESEARCH](./research/ai.md)
  - 在本地版本时间线基础上抽象出统一的版本数据层，供未来 AI 集成消费
  - 提供结构化的版本 diff API（不只是行级，需理解 markdown 语义）
  - 版本数据可被 AI 用于上下文重建、变更意图推断、多文件一致性检查
  - 依赖 #local-timeline 的快照存储管线已就绪，此条目聚焦数据层抽象与 AI 消费接口

- [ ] **类型检查链路迁移 TS7** `#ts7-toolchain` `P3` `M`
  - 现状 `vue-tsc` 3.3.11 + TypeScript 6.0.3；TS7 是 Go 重写，`vue-tsc` 无法沿用，需切到 TS 官方 content-mappers 机制（`@vue/content-mapper` v4 alpha），编译器可选 tsrs（Rust 移植，npm `latest=7.1.0-beta.tsrs5`）或官方 `typescript@7.1.0-beta`
  - 实测（隔离环境，未改依赖）：`type-check` 约 10.3s → ~2.6s；但 v4 mapper 更严，暴露 150 个既有类型问题，一份 d.ts 补丁（`GlobalDirectives` + `data-*` / `aria-*`）+ 2 处 store 类型收窄可压到 12 个
  - 阻塞项：`typescript-eslint` peer 尚不支持 TS7；Volar v4 editor 支持未合并（vuejs/language-tools#6170）
  - 前置准备（不切换即可做，对现状无害）：`vVeloScroll` 全局指令声明、`data-*` / `aria-*` 全局类型补丁、`themeMode` / `startupMode` store 类型收窄
  - 调研见 [RESEARCH](./research/tsrs-content-mapper.md)

- [ ] **Lint 链路切换到 oxlint（type-aware 后端 tsrs）** `#oxlint-lint` `P3` `M` `← #ts7-toolchain`
  - oxlint 1.95.0（Rust linter）；实测同项目全量 lint 15.96s → 1.04s（~15×）；`@oxlint/migrate` 可从现有 flat config 生成 `.oxlintrc.json`（core / TS / globals / overrides 迁移覆盖良好）
  - type-aware 后端用 tsrs：装 `oxlint + tsrs` 后 oxlint 自动用 tsrs-lint（实测 `no-floating-promises` / `no-unnecessary-condition` 生效），同时绕开 `typescript-eslint` 不支持 TS7 的阻塞
  - 硬缺口：Vue 模板规则整批不支持（oxlint 仅 lint `<script>` 块），项目用到的 `attributes-order` / `no-v-html` / `html-self-closing` 等失效；官方路径 language plugins RFC #21936 / content mapper RFC #29142 均未落地，过渡可用第三方 `oxlint-vue-rs`
  - 策略：阶段 1 混合跑（oxlint 接管非模板 + ESLint 保留 vue 模板规则），阶段 2 随官方 language plugin 落地收回
  - 调研见 [RESEARCH](./research/tsrs-content-mapper.md)
