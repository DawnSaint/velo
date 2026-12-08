# Wordgard 引擎迁移可行性调研

> 目标：在隔离 PoC 环境中基于 **`wordgard@0.7.0`** 验证将 Velo WYSIWYG 编辑器从 ProseMirror 迁移到 Wordgard 的 4 个高风险点（CJK IME 与自绘光标、Live Preview 源码编辑 7 件套、2000+ 行大文档挂载与增量序列化、KaTeX / Mermaid / Shiki / 表格自定义块隔离渲染），给出明确的可行性结论与上游阻塞条件。
>
> 结论先说：**架构上可行（Live Preview 7 件套、Mermaid/KaTeX/Shiki 隔离渲染、块级结构共享增量序列化均已跑通验证），但现阶段建议「暂缓进入阶段 2（主干双引擎并存）」，等待上游 0.x 成熟与 2 个前置阻塞解除**。原因有三：① **CJK IME 组合态自绘光标存在实测可复现的上游缺陷**（`CursorLayer` 硬编码不可关闭且无 `composing` 感知，多音节拼音内移光标时自绘光标滞留句尾、原生光标被 `caretColor: transparent` 隐藏）；② **无视口虚拟化，且在同等大文档下未带来性能红利**（100KB / 500KB 全量挂载 DOM 节点数反而比 ProseMirror 多 ~8%，jsdom 单字编辑延迟约慢 6×，实测 Chromium 159 为 2.1 ms 虽可用但非性能升级）；③ **`wordgard/table` 缺失列宽拖拽与自适应能力**，`0.7.0` 仍处早期高频变更期，当前投入 `XL` 级双引擎迁移的 ROI 偏低。

---

## 1. 背景与依赖评估

- **Wordgard** 是 Marijn Haverbeke（ProseMirror / CodeMirror 作者）于 2026 年中发布的下一代语义化富文本框架，MIT 协议，采用 CodeMirror 6 风格的 Facet / Compartment / Extension 架构与增量 `ChangeSet` 模型，并引入 `Plot` / `Leaf` 树与 `Correction` 约束机制。
- **调研版本**：`wordgard@0.7.0`（2026-11-11 发布，0.1.0 起 4 个月内发了 14 个 0.x 版本，尚未到 1.0；tarball 262 KB，解包 1.15 MB，ESM-only，依赖 `node >= 22`）。
- **运行时依赖（5 个）**：`crelt`、`style-mod`、`@marijn/find-cluster-break`、`@codemirror/streamparser`、`@codemirror/legacy-modes`（最后两个仅 `wordgard/highlight-code` 使用；Velo 走 Shiki 可不引入）。
- **核心架构差异（对比 ProseMirror）**：
  - **无严格 content expression**：Schema 只约束父节点允许包含哪些子节点类型（`inlineContent` / `blockContent`），不强制序列顺序；结构不变量（如表格矩形）改由 `Correction`（`Transaction.extender`）修补。
  - **文本节点禁止 `\n`**：`Leaf.Text` 不允许包含换行符，代码块 / 公式块内的换行全部由长度为 1 的 `LineBreak` 叶子节点表示。
  - **统一声明式渲染层**：取消 PM 的 `NodeView`，统一用 `Decoration.Tag.shape` / `Decoration.Point.widget` / `Decoration.Range` + `Widget` 驱动 `Tile` 树增量 diff。
  - **强制自绘光标**：内置 `cursorPlugin`（`CursorLayer`）硬编码挂在编辑器实例上，`wg-content` 固定 `caretColor: "transparent"`。
  - **Web Component 外壳**：外层使用 `customElements.define` 注册 `<wordgard-editor>`（在 jsdom 单测环境需挂载 `globalThis.customElements`）。

---

## 2. 候选方案对比

