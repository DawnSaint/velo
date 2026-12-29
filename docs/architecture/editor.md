# Editor Architecture

> **本文件负责**：ProseMirror / CodeMirror 6 编辑器栈、markdownIO 双向转换、语法实时转换、NodeView / Decoration、shiki 代码高亮、源码模式与跨模式同步。
>
> **何时阅读**：改 schema、markdownIO、插件链、NodeView / Decoration、代码高亮、源码模式、快捷键，或新增 markdown 语法时。
>
> **代码入口**：`src/lib/markdown/`（remark 插件链 / `parseProcessor` / `markdownWorker` / `extractLangs` / `escapeUtils` / `sanitizeHtml` / `imageSource` / `mdastUtils`）、`src/lib/codeHighlight/`（shiki 语言与主题 / `themePalettes` / `mermaidTokenizer` / `langIcons`）、`src/components/editor/`（`WysiwygEditorHandle` 契约 / 通用 `findreplace` / `shikiCmPlugin` / `treeDrop`）、`src/components/ProseMirrorEditor/`（PM 装配、schema、markdownIO、plugins、nodes、syntax、PM 查找后端）；源码模式 `src/components/SourceModeEditor.vue`；跨模式同步 `src/components/crossModeSync.ts` + `src/composables/useCrossModeSync.ts`。
>
> **相关文档**：[架构入口](../ARCHITECTURE.md) · [查找替换](./find-replace.md) · [导出](./export.md) · [样式](./styles.md)

## 红线

- **插件顺序以 `plugins/order.ts` 为唯一真相**：`CANONICAL_PLUGIN_ORDER` 定义顺序，`resolvePlugins` 校验集合并按序排列。新增 / 删除 / 重命名插件必须同步该列表，否则抛错。`EditorInner.vue` 的 `pluginEntries` 物理顺序无关。
- **`foldDecoration` / `mermaidDecoration` 必须前置**：折叠状态是 module-level mutable set，在 apply 阶段刷新，读它的装饰插件（`mermaidDecoration` / `codeHighlight` / `codeLineNumber` / `tocDecoration`）必须排在其后；`mermaidDecoration` 必须排在 `codeHighlight` / `codeLineNumber` 之前，确保 `codeLineNumber` 在 `apply` 阶段读取 `mermaidDecoKey.getState(newState)` 始终拿到最新展开态。
- **装饰选型**：mermaid / TOC 走 `Decoration.widget`，不要做 NodeView；不要 dispatch setMeta 触发 mermaid / shiki 重建。
- **mermaid widget 必须传懒工厂，key 只含内容身份（编辑态 + source）**：传已建好的 HTMLElement 时 PM `placeWidget` 的复用条件 `!toDOM.parentNode` 对已挂载元素恒 false，每次 meta 全量重建都销毁重建所有 widget → 缓存 SVG 重插、fade-in 重播，展开一个 mermaid 全文档重绘。source 必须进 key（否则增量重建会复用旧 widget 不重渲染）；pos 不进 key（上方键入平移不重建），toolbar 按钮点击经 `getPos` 实时解析 pos，不用工厂期捕获值。缓存命中重插（`renderSvg`）抑制 fade-in，动画只服务首渲染 loader→SVG 过渡。
- **shiki 探活**用 `getLoadedLanguages()`，不要用 `getLanguage()`（miss 时 throw）；不要清理 `getTokensCached` 的 LRU。
- **脚注编号不写回 label**：编号放插件 state，改 `attrs.label` / label 文本会丢语义且不符 GFM。
- **快捷键只在 `editor/shortcuts/bindings.ts` 注册**，不在 `EditorInner.vue` 硬编码。
- **`[TOC]` 回写**用 mdast `html` 节点，不用 text 节点。
- **`char_ref` 源码态**的实体字面量不是真实内容：进入 / 还原事务挂 `SKIP_CONTENT_EMIT`，算 matches 前先 flush session。
- **echo 哨兵**：不要在 self-emit 判定前 `cancelPendingEmit()`；切标签先 flush 再切（见 [document-io](./document-io.md)）。
- **markdownIO 双向改动必须补 / 跑 round-trip 测试**。

## 架构

### 分层

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 壳层契约 | `src/components/editor/types.ts` | `WysiwygEditorHandle` 统一对外接口，隔离 `App.vue` / `useCrossModeSync` 与底层编辑器实现 |
| 装配 | `ProseMirrorEditor/index.vue` + `EditorInner.vue` | 实现 `WysiwygEditorHandle`、响应 `editorStore` 配置变化；建 `pluginEntries` → `resolvePlugins` → `allPlugins`；`composables/useProseMirror.ts` 是唯一状态变更入口 |
| schema | `ProseMirrorEditor/editor/schema.ts` | 节点 / mark / attrs；自定义节点的 `parseDOM` / `toDOM` 多为占位，真渲染走 NodeView / Decoration |
| 解析管线 | `src/lib/markdown/` | 引擎无关 unified / remark 插件链、`parseProcessor`、`markdownWorker`、`extractLangs`、`escapeUtils` |
| 双向转换 | `ProseMirrorEditor/editor/markdownIO.ts` | mdast ↔ PM doc 双向桥接 |
| 增量序列化 | `ProseMirrorEditor/editor/blockSerializer.ts` | 编辑回写的快路径 |
| 语法实时转换 | `ProseMirrorEditor/syntax/` + `plugins/syntaxAutoFormat.ts` | 键入即转语法 |
| 源码编辑 | `ProseMirrorEditor/plugins/*SourceEdit*.ts` + `editor/sourceEditSession.ts` | 七个 session 共享范式 |
| 视图 | `ProseMirrorEditor/nodes/` + `src/lib/codeHighlight/` | NodeView、Decoration、widget 与引擎无关代码高亮元数据 |
| 模式 | `src/components/SourceModeEditor.vue` + `src/components/editor/{shikiCmPlugin,cmMarkdownFold,cmMarkdownCommands}.ts` | CM6 源码模式（高亮 / 折叠 / 快捷键） |

### 插件顺序

`CANONICAL_PLUGIN_ORDER` 分段（id 与 `EditorInner.vue` 注册 id 一致）：

| 段 | 插件 |
| --- | --- |
| Suggest | `codeBlockLangSuggest`、`emojiSuggest`、`slashCommand` |
| Keymap | `keymap.backspaceDeleteSelectAll`、`keymap.undoRedo`、`keymap.enter`、`keymap.base`、`tabIndent`、`dollarEnterToMathBlock`、`imageKeymap` |
| Cursor & History | `dropCursor`、`gapCursor`、`history` |
| Context Menus | `mermaidContextMenu`、`imageContextMenu` |
| Table | `tableColumnResizing`、`tableCellInputGuard`、`tableEditing`、`tableInsertHandle`、`tableContextMenu`、`editorContextMenu` |
| Paste & Upload | `imageUpload`、`markdownPaste` |
| Link & Image Edit | `linkClick`、`linkEditEscape`、`imageEdit`、`imageEditEscape` |
| Source Edit | `markSourceEdit`、`markSourceEditEscape`、`htmlSourceEdit`、`htmlSourceEditEscape`、`emojiSourceEdit`、`emojiSourceEditEscape`、`charRefSourceEdit`、`escapeSourceEdit`、`escapeSourceEditEscape` |
| Syntax & Input | `syntaxAutoFormat` |
| Viewport | `viewport` |
| Code Decorations | `foldDecoration`、`mermaidDecoration`、`codeHighlight`、`codeWrap`、`codeLineNumber` |
| NodeView | `imageInlineView`、`hrNodeView`、`emojiNodeView`、`frontmatterNodeView`、`htmlNodeView` |
| Math | `mathEdit` |
| Misc Decorations | `taskList`、`footnoteEdit`、`tocDecoration`、`findHighlight` |
| Mode | `customCaret`、`blockHorizontalScroll`、`focusMode`、`typewriterMode` |
| CJK | `cjkLetterSpacing`、`cjkAutoFormat`、`autoPair` |
| Tail | `inputRules`、`shortcutKeymap` |

