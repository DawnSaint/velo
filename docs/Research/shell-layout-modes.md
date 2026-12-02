# 双界面布局框架（云纸浮岛 `island` + 无界禅意 `zen`）可行性与架构调研

> **目标**：在 Velo 现有单套固定样式外壳基础上，引入可运行时无损切换的双界面布局框架——**云纸浮岛（`island`，默认）**与**无界禅意（`zen`）**，对齐现代桌面应用的清透留白审美，同时保留 Velo 多标签、本地文件树、双模编辑与工作区全能力。
>
> **核心结论**：
> 1. **与 `#theme-market` / `#theme-presets` 正交拆分**：本特性属于**「外壳空间拓扑层（Shell Layout）」**，负责侧栏推挤/悬浮关系、画布圆角浮岛/无边铺满形态及状态栏收敛位置；ROADMAP 远期的 `#theme-market` 属于**「纯数据视觉变量层（Design Tokens JSON）」**。两者解耦后，未来任何第三方颜色/排版 JSON 主题均可同时无缝作用于 `island` 与 `zen` 两套布局。
> 2. **单一 DOM 树原地变形**：严禁使用 `v-if` 拆出两套外壳模板。通过共性壳组件收敛（80% 内部结构合一）+ `<html data-layout="island|zen">` + Tailwind v4 `@custom-variant` 驱动剩余 20% 容器几何变化，实现切换时 ProseMirror / CodeMirror 实例与 `KeepAlive` 文件树**零销毁、零重载**。
> 3. **分阶段交付节奏**：默认进入 `island` 并优先完整落地阶段一；`zen` 放在阶段二跟进，多文档顶栏倾向「当前文档名下拉切换胶囊（极简）」方向（细部交互在阶段二动工前最终敲定），并先行接入左缘悬停自动滑出抽屉（Edge Peek）实测交互手感。

---

## 1. 背景与现状痛点

当前 Velo 外壳呈现典型的重型传统 IDE 结构，与现代轻量桌面工具（如 Antigravity / Craft / Linear）相比存在 5 处明显割裂：

1. **三明治灰框与左上角断层**：顶栏、左贴边功能轨、底栏均使用偏闷的冷灰（`#e9ebf0`）包围编辑区；激活态白色圆角 Tab（`#fbfbfd`）向下连通时恰好压在灰色侧栏（`#f3f4f8`）顶边正上方，造成左上角明显的色块错位断层。
2. **双左轨纵向切割过重**：`44px` `ActivityBar` + `200px+` `Sidebar` + `10px` 黑色线性渐变阴影分隔条（`.velo-splitter::before`）导致视觉重心左偏，呼吸感不足。
3. **贴边直角行与后缀噪音**：文件树选中行左右贴死侧栏边界（`0px` 圆角），且每条 Markdown 文件均叠加纸张图标与 `.md` 后缀，信息密度显乱。
4. **内置字体资产未在壳层启用**：`src/styles/_fonts.scss` 已打包 `Google Sans`、`Google Sans Code` 与 `Noto Sans SC`，但 `body` 仍回退至平台传统默认 UI 字体（如 Windows `Segoe UI`）。
5. **底部全宽状态栏割裂画布**：`28px` 通栏横贯窗口底部，削弱了纸张式写作的整体感。

---

## 2. 候选架构方案对比

| 维度 | A. 双套外壳组件树（`v-if` 切换两套 Shell） | B. 纯 CSS 变量覆盖（不动 DOM 与壳组件结构） | C. 单一 DOM 树 + `data-layout` 变体 + 共性壳收敛（推荐） |
| :--- | :--- | :--- | :--- |
| **编辑器 / 文件树状态保持** | **差**：切换触发 `ProseMirrorEditor` 与 `Sidebar` 卸载重挂，丢失 Undo 栈、滚动条位置与树节点缓存 | 好：不触发组件重建 | **好**：`<aside>` 与编辑区容器在同一 DOM 位置切换定位与圆角，实例 100% 保活 |
| **表达 `island` 与 `zen` 差异能力** | 强，但两套事件接线极易漂移 | **弱**：无法表达「左轨合入侧栏头」「状态栏拆分为侧栏底 + 右下胶囊」等结构重排 | **强**：共性重排一次到位，空间差异由 CSS 定位与轻量布局变体精确承载 |
| **`zen` 模式大文档性能** | 视具体分支而定 | 侧栏仍在文档流内，开合触发正文重排 | **极佳**：`zen` 下 `<aside>` 切为绝对定位浮层，开合与 Edge Peek 均零正文 reflow |
| **维护成本与测试面** | 高：`App.vue` 1600+ 行接线逻辑被迫双写 | 低，但达不到设计目标 | **低**：淘汰独立竖向 `ActivityBar` 与通栏 `StatusBar` 后，壳层代码反而更精简 |
| **与未来 `#theme-market` 兼容性** | 两套模板需分别维护颜色映射 | 好 | **极佳**：两套布局统一消费 `--surface-0..3` 海拔变量，JSON 皮肤一次注入双端生效 |