| 维度 | A. 维持 ProseMirror 现状 | B. 现阶段切入 Wordgard 0.7.0（双引擎） | C. 暂缓并观察 Wordgard 0.9+/1.0（推荐） |
|---|---|---|---|
| CJK IME 与光标体验 | 稳定（仅非文本位自绘 caret，composing 时自动让位原生光标） | **存在回归**：自绘光标强制接管且无 composing 感知，组合态内移光标错位；macOS WKWebView 待真机验证 | 等待上游修复组合态光标同步或开放关闭 `CursorLayer` 的 Facet |
| Live Preview 7 件套 | 已稳定（~15 个 PM 插件 + `sourceEditSession`） | 可 1:1 迁移到 `GardState.Field` + `Transaction.appender`，但需全量重写并加 `composing` 守卫 | 复用阶段 0 已抽离的引擎无关层，零重复返工 |
| 自定义块隔离渲染 | 已稳定（需维护 Mermaid 懒工厂 key / `ignoreMutation` 等红线） | **明显更干净**：`decoratePlots` + `Widget.eq` 原生增量复用 DOM；但表格缺失列宽拖拽需自研 | 待表格与 1.0 API 稳定后一次性落盘 |
| 2000+ 行大文档性能 | 已优化（Worker 解析 + 视口装饰 + `blockSerializer` 增量序列化） | 无视口虚拟化；增量序列化可平滑迁移（99.9% 块引用复用），但构建/编辑未超越 PM | 保持现有性能基线 |
| 迁移工程量 & 维护风险 | 零 | `XL`（~50 插件/视图 + `markdownIO` + 表格列宽 + 0.x Breaking Changes 跟进） | 低（仅定期复测上游关键版本） |

---

## 3. 四大高风险点 PoC 实测记录

测试环境：Windows 11，Node.js v24.22.2，隔离目录安装 `wordgard@0.7.0`（未改动主仓库依赖）；同步对比主仓库 `prosemirror-*` 与真实 **Chromium 159.0.8154.6**（与 Windows WebView2 同源 Blink 内核，经 Playwright CDP `Input.imeSetComposition` 驱动原生 IME 管线）。

### 3.1 风险 1：Windows WebView2 / macOS WKWebView 下 CJK IME 组合输入与自绘光标

**源码审计（`wordgard/dist/editor.js`）+ 真实 Chromium 159 CDP 实测：**

1. **常规 CJK 组合输入与 mark 边界 — 通过**：
   - 在真实 Chromium 中经 CDP 依次触发 `Input.imeSetComposition("ni")` → `Input.imeSetComposition("ni'hao")` → `Input.insertText("你好世界")`，以及在 `<strong>加粗中文</strong>` 边界输入 `ceshi` → `测试`，最终文档与 DOM 均为 `前缀 <strong>加粗中文测试</strong> 后缀你好世界`，零字符重复/截断、零异常。
2. **【上游缺陷】组合态内移光标时自绘光标严重错位（实测复现）**：
   - `baseStyles`（`editor.js:2958`）无条件对 `wg-content` 设置 `caretColor: "transparent"`；`CursorLayer`（`cursorPlugin`）在 `updatePlugins`（`editor.js:5151`）中硬编码注入 `[cursorPlugin, ...specs]`，**没有提供关闭或切换原生光标的 Facet**。
   - `CursorLayer.positionCursor` / `getCursorInfo`（`editor.js:4849-4934`）**完全不检查 `wg.composing`**。
   - **实测复现**：组合态输入 `"ni'hao"` 并将 IME 内部光标移至偏移 2（模拟微软拼音 / 搜狗 / macOS 拼音中按左右键调整拼音音节 `ni|'hao`）：
     - 浏览器原生 DOM 选区正确停在 `domSelOffset = 5`（`" 后缀ni|'hao"`，对应 `left ≈ 163.6px`）；
     - 但 `wg.state.selection.head` 停留在组合串末尾 `17`，`<wg-cursor>` 渲染在 `196.562px`（偏右 4 个字符 / 33px），同时原生光标因 `caretColor: transparent` 不可见。
   - 另在 `alignOffset`（`editor.js:4841`）发现一处笔误：百分比分支写了 `* 100` 而非 `/ 100`。