段内有硬依赖：`tableColumnResizing` / `tableCellInputGuard` 在 `tableEditing` 之前；Source Edit 段在 `syntaxAutoFormat` 之前；`viewport` 在所有读视口的装饰插件之前。右键拦截型插件必须早于其它 `handleDOMEvents` 消费者（ProseMirror 的 `someProp` 遇返回 `true` 的 handler 即停），所以 `mermaidContextMenu` 排在 `tableContextMenu` 之前，`imageContextMenu` 排最后（图片 NodeView 内不含表格 / mermaid，顺序只影响「同时命中」时的归属），常规正文兜底菜单 `editorContextMenu` 排在三者之后（仅未命中专属节点时接管，提供剪切 / 复制 / 粘贴与级联「插入表格」尺寸选择器）。

表格列宽自适应与列宽拖拽由 `editor/tableAutoWidth.ts`（`AutoWidthTableView`，直接实现 `NodeView` 而非继承官方 `TableView`，彻底切断 `prosemirror-tables` 的 `updateColumnsOnResize` DOM 覆写竞态）与 `plugins/tableColumnResize.ts`（注册为 `tableColumnResizing`，取代官方 `columnResizing` 与旧 `tableResizeCursor`）统一接管：默认 `table-layout: auto`，在 rAF 同帧内瞬时切 `measuring`（`width: max-content` + `white-space: pre`）与 `measuring-min`（`width: min-content` + `white-space: normal`）双态实测各列单行固有宽与不拆词最小宽，按三段式弹性模型算出 px 列宽并显式写入 `<colgroup>` 与 `table.style.width = totalPx + 1px`（扣/补 1px 折叠边框，激活 Chromium 真正的 definite-width `table-layout: fixed`，不再使用会静默退化的 `width: max-content` 或 `--velo-col-width` 兜底）后切 `locked`（同时监听字体就绪、`velo:font-size-change` 与视口外表格滚入补测，并在每次锁定/拖拽预览后向表元素派发 `velo:table-layout-change` 通知 `tableInsertHandle` 与 `customCaret` 实时对齐）。三段式自动列宽区分「可读底线 `MIN_READABLE_COL_PX`(120px) + 合理不可断词保护」与「舒适上限 `MAX_AUTO_COL_PX`(220px)」：① 真·宽表（可读底线之和 > 容器预算，如十余列数据表）取舒适宽（短列单行、长文列封顶折行），超出部分交由 `.tableWrapper` 横向滚动（`tableInsertHandle` 仅在 hover / focus 某单元格时显示当前行列的 Typora v2 风格短胶囊拾取条与共线插入圆点，监听表格自身 `ResizeObserver` / `velo:table-layout-change` 并在捕获阶段滚动监听中跳过 `.tableWrapper` 自身滚动，保证增删行列及横向滚动时实时对齐与裁剪）；② 可挤压适配表（可读底线之和 ≤ 预算 < 舒适宽之和，如 720px 版心下的 4 列对比表）保底可读底线后按次线性（`sqrt`）权重水填充精确贴合 `columnWidthBudget()`，不出横向滚动条；③ 宽松表（舒适宽之和 ≤ 预算，含极窄短表）先按次线性权重满足长文列、全表展开后按固有宽度比例铺满容器。手动拖拽走方案 A 独立列宽（支持最后一列右边缘，仅改变目标列宽与整表总宽，其余列保持基准不变；实测 `min-content` 与 rAF 重测前后均保存并还原 `.tableWrapper.scrollLeft` 防止同步 layout 钳回最左侧，且超宽表在 `scrollLeft > 0` 拖拽期挂载零占位绝对定位宽度哨兵托住 `scrollWidth` 防止左拖缩窄时回钳错位，松手或取消时立即卸载），拖拽起始时同步实测目标列 `min-content` 作为缩窄下限，保证绝不在无空格英文/行内代码胶囊字符间强行断行；拖拽中按 `Escape` 可取消，双击列边框重置单列，右键菜单在存在手动列宽时提供「重置列宽」（`cmdResetTableColumnWidths`）。列宽更改不污染 Markdown（增量序列化零字节 diff）；详见 `docs/DECISIONS.md` 的 ADR-20261115-001。

### 解析管线

`createParseProcessor()`（`src/lib/markdown/parseProcessor.ts`）是主线程与 Worker 共用的 parse 配置：

```
remarkParse → remarkTrackEscapes → preserveEmptyLine → encodeLinkUrls → remarkSupSub
→ remarkGfm(singleTilde:false) → strictMath → alert → highlight
→ underline → cjkEmphasis → emoji → frontmatter(['yaml','toml']) → mergeHtmlBlocks
```

`preprocessSource(md)`（同文件）先跑两个改写源文本的 wrapper（URL 空格 → `%20`、多空行 → `<br />`）。**mdast 的 `position.offset` 相对改写后的字符串**，凡用 offset 回查源文本的地方都要喂这份字符串。

大文档 parse 走 Worker：`markdownWorker.ts` 只做 `processor.parse` + `runSync`，主线程拿 mdast 后执行 `annotateMathDelimiterCount` / `mdastBlockToPM`；Worker 不可用或超时降级同步 `fromMarkdown`。

### Enter / Backspace 链

定义在 `EditorInner.vue`，链内顺序即优先级，**改前先读该文件上方的逐条注释**（含每个命令的插入理由与"必须排在 X 之前"）：

- Enter：`foldEnter → codeBlockEnter → mathBlockEnter → cmdTableCellEnter → dollarEnterCmd → codeBlockEnterCommand → frontmatterEnterCommand → hrEnterCommand → splitListItem → splitInListItemNestedBlock → liftListItem → liftEmptyBlock → splitBlock`
- Shift-Enter：`codeBlockExit → cmdTableCellHardBreak → shiftEnterExitBlock → shiftEnterListItem → splitBlock`
- Backspace：`foldDelete → frontmatterBackspace → codeBlockBackspace → headingToParagraph → emptyParaBeforeListBackspace → baseKeymap`

### 源码编辑 session 七件套