---

## 3. 第三方依赖评估

**零新增外部依赖**，全部基于现有技术栈原语完成：

- **样式变体引擎**：直接复用项目已接入的 Tailwind v4 `@custom-variant`（见 `src/styles/tailwind.css` 现有的 `@custom-variant dark`），零构建配置改动。
- **字体资源**：直接复用 `src/fonts/` 已内置的 `Google Sans`（~93KB）、`Google Sans Code`（~98KB）与 `Noto Sans SC`，安装包体积零增长。
- **图标资源**：直接复用现有 `@lucide/vue` 与内联几何徽标，无需额外图标库。

---

## 4. 视觉与交互设计基线沉淀

### 4.1 两套布局共享的基础焕新（统一底座）

- **壳层排印升级**：UI Chrome 全局字体切换为 `'Google Sans', 'Noto Sans SC', sans-serif`，统计数字、行列号、快捷键提示统一采用 `'Google Sans Code'` + `tabular-nums`（不改变编辑器文档正文的 `--md-font-family` 用户选配逻辑）。
- **清透微冷海拔色板**：
  - 亮色：`--surface-0: #F7F8FA`、`--surface-1: #F9FAFC`、`--surface-2: #FFFFFF`、`--surface-3: #FFFFFF`、`--surface-border: rgba(15, 23, 42, 0.065)`，选中胶囊采用克制的中性浅灰底（`#EAECEF`）配深灰字重，主色仅点缀焦点与关键主动作。
  - 暗色：`--surface-0: #111317`、`--surface-1: #151820`、`--surface-2: #181B22`、`--surface-3: #20242D`、`--surface-border: rgba(255, 255, 255, 0.07)`。
- **侧栏内核合一（`<Sidebar />`）**：
  - 顶部收纳原 `ActivityBar` 入口为紧凑水平分段胶囊（完整保留 `editorStore.visibleActivityBarItems` 的自定义顺序与右键显隐能力）。
  - 中部 `FileTree` 列表项增加左右内缩与圆角胶囊态（`rounded-lg`），弱化或默认隐藏普通 `.md` 后缀及冗余纸张图标（行内重命名时恢复完整文件名）。
  - 底部固定左置 `⚙ 设置` 入口、右置 `工作区路径切换器`（承接原 `StatusBar` 左侧职责）。
- **状态胶囊化（`<StatusCapsule />`）**：原底部通栏右侧的 `源码模式切换`、`阅读只读锁`、`未保存 Diff 入口`、`字数统计浮层`、`光标行列号` 聚合为紧凑胶囊组件。
- **欢迎空态与浮层语言**：无标签时的 `WelcomeDialog` 升级为居中品牌徽标 + 引导标题 + 双层同心圆角动作卡（新建 / 打开 / 最近文件）；命令面板同样对齐双层同心圆角卡片语言。

### 4.2 `island`（云纸浮岛，默认）vs `zen`（无界禅意）差异矩阵