3. **【架构踩坑】组合态期间任何重叠事务会强制杀掉 OS IME 会话（实测复现）**：
   - Wordgard 通过 `getCompositionInfo`（`editor.js:4105-4108`）检测 `domMapping` 是否与当前组合文本节点 `[fromB, toB]` 重叠；一旦重叠即返回 `null` → `runUpdate`（`editor.js:5126-5127`）调用 `abortComposition()`，向 `document.body` 插入临时 `<input>` 并强行切换焦点以终止系统 IME。
   - PoC 中模拟组合态下派发重叠变更，`abortComposition()` 立即触发（`true`）。这意味着 Velo 的 `syntaxAutoFormat`、`cjkAutoFormat` 与源码编辑 7 件套在迁移时**必须全部守卫 `if (wg.composing) return null`**。
4. **macOS WKWebView 未覆盖项**：
   - Wordgard 0.7.0 100% 依赖 `beforeinput` + `event.getTargetRanges()` 驱动输入与 IME，源码内已有 3 处 Safari 专用补丁（`editor.js:3855, 3915, 4577`）。本次 PoC 在 Windows 环境运行，**macOS WKWebView 真机下中文/日文 IME（`insertFromComposition` / `deleteByComposition` / 候选词上屏后首键吞字）仍属未验证高风险项**，进入阶段 2 前必须在 macOS Tauri 真机补测。

### 3.2 风险 2：Live Preview 源码编辑 7 件套

**PoC 原型验证**：用 Wordgard 原语重建 Velo 的 `sourceEditSession` 范式（`markSourceEdit` + `escape` / `char_ref` 非 inclusive mark）：

| Velo 现有机制（ProseMirror） | Wordgard 0.7.0 对应原语 | PoC 实测结果 |
|---|---|---|
| `PluginKey` + `PluginState` 存 session | `GardState.Field` + `Transaction.Effect`（支持 `map(val, changes)`） | 正常，区间随编辑自动平移 |
| `appendTransaction` 仅在纯选区变化进入 | `Transaction.appender` 检查 `!docChanged && last.selection` | 正常：光标移入 `bold` 自动展开 `__bold__`，键入 `!` 得 `__bo!ld__`，移出自动提交还原为 `bo!ld` |
| `SKIP_CONTENT_EMIT` + `addToHistory: false` | `Transaction.Annotation.define` + `Transaction.addToHistory.of(false)` | 正常，瞬时展开/还原不污染撤销栈与外部回写 |
| `mark.attrs.marker` 保真（`**` vs `__`） | `Mark.Type.define<string>` 带 `defaultParam: '**'` | 正常，提交后 `marker` 精确保持 `'__'` |
| `escape` / `char_ref` 的 `inclusive: false` | `Mark.define(..., { inclusive: false })` | 正常，边界光标处不泄漏 mark（`escapeInclusiveLeaked: false`） |
| 高亮装饰 | `Decoration.Range.source` + `Decoration.Range.attribute` | 正常；注意 `source` 每次更新都会被调用，大文档需在 `GardState.Field` 内缓存并增量 `map` |

**结论**：7 件套（`imageEdit` / `linkClick` / `markSourceEdit` / `htmlSourceEdit` / `emojiSourceEdit` / `charRefSourceEdit` / `escapeSourceEdit`）在 Wordgard 上的状态机映射非常干净，无架构硬阻塞；唯一新增红线是所有 `Transaction.appender` 必须跳过 `wg.composing` 事务。

### 3.3 风险 3：2000+ 行大文档挂载与增量序列化性能

使用与 `scripts/gen-large-file-corpus.mjs` 同构的混合语法语料（标题 / 中文富文本段落 / 代码块 / 表格 / 列表 / 引用），在同一 `remark-parse + remark-gfm` 输出的 `mdast` 上，同机对比 Wordgard 0.7.0 与 ProseMirror（中位数）：