`imageEdit` / `linkClick` / `markSourceEdit` / `htmlSourceEdit` / `emojiSourceEdit` / `charRefSourceEdit` / `escapeSourceEdit` 共享同一状态机：进入 = 把渲染节点临时替换成源码纯文本；用户键入 = 普通事务（state 随位置平移）；移出 / Escape = commit 或还原。共用辅助在 `editor/sourceEditSession.ts`（`getSourceEditRanges` 供 `toMarkdown` 用占位符绕开转义）；瞬时视图切换事务挂 `editor/transactionMeta.ts` 的 `SKIP_CONTENT_EMIT`。其中 `markSourceEdit` / `linkClick` 展开态通过 `editor/inlineSourceDecorations.ts` 在 `props.decorations` 实时叠加 Typora / Obsidian 风格装饰（定界符与链接 URL 挂浅灰 `.velo-md-syntax` / `.velo-md-link-url`，内容区复用 `.velo-md-*` 保持原排版样式，语法改坏时装饰实时撤回），不改动底层纯文本 session 状态机。凡可能与 `.velo-md-code` 重叠的独立 `Decoration.inline` 插件（`cjkLetterSpacing` / `escapeSourceEdit` / `charRefSourceEdit`）须通过 `getInlineCodeSourceRanges` 避让行内代码内容区，否则 ProseMirror 拍平重叠装饰会把单枚代码胶囊（如 `` `__粗体__` ``）按内层边界拆裂成多段带 padding/圆角的独立胶囊。

## 关键取舍

### 序列化与解析