| 维度 | `island`：云纸浮岛（阶段一优先交付，默认） | `zen`：无界禅意（阶段二交付） |
| :--- | :--- | :--- |
| **外框与主画布** | 窗口与左侧栏共处 `--surface-0` 无界浅底；右侧主编辑区为 `rounded-2xl` 独立纯白浮岛卡片，上/右/下留 `6–8px` 呼吸边距 | `--surface-0` 对齐 `--surface-2`（纯白 `#FFFFFF` / 暗黑 `#101215`），编辑区 `rounded-none border-0` 100% 无边铺满全窗 |
| **侧栏空间形态** | 通顶常驻分栏（`relative shrink-0`），配无阴影透明拖拽热区 `.velo-splitter`，彻底消除顶栏激活 Tab 压侧栏断层 | 脱离文档流的圆角毛玻璃悬浮抽屉（`position: absolute`，四周留白 + `--shadow-popover`），开合不推挤正文 |
| **侧栏唤出交互** | 左上角 `◧` 按钮 / 快捷键 / 拖拽 splitter 双阈值收起与重开 | 除左上角 `◧` 驻留开关外，收起态支持鼠标移至窗口左缘（`8–12px` 热区）自动滑出临时抽屉（**Edge Peek**） |
| **顶栏与多标签** | 右侧画布正上方平铺圆角胶囊 `TabBar`（激活态白底微描边胶囊，无竖向分割线） | 单行无框合一顶栏；多文档倾向采用**「当前文档名下拉切换胶囊（极简）」**（细部交互在阶段二实施前最终确认） |
| **状态胶囊位置** | 悬浮于白纸卡片右下角（键入时可适度降透明度退让） | 内联收纳至单行顶栏右侧（或按需与顶栏一同随连续键入自动淡出） |

---

## 5. 与现有架构的结合点

1. **状态与持久化（`src/stores/editor.ts` & `src/stores/persistence.ts`）**：
   - `editorStore` 新增全局 UI 偏好字段 `shellLayout: 'island' | 'zen'`（默认 `'island'`），纳入 `PersistedSettings['editor']` 的 `hydrateSettings`（非法值回退 `'island'`）与 `snapshotSettings`，不随工作区隔离。
2. **首帧定色镜像（`src/utils/themeBoot.ts` & `public/theme-boot.js`）**：
   - 沿用 `velo.theme-mode` 的同源镜像范式，新增 `localStorage['velo.shell-layout']`。
   - `public/theme-boot.js` 在外部 CSS 加载前同步读取 `themeMode × shellLayout`，写入 `document.documentElement.dataset.layout` 并按二维组合设定首帧 `root.style.backgroundColor`，消除冷启动浅灰与纯白之间的整页闪烁。
3. **样式分层与门禁（`src/styles/tailwind.css` & `src/styles/index.scss`）**：
   - `tailwind.css` 注册零特异性变体 `@custom-variant layout-island (&:where([data-layout="island"], [data-layout="island"] *))` 与 `@custom-variant layout-zen (...)`。
   - 所有色值变更收敛在 `index.scss` 的 `:root` / `.dark` / `[data-layout="zen"]` 海拔变量层，严守 `styles.md` 红线与 `lint:design-tokens` 棘轮门禁。
   - **导出隔离**：`src/lib/export/exportStyles.scss` 只 `@forward` 编辑器内容 partials，不引入 `index.scss` 的外壳变量与布局规则，HTML / PDF / DOCX / 图片导出不受任何影响。
4. **设置页与命令面板（`AppearanceGroup.vue` & `useCommandPaletteItems.ts`）**：
   - 外观设置分组顶部新增双布局缩略预览切换控件（利用 `SettingsPage` 现有的 `v-show` 全量挂载机制自动接入设置搜索索引）；命令面板新增一键切换布局命令。

---

## 6. 关键风险点与红线避坑

1. **`.velo-scroll` 浮动滚动条与 `backdrop-filter` / `transform` 的包含块冲突（高危）**：
   - **成因**：`FileTree`、`EditorOutline`、`WorkspaceSearchPanel`、`AssetPanel` 均使用 `v-velo-scroll` 指令，其 `.velo-scroll-thumb` 采用 `position: fixed` + 视口级 `getBoundingClientRect()` 坐标定位（见 `src/styles/index.scss` 注释约束：*容器及祖先无 transform*）。在 Chromium / WebView2 中，若给 `zen` 悬浮抽屉 `<aside>` 本身加 `backdrop-filter: blur(...)` 或保留非 `none` 的 `transform`，浏览器会将其变为 `fixed` 子元素的包含块，导致浮动滚动条坐标严重错位。
   - **规避**：`zen` 抽屉的毛玻璃效果必须放在 `<aside>` 内部的**独立绝对定位背景兄弟层**（`<div class="pointer-events-none absolute inset-0 -z-10 backdrop-blur-md ..." />`）上，避免成为 `<Sidebar>` 的祖先包含块；抽屉展开稳态必须保证 `transform: none`（动画用 `opacity` + `left` 或动画结束后清除 transform）。
