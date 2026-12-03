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



## v0.8.0 — 界面焕新与双布局框架

- [x] **双界面布局框架：~~云纸浮岛 (`island`) + 无界禅意 (`zen`)~~ → `Island` + `Zen`** `#shell-layout` `P1` `L` —— [RESEARCH](./research/shell-layout-modes.md)
  - 布局拓扑（`shellLayout`，默认 `island`）与色彩/排印皮肤（`#theme-presets` / `#theme-market`）正交解耦；采用单一 DOM 树 + `data-layout` 变体原地切换，保证编辑器与文件树实例零卸载，两套模式统一采用英文命名 `Island` 与 `Zen`
  - **阶段一（优先实现）— `Island`（默认）**：左侧无界浅底通顶单栏（顶置菜单/折叠、水平分段胶囊替代竖向 `ActivityBar`、内缩圆角胶囊文件树、底置设置与工作区切换）+ 右侧大圆角纯白画布浮岛（平铺胶囊 `TabBar` 消除左上断层、移除 splitter 重阴影、右下悬浮状态胶囊替代底部通栏、Antigravity 风格欢迎空态），UI 壳层全局启用内置 `Google Sans` + `Noto Sans SC`
  - **阶段二 — `Zen`**：全屏无框纯白画布 + 单行合一顶栏（~~倾向「当前文档名下拉切换胶囊」极简方案~~ → 去掉多 Tab 功能，改为单文档原地切换与未保存修改确认保护，顶栏单行内联工作区相对路径、文档标题、内联标题面包屑、设置返回胶囊与右上精简状态条）+ 圆角毛玻璃卡片侧栏（固定展开推挤正文右移，收起时支持左缘悬停 Edge Peek 临时预览）
  - 外观设置页布局切换卡片、命令面板快速切换入口，以及 `theme-boot.js` 首帧 `dark × layout` 定色防闪同步

- [x] **Wordgard 引擎迁移 — 阶段 0：前置抽离** `#wordgard-prep` `P1` `M`
  - 收口编辑器对外统一契约（`WysiwygEditorHandle`），让 `App.vue` 与 `useCrossModeSync` 脱离对 `prosemirror-*` 内部实现与 `EditorView` 的直接依赖
  - 将引擎无关的纯叶模块下沉到 `src/lib/`：`src/lib/markdown/`（remark 插件链、`parseProcessor`、`markdownWorker`、`extractLangs`、纯转义工具）与 `src/lib/codeHighlight/`（`codeBlockLangs`、`themePalettes`、`mermaidTokenizer`、`langIcons`），清空 `.dependency-cruiser.cjs` 的 `leaf-no-upper` 白名单
  - 梳理编辑器共享基础设施目录：通用 `findreplace/`（UI + 接口 + CM6 后端）、`shikiCmPlugin`、`treeDrop` 迁至 `src/components/editor/`，非编辑器耦合的 `useResizeSplitter` / `zoomCommands` 迁回 `src/composables/`

- [ ] **Wordgard 引擎迁移 — 阶段 1：1–2 周定向 PoC 验雷** `#wordgard-poc` `P2` `M` `← #wordgard-prep`
  - 短分支最小原型验证 4 个高风险点：Windows WebView2 / macOS WKWebView 下 CJK IME 组合输入与自绘光标、Live Preview 源码编辑 7 件套、2000+ 行大文档挂载与增量序列化性能、KaTeX / Mermaid / Shiki / 表格等自定义块隔离渲染
  - 产出调研文档 `docs/research/wordgard-migration.md`，明确可行性结论或上游阻塞条件



## P3 — 远期方向

- [ ] **Wordgard 引擎迁移 — 阶段 2：主干内 Feature Flag 双引擎并存** `#wordgard-dual-engine` `P3` `XL` `← #wordgard-poc`
  - PoC 过关后合入主干，与 `ProseMirrorEditor/` 平级并存 `WordgardEditor/`，通过实验性设置开关 / 构建 flag 切换，复用 `documentStore.content` 单一真相源
  - 锁定 Wordgard 具体版本定期集中跟进 0.x Breaking Changes，按模块渐进补齐基础编辑、round-trip、代码块/表格、公式/Mermaid、Live Preview、查找替换与 Diff 视图，支持日常 Dogfooding

- [ ] **Wordgard 引擎迁移 — 阶段 3：切默认引擎 & 下线 ProseMirror** `#wordgard-cutover` `P3` `L` `← #wordgard-dual-engine`
  - Wordgard 趋稳（接近 1.0）且核心能力与 round-trip 测试追平后，先发过渡版切为默认引擎并保留 ProseMirror 回退开关
  - 稳定后整目录移除 `ProseMirrorEditor/` 与 `prosemirror-*` 依赖，架构决策写入 `docs/DECISIONS.md`

- [ ] **AI 辅助写作** `#ai-assist` `P3` `?`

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

- [ ] **表格插入时选 MxN 尺寸** `#table-enhance-2` `P3` `M` `← #table-enhance`
  - 当前 `Mod-t` 只能插 2 × 2 表,扩展为插入前让用户选行数 × 列数,支持右键菜单与快捷键触发;编辑后光标落到新表首 cell。

- [ ] **AI Coherence Layer 共享版本数据层** `#coherence-layer` `P3` `L` `← #local-timeline`
  - 在本地版本时间线基础上抽象出统一的版本数据层，供未来 AI 集成消费
  - 提供结构化的版本 diff API（不只是行级，需理解 markdown 语义）
  - 版本数据可被 AI 用于上下文重建、变更意图推断、多文件一致性检查
  - 依赖 #local-timeline 的快照存储管线已就绪，此条目聚焦数据层抽象与 AI 消费接口
- [ ] **Stryker 变异测试** `#stryker` `P2` `L`
  - Velo 测试只跑 v8 覆盖率，容易高估有效性；变异测试能抓"测试过了但其实没断言"的假绿
  - 先对核心模块（`markdownIO` / `documentStore` / schema）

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