| 指标 | 100KB（3,301 行，825 顶层块） | 500KB（16,277 行，4,070 顶层块） |
|---|---|---|
| `remark parse + runSync`（共用基准） | 288.21 ms | 1,205.17 ms |
| `mdast → Doc`（5 轮中位） | **Wordgard 10.01 ms** vs PM 2.13 ms（4.7×） | **Wordgard 90.79 ms** vs PM 8.92 ms（10.2×） |
| 初始 DOM 挂载（jsdom，3 轮中位） | **Wordgard 96.43 ms** vs PM 52.57 ms（1.8×） | **Wordgard 398.24 ms** vs PM 321.94 ms（1.24×） |
| 挂载后 DOM 元素总数 | **Wordgard 5,770** vs PM 5,351（+7.8%） | **Wordgard 28,487** vs PM 26,448（+7.7%） |
| 文档中部单字编辑 + flush（jsdom，10 轮中位） | **Wordgard 3.33 ms** vs PM 0.51 ms（6.5×） | **Wordgard 7.05 ms** vs PM 1.07 ms（6.6×） |
| 真实 Chromium 159（825 块）挂载+布局 / 单字编辑+布局 | **78.7 ms / 2.1 ms**（渲染高度 53,275 px） | — |
| 单字编辑后顶层块结构共享率（`===`） | **824 / 825（99.9%）** | **4,069 / 4,070（100.0%）** |
| 块级增量序列化 vs 全量序列化 | **0.437 ms vs 1.735 ms**（字节级一致） | **1.845 ms vs 8.378 ms**（字节级一致） |

**关键发现**：
1. **无视口虚拟化**：Wordgard 0.7.0 全量挂载整篇文档 DOM（且因 `CodeBlock` 换行拆成 `LineBreak` 元素，DOM 节点数比 ProseMirror 多 ~8%）。迁移后仍须保留 Velo 现有的 `viewportPlugin` + `IntersectionObserver` 懒渲染架构。
2. **结构共享与增量序列化完全可行**：编辑任意段落后 99.9%–100% 顶层 `Plot` 保持引用相等（`nextDoc.content[i] === prevDoc.content[i]`），Velo 的 `blockSerializer.ts`（`RawDocBaseline` 原文切片保真 + 脏块重序列化）可无损移植。
3. **性能归因**：`mdast → Doc` 偏慢主要来自 `schema.doc()` 同步全量校验与代码块逐行拆 `LineBreak`；单字编辑在真实 Chromium 下 2.1 ms 远低于 16.6 ms 帧预算，属于"够用但不构成迁移的性能动机"。

### 3.4 风险 4：KaTeX / Mermaid / Shiki / 表格自定义块隔离渲染

| 自定义块 | Wordgard 0.7.0 实现方式 | PoC 实测结果 | 与 Velo 现有能力的差距 |
|---|---|---|---|
| **Mermaid** | `CodeBlock(lang="mermaid")` + `decoratePlots` + `Decoration.Point.widget` + `Widget.define({ eq })` | **优于 PM**：上方段落编辑后 `mermaidRenderCount` 保持 `1`，DOM 节点引用 `===` 原地复用，天然规避 PM `placeWidget` 全量重建坑 | 需自补右键菜单、放大预览、toolbar 与展开源码切换 |
| **KaTeX（行内/块级）** | `MathBlock`（`inlineContent: [Leaf.Text, LineBreak]`, `preserveWhitespace: true`）+ `Decoration.Point.widget` 渲染 `katex.renderToString` | **通过**：独立编辑源码不丢焦点，无关编辑 `katexRenderCount` 保持 `1`，`.katex` DOM 完整隔离 | 行内公式双模（光标外显示渲染层 / 光标内展开源码）可用 `Decoration.Point.shape` 或 `Decoration.Range` 实现 |
| **Shiki 代码高亮** | `decoratePlots({ type: CodeBlock, ranges })` + `Decoration.Range.wrapper("span", { attributes: { style: "--shiki-light:...;--shiki-dark:..." } })` | **通过**：上方编辑后未改动代码块完全跳过 `ranges()` 回调（原生按块增量）；CSS 变量暗色翻面零重渲得以保留 | `CodeBlock` 换行是 `LineBreak`（长度 1），与 `\n` 保持 1:1 偏移对应，但需经 `blockText()` 拼接后再喂 Shiki LRU |
| **表格** | `wordgard/table`（`tables({ cellContent: "inline" })` + `TableMap` + `CellSelection` + `tables.correction`） | **部分就绪**：内置矩形校正、框选 `CellSelection`、行列增删、合并拆分 | **显著缺口**：**无 `columnResizing` / `colwidth` / `AutoWidthTableView`**，无列级 GFM 对齐原语，也无插入行列悬浮手柄；Velo 的表格列宽与交互体验需从零重写 |