2. **右上角 `WindowControls`（`z-[2000]`）的 Stacking Context 红线**：
   - **成因**：全屏 Teleport 弹窗（导出面板、PDF 预览、确认框、图片灯箱，`z-index: 1200–1400`）挂在 `body` 下，依赖 `WindowControls` 外层 `relative z-[2000]` 浮在遮罩之上以允许弹窗期间最小化/关闭窗口（见 `docs/architecture/styles.md` 关键取舍）。
   - **规避**：`island` 布局把顶栏放入右侧列容器后，**右侧列容器及局部 `header` 严禁创建独立 stacking context**（禁止加 `z-index`、`transform`、`isolation`、`backdrop-filter`），并保持遮罩内容 `pt-9.5` 顶栏避让高度一致。
3. **macOS Overlay 交通灯避让与跨平台窗口拖拽区交接**：
   - **成因**：macOS 下 `TitleBarStyle::Overlay` 的原生红黄绿交通灯固定浮在窗口左上角 `(0, 0)` 约 `78×38px` 区域；Windows / Linux 下 `decorations(false)` 完全依赖 `data-tauri-drag-region` 拖动窗口。
   - **规避**：`island` 模式下左侧栏通顶，侧栏展开时由侧栏顶行预留 `78px` 交通灯避让区，侧栏收起时无缝交接给右侧顶栏左端；两侧顶行空白处均须标记 `data-tauri-drag-region`。`zen` 模式下若启用键入顶栏淡出，仅降 `opacity` 而不禁用 `pointer-events`，确保窗口随时可拖拽。
4. **`zen` 模式 Edge Peek（左缘滑出）的误触与焦点竞争**：
   - **成因**：光标移向屏幕左侧其他窗口或操作侧栏内右键菜单/重命名输入框时，简单的 `mouseenter` / `mouseleave` 会导致抽屉频繁误弹或中途意外缩回。
   - **规避**：① 区分「点击 `◧` 驻留展开」与「左缘 `8–12px` 悬停 `180ms` 触发的临时 Peek」两态；② 当右键菜单（`FileTreeContextMenu` / `ActivityBarContextMenu`）打开或 `FileTree` 处于行内新建/重命名输入态时，锁定 Peek 抽屉禁止自动收起；③ 切换到 `island` 时立即复位 Peek 临时状态与定时器。
5. **侧栏拖拽重算与自动收起阈值的模式隔离**：
   - **成因**：`App.vue` 现有 `AUTO_COLLAPSE_BELOW (608px)` 与 `body.velo-dragging-sidebar` 编辑器宽度冻结逻辑均针对推挤式侧栏设计。
   - **规避**：splitter 渲染、拖拽冻结与窗口窄屏自动收起仅在 `shellLayout === 'island'` 下激活；`zen` 模式跳过窄屏强制收起（悬浮抽屉不占编辑区宽度）。

---

## 7. 推荐路线

1. **阶段一（优先交付 `island` 默认布局 + 双布局基础设施）**：
   - 先打通底层基础设施：`editorStore.shellLayout`、`theme-boot.js` 二维防闪同步、`tailwind.css` 布局变体、新一代 `--surface-*` 海拔色板与 `Google Sans` 壳层排印。
   - 完成共享壳组件重构（`<Sidebar>` 顶部水平分段胶囊 + 底栏设置/工作区切换、胶囊化 `FileTree`、`<StatusCapsule>`、新版 `WelcomeDialog`），率先交付完整打磨的 **`island`（云纸浮岛）** 默认体验，跑通全量测试与 `lint:design-tokens` 门禁。
2. **阶段二（交付 `zen` 无界禅意布局 + Edge Peek 调优）**：
   - 在阶段一稳定底座上，专项对齐 `zen` 顶栏「当前文档名下拉切换胶囊」的交互细节（多标签列表展示、未保存指示、关闭与新建操作），补齐 `zen` 变体样式与左缘悬停 Edge Peek 状态机，根据实机使用手感微调延迟阈值与过渡动效。
3. **远期衔接 `#theme-presets` / `#theme-market`**：
   - 保持布局枚举封闭在代码层，后续内置多主题预设与主题市场仅围绕纯 JSON Token Schema（表层色板、文档排版参数、代码块主题）建设，直接复用本阶段建立的海拔变量底座。