- **块级增量序列化与原文切片保真**：无原文基线时（`toMarkdownIncremental`），用 PM 结构共享判净，只重序列化脏块及邻块再 `\n\n` 拼回，字节级等于全量 `toMarkdown`（测试守护），文档级后处理复用 `markdownIO.finalizeMarkdown`。有文档基线时（`parseMarkdownForDoc` + `serializeDocIncremental`），按 `preprocessSourceWithMap` 逆映射记录每个顶层块与块间空行的磁盘原始切片（`RawDocBaseline`）：净块（引用相等或 `PMNode.eq` 还原）与槽位未变的空行间隙逐字节复用原文切片，仅脏块单独走 `toMarkdown`；对被编辑且列数未变的表格进一步下沉到**行级 / 单元格级原文切片保真**（未改动行、表头、分隔行及同行未改动单元格均逐字节保留原始对齐空格与分隔线，仅修改列对齐时只改对应分隔符，纯 `colwidth` 拖拽零字节改动），同时 `remarkGfm` 配 `tablePipeAlign: false` 避免无基线或新建表格因删改行 / emoji UTF-16 长度差异跨行改写空格与分隔线；含被丢弃块节点（如未支持的 `definition`）时自动退回常规序列化避免半边残留；源码编辑占位符期间走 `serializeDocTransient` 保住原文切片基线且不污染缓存。
- **空文档 canonical 必须是 `''`**：尾部空行补偿会命中"整篇只有 schema 强制占位 paragraph"的空文档，产出 `'\n\n\n'` —— 源码模式渲染成 4 行、WYSIWYG 只有 1 行。补偿前判 `k === doc.childCount` 直接返回 `''`；`documentStore` 只认 `''` 为空文档基线。
- **行内 mark 按「连续共享外层 mark」建容器树**：`pmInlineToMdast` → `processSpans` → `buildMarkTree`，分隔符只在整段两端各出现一次；underline / highlight / sup / sub 无 GFM 原生容器，用 html 边界节点输出。
- **`code` mark 不得设 `excludes: '_'`**：CommonMark 允许外层容器（`link` / `strong` / `emphasis` 等）包裹行内代码（如 ``[`foo`](url)``）；`fromMarkdown` 走 `schema.text` 不校验 `excludes`，若 schema 保留 `excludes: '_'`，则在 `linkClick` commit（`tr.addMark`）、`inlineCodeSyntax` 或富文本粘贴（`DOMParser`）时会静默丢弃外层 mark。`code` 仅自互斥（`excludes: 'code'`），反引号内部语法转换与快捷键由 `syntaxAutoFormat` / `markCommands` 显式拦截。
- **marker 保真**：自定义 strong / emphasis handler 读 `mark.attrs.marker`；`buildMarkSource` 自己按 marker 拼源码（`toMarkdown` 恒输出 `_` / `**`，会丢原始分隔符）。
- **字符实体靠 `char_ref` mark 保真，普通空格不编码成实体**：`remark-parse` 把 `&#x20;` / `&nbsp;` 解码进 mdast，实体字面量不进 PM doc —— 这就是"搜得到、定位不到"的根因。`editor/charRef.ts` 在 parse 阶段用 mdast position 回查，把"哪几个解码字符来自哪个实体"记进 mark 的 `segments`；`toMarkdown` 经 `charRef` handler 原样写回，查找后端在解码字符上搜字面量。同时自定义 `text` handler 剔除 `mdast-util-to-markdown` 对 phrasing 首尾空格 / Tab 的 unsafe 规则，使用户在空行或行首输入的普通空格序列化为字面空格而非 `&#x20;` / `&#x9;`。
- **反斜杠转义靠 `escape` mark 保真**：`src/lib/markdown/plugins/remarkTrackEscapes.ts` 通过 `fromMarkdownExtensions` 在 micromark `characterEscapeValue` 阶段将转义字符下标记入 `text._escapes`（并顺带标注 `strong._marker`），下游 remark 插件据此跳过被转义界定符；`markdownIO` 转为 `escape` mark（`inclusive:false`）并还原为 `\<char>`；`syntax/inline/escape.ts` 排在所有 inline 语法最前，`syntaxAutoFormat` 用 `\uE000` 掩码已转义字符防止后续语法误吞；`plugins/escapeSourceEdit.ts` 在光标落入时展开浅灰 `\`（移开还原）；`markSourceEdit` 在 `editFrom` 前键入 `\` 时扩入 session，避免转义开分隔符被留在 session 外。
- **strictMath 替代 remark-math**：remark-math 撞 EOF 即判定围栏闭合、内容含空行合法，未闭合 `$$` 会贪婪吞掉中间内容。自写 `src/lib/markdown/plugins/strictMath/` 要求块级围栏独占一行闭合，token 类型复用 `mdast-util-math`，序列化剔除 `$` 的 unsafe 转义。
- **CJK 标点与跨节点粗斜体**：CommonMark 把 CJK 标点与 `*`/`_` 都归为标点，导致 `**数据排序：**正文`、`看*“门槛”*。` 及 `中文**_xxx_**中文`、`中文__*xxx*__中文`、`中文*__xxx__*中文` 等界定符不满足 flanking 条件，甚至在 `前**_a_**中**_b_**后` / `前__*a*__中__*b*__后` 中把中间文本错配成 strong。`remarkCjkEmphasis` 按未转义 `**`/`__`（排除 ASCII 词内 `foo__bar__baz`）跨节点重配（遇残留同 marker 界定符时仅展平对应 marker 的 `strong`），补齐跨 `strong` 的单 `*`/`_` 以及含非 ASCII 边界上下文的单 `*...*` 斜体（排除纯 ASCII 算式 `(2*-1) + (3*-1)`），配合自定义 strong / emphasis handler 修正；WYSIWYG 实时 inline mark 语法统一改为只剥除首尾分隔符后 `addMark`，避免嵌套输入抹掉内层已有 mark。
- **上下标走 Obsidian / Pandoc 风格**：`^x^` / `~x~`，单 `~` 作下标；`remarkGfm` 配 `singleTilde:false`，让单 `~` 在 parse 阶段保持文本交给 `remarkSupSub`，双 `~~` 仍走 gfm 删除线。

### 插件与事务

- **语法实时转换走 `appendTransaction` + dirty-range**（`plugins/syntaxAutoFormat.ts`），不走 InputRule 末尾匹配：从 `tr.mapping.maps` 提 dirty range，只扫被波及的 textblock；黑名单容器（code_block / html_block / math_block）整段不钻；与源码 session 重叠的范围退避；`tryBlockSyntaxes` 额外跳过 `table_cell` / `table_header`（仅允许 `paragraph`，否则 `replaceRangeWith` 会把列表等块节点提升到顶层撕裂表格）以及段首匹配前缀带行内 mark 的情况（防已解析的 `**1. 标题**` 等粘贴后被二次误转块级语法），行内语法仍对单元格放行。新增语法 = 写一个 `syntax/{block,inline}/*.ts` + `syntax/index.ts` 注册一行。
- **mark session 触发用 appendTransaction 而非 handleClick**：仅 batch 含 `selectionChanged && !docChanged` 的 tr，或由纯选区离开触发的 `commit`（携带 `reenter: true` 与 `committedRange`）接力进入，键入 tr / `flushMarkSourceEdit` 不触发，保住 Ctrl+B 连续输入且支持光标从一个展开态特殊语法直接切入另一个特殊语法时同步折叠前者、展开后者（`emojiSourceEdit` 同范式；`committedRange` / `committedPos` 阻止段末 `Selection.map` 回落时重进刚折叠的同一段；`linkClick` commit 不再强设选区回 `editFrom + 1`，与 `markSourceEdit` 一致靠 `tr.mapping` 保留目标光标）。进入源码态用 `replaceWith(..., schema.text(source))` 而非 `insertText`，避免紧邻前驱 inclusive mark 泄漏到源码文本上。
- **`toMarkdown` 转义污染**：session 活跃期间 `toMarkdown` 会把源码里的 `![` / `[` / `(` / `<` 转义，与渲染态序列化不同 → 误判 dirty。`getSourceEditRanges` 在 onChange 用占位符绕开；`SKIP_CONTENT_EMIT` 只用于瞬时视图切换事务，commit / Escape 必须回写。
- **折叠是纯视觉、不改 doc**：折叠点（contentStart）写入 plugin state 的 `Set<number>`，`tr.mapping.map(pos, -1)` 跟住 doc 变化；区段挂 `velo-folded` → `display:none`，round-trip 不受污染。持久化走 stable key（`makeStableKey`），恢复用 `initCollapsedKeys` meta。`fold_placeholder`（`...`）的点击展开交由 PM 原生 `MouseDown` → `handleClickOn` 链路处理，不得在 `handleDOMEvents.mousedown` 中对其调用 `event.preventDefault()`（PM `runCustomHandler` 会因 `defaultPrevented` 跳过 `handlers.mousedown`，导致点击 `...` 右半侧时 `MouseDown` 未创建、`handleClickOn` 不触发）；选区覆盖 `fold_placeholder` 时的复制 / 剪切在 `handleDOMEvents.{copy,cut}` 复用与 `foldDeleteCommand` 一致的扩展区间，并通过 `transformCopied` 递归剥除切片中的 `fold_placeholder`。交互式折叠 / 展开（`heading` / `list_item` / `code_block` / `frontmatter` 与 Mermaid 源码展开收起）由 `nodes/foldAnimation.ts` 统一提供 200ms `cubic-bezier(0.22, 1, 0.36, 1)` WAAPI 过渡动效并遵守 `prefers-reduced-motion`：PM 折叠态始终同步更新；对 PM 托管节点只走 WAAPI 关键帧（零 `element.style` 突变，避免触发 `DOMObserver`），多兄弟区段折叠/展开快照幕布（`.velo-fold-curtain`）挂在 `view.dom.parentElement`（`.velo-editor-mount`）脱离 `.ProseMirror` 子树，并在快速连点 / 编辑中断 / 销毁时立即取消清理。
- **多 session 并存必须全退避**：`getActiveEditRanges` 返回所有活跃 session 范围，`tryInlineSyntaxes` 用 `rangesIntersect` 任一相交即跳过；表格整表 `replaceWith` 会把 session 区间压翻，是必须一并守住的防线。
- **界面语言热更新不重建编辑器实例**：`EditorInner.vue` 与 `WysiwygDiffView.vue` 监听 `currentLocale` 派发 `LOCALE_CHANGED_META` 空事务，各 Decoration 插件（CodeHighlight / Mermaid / Fold / Toc）据此清 `decoSet` 并将 `currentLocale.value` 纳入 widget `key` 原地重建文案；常驻 NodeView（Frontmatter / Math / Html / Image）订阅 `onLocaleChange` 并在 `destroy()` 取消订阅；源码模式（`SourceModeEditor.vue`）派发 CM6 `cmFoldLocaleEffect` 刷新折叠占位与 gutter tooltip。全程保留光标、折叠态与撤销历史。

### 渲染层

- **NodeView vs Decoration 判据**：atom NodeView 内改 `innerHTML` 会被 PM DOMObserver 当外部突变 → 全量 remount + 闪烁。mermaid / TOC 走 `Decoration.widget`（`ignoreMutation` 默认忽略非 selection 突变）。
- **需逐字符编辑的 inline 节点不要做 atom + contentEditable**：PM 的 `view.dom` 是唯一 contentEditable，嵌套子元素拿不到独立 focus，Backspace 按外层 selection 处理 → 删错位置。`math_inline` / `footnote_reference` / `footnote_label` 用 `content:'text*'` + `contentDOM`，让 PM 接管文本。
- **math_inline 走 Obsidian Live Preview 双模**：`atom:false` + contentDOM；selectionchange 判 `display`（光标在节点外，仅渲染层可见）/ `edit`（源码与 `$` 可见，`update()` 实时重渲染 katex）。source 由 PM 经 `tr.insertText` 直接维护；空节点走占位不调 katex。
- **块级 HTML 源码切换走 `code_block` 替换**：HTML 源码常含换行，纯文本在 paragraph 里会被 Enter 拆段；`code_block{code:true}` 保留换行。行内 HTML 走"替换成纯文本"（同 imageEdit 范式）。
- **atom 节点选中态共用 `nodes/selectionSync.ts`**：三通道判断（DOM 选区纵向重叠、PM state 重叠、鼠标触碰）；PM 重叠判断必须要求 `!sel.empty && sel.to > pos && sel.from < pos + node.nodeSize`（避免紧贴节点前的折叠光标误标 `.selected` 导致视觉像选中图片但 Backspace 删前文）；拖蓝期间只用 DOM selection（PM 的 DOM 同步是异步 rAF），松开时扩展 PM 选区把节点纳入，否则删除只删文字不删节点。`.velo-image-inline`（`editor-image.css`）以 `padding-block: max(4px, 0.25em)` + `line-height: 0` + `cursor: default` 包住 `.image-frame` 的 `outline-offset` 外框，且 `imageEditPlugin` 的 `appendTransaction` 会把独占图片段落 `<p>[image]</p>` 内落到图片前方的点击/非退回折叠光标自动归并成 `NodeSelection`（点击图片上边缘不会出现可编辑空行，且按 Backspace 删除图片本身；从同一张 `NodeSelection` 键盘退回时放行防死循环）。
- **图片段落前后缓冲空行**：image 是 inline atom 但 NodeView `display:block`，作为块首 atom 时 PM（`viewdesc.ts`）会在其前注入 `<img class="ProseMirror-separator">`（撑出图片上方匿名空行），作为段落末子时 PM 在其后补 `separator` + `<br class="ProseMirror-trailingBreak">`；`editor-image.css` 一并隐藏紧邻 `.velo-image-inline` 前（`:not([mark-placeholder]):has(+ .velo-image-inline)`）与后的 `separator` / `trailingBreak`。
- **`img.ProseMirror-separator` 必须保 `display: inline`（且不加 `!important`）**：未引入官方 `prosemirror.css` 时，Tailwind v4 Preflight 的 `img { display: block }` 会把 PM 在行末 `contenteditable="false"` 行内 atom 节点（如 `<kbd>` / `emoji`）后注入的 `ProseMirror-separator` 变成块级，把 `ProseMirror-trailingBreak` 挤到下一行形成视觉假换行。`_editor-base.scss` 以无 `!important` 的 unlayered 规则覆盖 Preflight，同时让 `_editor-code` / `_editor-image` / `_editor-fold` 的高特异性覆盖继续生效。
- **HTML img 两级分流**：独立 `<img>` → `image({htmlSource:true, htmlAttrs})`；嵌套 `<img>` → `html_block` 渲染层代理（`nodes/HtmlNodeView.ts` 用 DOMPurify sanitize 后 innerHTML）。
- **HTML 透传块跨空行合并与样式隔离**：CommonMark Type 6 HTML 块遇空行提前结束，会拆断 `<div align="center">...\n\n<p>...</p>\n</div>` 或 `<details><summary>...</summary>\n\n纯文本与 <abbr>...\n\n</details>` 类容器，导致每个 `html_block` 单独 sanitize 后提前闭合标签、内容脱离容器；`remarkMergeHtmlBlocks` 在全部中间节点为纯 `html`（含 `<br />` 占位）或仅含纯文本 / 行内 HTML 的 `paragraph`（不含 Markdown 行内语法、反斜杠转义、解码 `<tag` 实体或 `[TOC]`），且后续块把未闭合标签栈归零时合并并保留首尾 position 与原始行间距（含 Markdown 块 / 行内语法或未闭合标签不动）。渲染层 `_editor-html-blocks.scss` 为 `.velo-html-block` / `.velo-html-inline` 重置 `white-space: normal`（抵消 `.ProseMirror` 的 `break-spaces` 防止 HTML 源码换行被渲染为空白/强制折行）与 `img { display: inline-block; vertical-align: middle }`（抵消 Tailwind Preflight 的 `img { display: block }` 防止并排 badge 竖排）。块内 `<a>` 点击因 `stopEvent: () => true` 不会冒泡到 `linkClickPlugin`，由 `HtmlNodeView` 直接拦截并复用 `linkClick.ts` 的 `navigateLink`（`#anchor` 滚动、外链 `openUrl`、相对/本地 `.md` 解析当前文档目录后走 `documentStore.openPathInTab`、其他本地文件走 `revealItemInDir`）。
- **`math_block` 同样去 atom**：改 `content:'text*'` + contentDOM，`renderKatex` 只写 display 层（`contenteditable=false`），await 后判 `isConnected` 再写入。

### 代码块与 shiki

- **dual-theme 走 CSS 翻面**：`codeToTokensWithThemes` 出 token 级 `--shiki-light/dark` 局部变量，`html.dark` 选色，**零重渲**。只有换主题（hex 变）才 rebuild。pre 背景写死，与主题色解耦。
- **两条正交 rebuild 路径**：darkMode 纯 CSS；懒加载 lang 经 `setDecorationRebuildCallback` 让 plugin 自己 rAF 节流 rebuild（一次粘贴 10 个 lang 合并成一帧一次 dispatch）；换主题由 `App.vue` watch 触发。
- **`getTokensCached` 是 per-keystroke 关键路径**：`props.decorations(state)` 无脏区间钩子，每次 transaction 全量重跑；token LRU（cap 200）命中可跳过同步分词。缓存 token 而非 Decoration（token.offset 是块首相对偏移，与 doc 位置无关）。
- **预扫 + 懒加载 lang**：启动只装 doc 实际 lang ∪ 5 项 `BASELINE_LANGS`；运行时 miss 用 `getLoadedLanguages()` 探活，异步 `ensureLanguage` 追加（不重建 highlighter）。主题同理，`ensureTheme` 只追加主题。
- **mermaid 高亮旁路 shiki**：shiki 的 mermaid grammar 只出按行纯文本，改用自写 `tokenizeMermaid`（6 类），颜色从当前主题的 TextMate scope 提 hex 写进 `--shiki-light/dark`，随主题切换。
- **code header 是 `Decoration.widget(pos, side:-1)`**：整块删除后 PM 不会自动删它，靠 plugin 缓存 `decoSet` + `prev.decoSet.map(tr.mapping, tr.doc)` 增量平移；增量更新提取 dirty range 时必须额外处理 `AttrStep`（`setNodeAttribute` 及其 undo/redo 的 `getMap()` 恒为 `StepMap.empty`，否则切语言后 header 与高亮不重建），widget 回调通过 `getPos()` 实时解析节点位置避免上方编辑后 pos 过期。展开态 `height: 0` 不占文档流高度（无需懒加载高度预留）：右上跨骑顶边悬浮胶囊（含自适应语言输入框、复制、`⋯` 更多菜单收纳自动换行与行号；由 hover 块/胶囊、聚焦、`data-menu-open` 或 `.ProseMirror:focus-within` + `pre.velo-code-active` 触发显现，selection-only 事务仅进出代码块/Front Matter 时增量切换单个 `.velo-code-active` 节点装饰）、左侧 gutter 折叠按钮（固定 `left: -28px; top: 1.55em` 展开/折叠零位移，不设 `visibility: hidden` 使 hover 块前空白区即可显现，对齐 heading / list fold）；折叠态退化为纯展示紧凑圆角横条卡片（展示首行非空代码、过长省略号及末尾淡灰「语言 · 行数」，隐藏复制与 `⋯`，点击卡片任意区域可展开，展开/折叠通过 WAAPI 播放竖向高度动效）。`FrontmatterNodeView` 与 `editor-frontmatter.css` 统一复用同一形态（零高 header、左侧 gutter 折叠按钮、右上角悬浮胶囊 `[icon + YAML/TOML 切换 | 复制]`、折叠态首行 shiki 预览卡片及 WAAPI 折叠动效，并由 `FoldDecoration.addFrontmatterDecos` 同步 `is-collapsed` 覆盖非点击路径）`。`.ProseMirror > .velo-code-header-widget`、`.ProseMirror > .velo-frontmatter`、`.ProseMirror > .mermaid-node` 与含代码块的 `blockquote` 须设 `content-visibility: visible` 避免悬浮元素被 `contain: paint` 裁剪；Mermaid 块不挂 `.velo-code-header-widget`，由 `.mermaid-node` 锚定在 `code_block` 起点（`side: -1`，图表在上、源码在下，删除/撤销或改语言离开 mermaid 时由 `pruneStaleMermaidDecos` 清理旧装饰并处理 `AttrStep`），展开态与折叠态共用同一枚右上角悬浮胶囊（复用 `nodes/codeLangPicker.ts` 支持切换语言：`[语言选择器(mermaid) | 源码开关(</>) | 放大 | 复制图片 | 删除]`，hover 图表/源码、下拉打开或光标在源码内时显现，容器本身保持透明底无 hover 灰底）；光标从已展开的 Mermaid 源码块移出到其他段落/块时自动收起源码（切窗口 / 查找面板 / 点击胶囊不误收）。
- **wrap / 行号是 per-block 运行时视图态**：`codeWrapPlugin`（默认开启，跟踪的是"已关闭"集合）与 `codeLineNumberPlugin`（默认关闭）都用 `Set<number>` 挂 pos，不持久化、不进 schema / markdownIO。
- **Mermaid 图片复制走浏览器图片剪贴板**：复制按钮与右键菜单共用同一条 `SVG → 内联主题变量 → canvas → PNG Blob` 管线；不支持图片剪贴板或渲染未完成时通过 Toast 明确报错。
- **Mermaid 放大预览复用全局 `ImagePreviewLightbox`**：toolbar 放大按钮与双击 SVG 区域共用 `openMermaidPreview` → `useImagePreviewStore().openSvg()`；直接传递内联主题变量后的透明底矢量 SVG 融入 lightbox 毛玻璃底幕（不额外叠卡片底色/边框/阴影，不走 PNG 光栅化，容器不挂 `will-change: transform` 以保持矢量放大锐利，适应视口比例上限放宽至 2×）。
- **Mermaid 右键菜单按 DOM 反查节点位置**：widget 是 `Decoration.widget`（锚在 `code_block` 起点 `side: -1`，位于 `<pre>` 之前），`DecorationSet.map` 平移时复用 widget DOM 但 `code_block` 的 pos 已变，任何写在 DOM 上的位置缓存都会 stale。拦截插件改用 widget 后面的 `pre` 与 `view.nodeDOM(pos)` 逐一比对，拿到当前文档坐标；删除 / 展开 / 复制等命令执行前再校验一次（菜单打开期间文档可能变化）。复制整块写带围栏的 markdown，复制 Mermaid 代码写纯源码；另存为在 Tauri 走系统 save dialog + fs，dev web 端降级为浏览器下载。
- **图片放大预览复用全局 `ImagePreviewLightbox`**：`editor/imageNodeView.ts` 在图片右上角 `.image-actions` 挂 `.image-edit-btn` 与 `.image-preview-btn`（统一悬停图片或选中态显现；阅读模式与 diff 视图隐藏编辑按钮、保留展开预览按钮；空态及加载失败后移除展开按钮）；点击时遍历当前文档收集全部有效图片（按展示 URL 去重）并定位到当前项，调用 `useImagePreviewStore().open()` 实现同文档多图 `← →` 切换，与文件树 / 资产面板预览体验一致。
- **图片右键菜单与 mermaid / table 同范式**：`plugins/imageContextMenu.ts` 拦截 `.velo-image-inline` 内的 `contextmenu`（编辑按钮、失败占位都算节点内），同样用 `view.nodeDOM(pos) === wrapper` 反查当前位置，空 `src` 的占位节点不接管。命令侧 `nodes/imageContextActions.ts` 复用现成能力：复制图片 / 文本走 `utils/clipboard`，另存为走 Tauri save dialog + `copyFile`（dev web 降级浏览器下载），编辑源码直接调 `imageEditPlugin` 的 `triggerImageEdit`。「删除图片文件」= `fs.remove` + 倒序删掉文档中所有同 `absPath` 的 image 节点（含引用式链接等不可靠判定的取舍：以解析后的绝对路径比对，宁可少删不误删），破坏性操作二次走 `useConfirmStore`。三个编辑器内右键菜单互斥，共用一份 `useContextMenu` 外部点击 / Escape / 滚动关闭。

### 性能

- **viewport 感知 + 增量 DecorationSet + 粘性**：`nodes/viewportPlugin.ts` 跟踪可见 doc pos 范围，滚动时 dispatch meta 通知下游；装饰只构建视口内 + buffer 或"已装饰过"（seenSet）的块，规避 widget 高度跳变引发的闪烁。
- **NodeView 延迟创建**：`nodes/lazyRender.ts` 用共享 IntersectionObserver 把 katex 渲染推到进视口（rootMargin 1000px），滚出销毁 DOM 并缓存 innerHTML；无 IO 环境同步立即渲染。
- **共享遍历**：`nodes/docScanCache.ts` 按 doc 对象身份缓存单次 `descendants()`，供各装饰插件共用（codeBlocks / frontmatters / headings / listItems / tocs / foldPlaceholders / footnoteReferences）。

### 表格

- **表操作一律整表 `replaceWith`**（`editor/shortcuts/commands/tableCommands.ts` 统一出口，内部拆分为 `table/{tableHelpers,tableRowColCommands,tableMoveNavCommands}.ts`）：splice 出新表再整体替换 + 光标定位补丁（用 `tmpDoc` 解析目标 cell 绝对 pos）。`to` 必须 = `tablePos + oldTableSize`（range end 是 exclusive）。
- **插表按新建节点引用定位 + 文末补空段**（`insertTable`）：`replaceSelectionWith(table)` 后按对象引用 `node === table` 反查 `tablePos`（避免文档上方已有表格时误定位到第一张表），落光标至 `tablePos + 4`（首行首列 cell）；若新表成为 `doc` 末尾唯一块则自动补尾随空 `paragraph`。WYSIWYG（`Mod-t` / 正文右键级联子菜单）与源码模式（CM6 `Mod-t`）共用 `components/editor/TableSizePicker.vue`（8×8 网格 + 方向键 + 底部数字输入）与 `tableInsert.ts`。
- **绕开 prosemirror-tables 的 `findTable`**：Velo 定制了 table 节点（`isolating:true`），官方 helper 按默认结构查找会失配。
- **`tableCellInputGuard` 必须在 `tableEditing` 之前**：CellSelection 下 PM 内置 keydown 的 `forceFlush()` 会把 CellSelection 覆盖成 TextSelection，守卫在 `handleDOMEvents.keydown` 阶段 preventDefault 跳过它。剪贴板键（Mod-c/v/x）不能 preventDefault，改在 forceFlush 前调 `domObserver.setCurSelection()`。
- **含表格的粘贴三种来源要分开**（`image/imageUploadPlugin.ts`）：Velo 自身复制（HTML 带 `data-pm-slice`）→ 放行给 PM 原生 round-trip；外部 markdown 文档（text/plain 有 markdown 特征）→ `fromMarkdown`；Excel / Sheets TSV → `parseTableFromHTML`。不能用"HTML 里有 `<table>`"一刀切判来源。
- **text/plain 粘贴必须注册 `clipboardTextParser`**：PM 默认 fallback 拆 `<p>` 后 `normalizeSiblings` 自动包 blockquote，再被 Fitter dropNode → 字符错位。`plugins/markdownPastePlugin.ts` 接管走 `fromMarkdown`。

### 输入、光标与模式

- **非文本位置自绘 caret**（`plugins/customCaret.ts`）：`view.coordsAtPos` 在非文本位置返回的 rect 不等于 Blink 实际 caret 高（文本位 = em-square，非文本位 = line box）。接管条件：collapsed、非 NodeSelection、非 composing、有焦点、落点 DOM 非文本节点；按 H≈F / H≈strutH / 其余三档决策。overlay 挂 `view.dom.parentNode`，不进 contentDOM 子树；并监听 `velo:table-layout-change` 与内部捕获 scroll，保证表格插入列后 `AutoWidthTableView` 锁定新列宽及横向滚动时自绘光标同帧对齐。
- **打字机居中 defer 到 rAF**：PM 的 `update()` 之后还会跑 `scrollToSelection` / `resetScrollPos`，同步 `scrollBy` 会被覆盖。
- **文末过滚留白与舒适区平滑滚屏**（`components/editor/{scrollMargins,smoothScroll}.ts` + `editor-base.css` / `editor-cm.css` + `composables/useScrollEdgeFade.ts`）：WYSIWYG（`.ProseMirror`）与源码模式（`.cm-content`）统一设 `padding-bottom: 32vh`（配合 `min-height: 100%` + `border-box`，短文档不出多余滚动条，长文档可将文末滚至视口中下舒适区；不启用 CM6 内置 `scrollPastEnd()` 以免短文档撑出整屏滚动条；Diff 视图 `.velo-diff-editor .ProseMirror` 自带 `padding: 2rem 4rem` 不受影响）。`computeEditorScrollMargins(viewportHeight)` 计算顶部 ≤ 64px（12%）、底部 ≤ 240px（28%）的动态舒适区边距：源码模式同步给 CM6 `EditorView.scrollMargins`；WYSIWYG 侧统一收口在 `useProseMirror.ts` 的 `handleScrollToSelection` 中按需计算，不覆盖 PM 默认 `scrollThreshold / scrollMargin`——单纯鼠标点击（`tr.getMeta('pointer')` 且未越 8px 拖选阈值）直接返 `true` 抑制滚动（点击底部 28%/顶部 12% 可见行、超长图片本体或其上边缘等跨出视口底边的大块节点均不跳滚），鼠标拖选时仅当指针贴近/越出视口 24px 边缘才返 `false` 放行给 PM 默认边缘滚屏（指针仍在视口中部时返 `true`，避免从下方上拖触碰顶边在视口外的长图时把图片顶边硬拉进视口），打字机模式开启时返 `false` 交由 `typewriterModePlugin` 居中，键盘输入/方向键/程序跳转走舒适区平滑追随（光标紧邻同段 `image` 之前时优先取前侧 `coordsAtPos(head, -1)` 并在舒适区内返 `true` 拦截 PM 回退的 `coordsAtPos(head, 1)`，防止同段长图前方连续键入上下抖动；其余场景纵向已在舒适区内时返 `false` 放行表格横向滚动）。WYSIWYG 侧舒适区滚屏与打字机模式（`typewriterMode.ts`）共用 140ms 可中断可重定向 cubic ease-out 平滑滚动器（`smoothScroll.ts`）：用户滚轮/触控/点击立即中断，跨度 > 1 屏或系统减少动画时直接瞬跳，切标签/归零前调用 `cancelSmoothScroll` 防残留动画回拉。`useScrollEdgeFade` 缓存并扣除内容元素的 `padding-bottom`，仅当真实内容延伸到视口下方时显示底部渐隐遮罩。
- **宽块级内容横向滚动统一接管**（`plugins/blockHorizontalScroll.ts` + `plugins/blockHorizontalScroll/{scrollTargets,hScrollOverlay,hScrollEdgeFade,shiftWheelScroll,dragAutoScroll}.ts`）：面向表格（`.tableWrapper`）、关闭自动换行的代码块与 Front Matter（`pre`）三类横向溢出块提供四件套能力：① **统一浮动横向滚动条 + 视口吸底**（`HScrollOverlay` 挂编辑器滚动容器外层 `.velo-hscroll-layer` `z:9`，零污染 PM DOM；仅在 `view.dom` 挂 `.velo-hscroll-managed` 时隐藏块原生横向条，导出 HTML 与 Diff 视图零受影响；块底在视口内时贴合块底，块底滚出视口下方时平滑吸在视口底边并避让右下 `StatusCapsule`，代码块开启行号时轨道左端退让至分割线右侧）；② **左右边缘动态视觉提示**（`HScrollEdgeFadeLayer` 独立挂 `.velo-hscroll-fade-layer` `z:3`，低于代码块悬浮胶囊 `z:4`、编辑器上下 `ScrollEdgeFade` `z:5` 与浮动滚动条 `z:9`，纵横交汇由 `ScrollEdgeFade` 统一收口；代码块采用同底色羽化渐隐并保留外角圆角且开启行号时左缘紧贴分割线右侧，表格采用极淡内阴影 + 边界发丝线兼容表头/hover/蓝选区，专注模式下同步随未聚焦块降透明度）；③ **`Shift + 滚轮` 原地横滚**（兼容驱动提前映射到 `deltaX` 与原生 `deltaY`，不干扰触控板无 `Shift` 横滑及 `Ctrl/Cmd` 缩放）；④ **左键拖选边缘持续 rAF 自动横滚**（解决 PM `MouseDown` `preventDefault` 禁用原生边缘滚屏且越出居中版心右缘后 `posAtCoords` 返 `null` 导致的选区冻结，统一覆盖 `code_block` / `frontmatter` 与宽表格 `CellSelection`，并在 `useProseMirror.ts` 的 `handleScrollToSelection` 中协调避免与 PM 横滚互抢，同时在键盘触发纵向舒适区滚动时补齐内层块横向追随）。
- **切标签滚动保留**：在 `tabSwitchToken` 的 `flush:'sync'` watch 里同步捕获旧标签 state 并 `view.updateState(cachedState)`；PM 侧滚动容器必须 `overflow-anchor: none`（`styles/index.scss`），否则浏览器 scroll-anchoring 回拉。
- **跨模式同步**（`components/crossModeSync.ts`）：切换前抓"文本锚点"，切换后用 token 序列 + LCS 对齐恢复光标与滚动，最佳努力。用 LCS 而非整窗子串：链接 URL、表格 `|`、分隔行等 token 只在一侧存在。
- **源码模式输入路径零全文高亮**（`src/components/editor/shikiCmPlugin.ts`）：docChanged 只做 `decorations.map(u.changes)` 平移；真正 tokenize 延迟到停止输入 / 滚动停下，且只算 visibleRanges + buffer；传给 shiki 的 `grammarContextCode` 必须按从文首配对追踪的围栏/frontmatter 状态判定（不能简单向前找最近一条 `` ``` ``，否则若命中上一代码块的闭合围栏会被 shiki 误判为新代码块开启，导致整屏正文变灰）。
- **缩放走 Webview `setZoom`**（`composables/useZoom.ts`），区别于 `editorStore.fontSize`（只改正文字号）。
- **只读模式**：`view.editable=false` 只挡用户输入，不挡 `appendTransaction` / NodeView 事件 —— 各交互入口（源码编辑、展开源码按钮）需自行 `if (view.editable)` 守卫；`linkClickPlugin` 在只读态普通点击不展开源码但仍须 `event.preventDefault()`，否则 Tauri WebView 会原生导航替换整个应用窗口。

### diff

- **WYSIWYG diff 独立于 `EditorInner`**：`WysiwygDiffView.vue` 是只读 PM 渲染，单独挂 `plugins/diffDecorationPlugin` 与 `linkClickPlugin`（复用只读态链接拦截与 Ctrl/Cmd 外链跳转），不复用 `allPlugins`。
- **整框 overlay 不进 `view.dom`**（`plugins/diffGroupFrames.ts`）：左右取版心，上下取组内所有顶层 DOM rect 并集（含 widget），挂到 `.velo-diff-editor`；CSS 没有"给一组兄弟套共同边框"的原语。
- **字符级新增下划线由 overlay 画**（`plugins/diffInlineUnderlines.ts`）：一条 `Decoration.inline` 会被 PM 在 code mark 边界拆段，`text-decoration` 在 code 胶囊 padding 处留缝；overlay 按同行连续区间画 2px 空 div。
- **跨视图单一真相源**：图片 src 解析 `utils/imageSrc.ts`、加载失败占位 `editor/imageErrorPlaceholder.ts`，主编辑器与 diff 预览共用。

### 其他

- **快捷键 declarative registry 与运行时自定义覆盖**（`src/utils/shortcuts.ts` + `src/stores/shortcuts.ts` + `editor/shortcuts/{registry,bindings}.ts`）：所有全局与编辑器快捷键的默认键位与元数据收口在 `utils/shortcuts.ts`，用户自定义覆盖（仅存 diff）经 `stores/shortcuts.ts` 持久化到 `velo-settings.json` 的 `shortcuts` 字段。PM 侧 `buildShortcutKeymap()` 返回动态 Plugin，按覆盖版本号按需重建 `keydownHandler`（不重建 `EditorState`、不丢 undo 栈）；CM6 源码模式通过 `Compartment` 响应覆盖变化；设置页录制期置 `shortcutsStore.isRecording = true`，全局捕获仍对浏览器热键调 `preventDefault` 防止 WebView 弹窗但放行给录制器。跨平台一律 `Mod-`。
- **新增暗色规则两处同步**：editor 走 `_editor-dark.scss` 的 `:is(.dark .velo-editor, .velo-editor.dark)`，导出走 `lib/export/exportStyles.scss`。
- **clipboard 统一走 `utils/clipboard.ts` 的 `writeClipboardText`**（Tauri clipboard-manager，失败回退 `navigator.clipboard`）。

## 附录：新增语法 checklist

一条新语法落地需要 check 涉及哪些层，避免遗漏。checklist 不是规约，多数简单语法只碰其中 2–3 个文件。

| # | 涉及层 | 文件 | 何时需要动 |
| --- | --- | --- | --- |
| 1 | schema | `editor/schema.ts` | 新增节点类型 / mark / attrs |
| 2 | NodeView / widget | `nodes/*.ts`、`image/imageNodeView.ts` | 需要特殊视觉（数学渲染 / mermaid SVG / checkbox / 链接源编辑） |
| 3 | remark 插件 | `plugins/remark*.ts` + `editor/markdownIO.ts` 的 `.use()` | mdast 树需重写或补缺 |
| 4 | markdownIO 双向 | `editor/markdownIO.ts` | 新节点进 `fromMarkdown` / `toMarkdown`；新 mark 在 `pmInlineToMdast` 加分支 |
| 5 | syntax registry | `syntax/{block,inline}/*.ts` + `syntax/index.ts` | 用户键入也要转 |
| 6 | ProseMirror 插件 | `EditorInner.vue` 的 `pluginEntries` + `plugins/order.ts` | 新装饰 / 行为插件；新增插件须同时在 `order.ts` 加 id |
| 7 | keymap | `EditorInner.vue` | 新快捷键（如 `$$` + Enter） |
| 8 | 测试 | `__tests__/*.ts` | 每条语法至少 1 happy + 1 反例；markdownIO 改动必加 round-trip |
| 9 | RELEASE_NOTES | `docs/RELEASE_NOTES.md` | 发版时把该语法的 feat / fix 按分组写入 |
| 10 | ARCHITECTURE | 本文件（必要时联动 `docs/ARCHITECTURE.md` 路由） | 跨节点依赖 / 触发时机反直觉 / 新黑名单维度 / 非显然取舍；纯模板化不需要改 |
| 11 | DECISIONS | `docs/DECISIONS.md` | 候选方案 ≥ 2 的"为什么走 X 不走 Y"，走 ADR 格式；普通语法不进 |

容易遗漏：第 5 列注册漏了等于静默失效且无警告；第 4 列只加 `fromMarkdown` 不加 `toMarkdown` 会在保存再加载后丢数据；第 10 列别过度——简单语法也写架构说明会稀释信号。

## 附录：TS class → SCSS 映射

ProseMirror 的 NodeView / Decoration / Plugin 在 TS 中命令式创建 DOM 并设 class，对应规则在 SCSS partial 中。class 名以 TS 为准，本表用于定位样式文件。

| TS 文件 | class 前缀 | SCSS partial |
| --- | --- | --- |
| `nodes/CodeHighlightWidget.ts`、`nodes/codeHighlight/*` | `velo-code-*`（header / capsule / fold / more / wrap / line / copy / active） | `editor-code.css` |
| `nodes/CodeLineNumberWidget.ts` | `velo-code-lineno*` | `_editor-code.scss` |
| `nodes/MermaidDecoration.ts`、`nodes/mermaid/*` | `mermaid-*` | `_mermaid.scss` |
| `nodes/MathNodeViews.ts` | `math-*` | `_math.scss` |
| `nodes/FootnoteNodeViews.ts` | `footnote-*` | `_footnote.scss` |
| `nodes/TaskListNodeView.ts` | `task-*` | `_editor-lists.scss` |
| `nodes/TocDecoration.ts` | `velo-toc-*` | `_editor-toc.scss` |
| `nodes/FoldDecoration.ts`、`nodes/fold/*`、`nodes/foldAnimation.ts` | `velo-fold-*` / `velo-folded` / `velo-fold-curtain*` | `editor-fold.css` |
| `nodes/FrontmatterNodeView.ts` | `velo-frontmatter*` / 复用 `velo-code-fold-*`、`velo-code-capsule-sep`、`velo-code-copy-btn` | `editor-frontmatter.css`、`editor-code.css` |
| `nodes/HtmlNodeView.ts`、`plugins/htmlSourceEdit.ts` | `velo-html-*` / `html-source-toggle-btn` | `_editor-html-blocks.scss` |
| `image/imageEditPlugin.ts`、`image/imageNodeView.ts` | `velo-image-*` | `_editor-image.scss` |
| `nodes/HrNodeView.ts` | `velo-hr` | `_editor-hr.scss` |
| `nodes/EmojiNodeView.ts`、`plugins/emojiSourceEdit.ts`、`plugins/emojiSuggest.ts` | `velo-emoji*` | `_editor-emoji.scss` |
| `editor/inlineSourceDecorations.ts`、`plugins/linkClick.ts`、`plugins/markSourceEdit.ts` | `velo-md-*`（`syntax` / `strong` / `em` / `strike` / `highlight` / `underline` / `sup` / `sub` / `code` / `link` / `link-url`） | `_editor-typography.scss`、`_editor-code.scss`、`_editor-dark.scss` |
| `plugins/charRefSourceEdit.ts`、`plugins/escapeSourceEdit.ts`、`plugins/slashCommand.ts`、`findreplace/findHighlight.ts`、`plugins/focusMode.ts` | `velo-char-ref-*` / `velo-escape-*` / `velo-slash-placeholder` / `velo-find-*` / `velo-focus-active` | `_editor-base.scss` |
| `plugins/tableInsertHandle.ts`、`plugins/tableHandle/*` | `velo-t-pick-handle` / `velo-t-insert-*` | `_editor-tables.scss` |
| `plugins/blockHorizontalScroll.ts`、`plugins/blockHorizontalScroll/*` | `velo-hscroll-*`（`managed` / `fade-layer` / `edge` / `layer` / `bar` / `thumb`） | `index.css`、`editor-base.css` |
| `nodes/CodeWrapPlugin.ts` | `data-velo-wrap`（属性） | `_editor-code.scss` |