---

## 4. 与现有架构的结合点

阶段 0（`#wordgard-prep`）已将引擎无关层抽离完毕，未来启动阶段 2 时改动面清晰收敛：

- **直接复用（零改动）**：`src/lib/markdown/`（remark 插件链、`parseProcessor`、`markdownWorker`、`extractLangs`、`escapeUtils`）、`src/lib/codeHighlight/`（Shiki 注册表、调色板、Mermaid 分词、语言图标）、`src/components/editor/`（`WysiwygEditorHandle` 契约、通用 `findreplace` UI、CM6 源码模式）、`documentStore` 数据流与 echo 哨兵机制。
- **需按引擎重写（新建 `src/components/WordgardEditor/` 与 `ProseMirrorEditor/` 平级并存）**：
  - `schema` + `markdownIO`（mdast ↔ Wordgard `Plot.Doc`，含 `LineBreak` 互转与 `RawDocBaseline` 块级增量序列化）
  - Live Preview 源码编辑 7 件套 + `syntaxAutoFormat` + CJK 自动排版/配对（全部挂 `wg.composing` 守卫）
  - 自定义块装饰（Shiki / Mermaid / KaTeX / TOC / 折叠 / 脚注 / 任务列表 / 图片 / HTML / Frontmatter）
  - 表格列宽自适应与拖拽（重建 `AutoWidthTableView` 语义）
  - Wordgard 查找替换后端（对接 `src/components/editor/findreplace` 公共接口）与 WYSIWYG Diff 视图
  - 单测基建：`src/test/setup.ts` 补 `customElements` polyfill。

---

## 5. 上游阻塞条件与风险清单

进入阶段 2（主干双引擎并存）前必须满足的 **Go / No-Go 门槛**：

1. **【硬阻塞】CJK IME 组合态自绘光标修复**：上游需修复 `CursorLayer` 在 `wg.composing` 期间与原生 IME 光标错位的问题（同步 `domSel` 偏移，或提供官方 Facet 允许在组合态退回原生光标 / 禁用 `CursorLayer`）。
2. **【硬阻塞】macOS WKWebView CJK IME 真机验收**：在 macOS Tauri WebView 中实测中文/日文 IME 的组合输入、候选词切换、Esc 取消与上屏后首键，确认无吞字/光标漂移/崩溃。
3. **【软阻塞】API 稳定度与表格能力**：Wordgard 接近 `0.9+ / 1.0`（减少 0.x Breaking Changes 追踪成本），且明确表格列宽拖拽方案（上游补齐或 Velo 评估好自研排期）。
4. **【工程守卫】全链路 `composing` 保护**：所有 `Transaction.extender` / `Transaction.appender` 均须跳过组合态事务，避免触发 `abortComposition()` 强制中断用户输入法。

---

## 6. 推荐路线

- **当前结论（阶段 1 收口）**：暂不开启阶段 2，保持 ProseMirror 为唯一主干引擎，零额外维护负担。
- **复审触发器**：当 `wordgard` 发布 `0.9+` / `1.0` 或上游合并 IME 光标/组合态修复 PR 时，用本 PoC 的两项校验（Chromium CDP 组合态内移光标 + macOS WKWebView 真机 IME）快速复测；两项通过后再立项阶段 2（Feature Flag 双引擎并存）。
- **本阶段沉淀价值**：阶段 0 的引擎无关抽离已为代码库带来长期解耦收益，阶段 1 排雷避免了在 0.7.0 过早投入 `XL` 级迁移并踩中 CJK IME 自绘光标硬伤。
