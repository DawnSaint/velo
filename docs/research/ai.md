# Velo AI 协作方向调研

> **文档性质**：Pre-Implementation 方向与架构调研（对应 [ROADMAP.md](../ROADMAP.md) 中的 `#ai-assist` 与 `#coherence-layer`）。
>
> **核心定位**：AI 时代，Markdown 正在从「人写的文档」演进为「**人机协作的共享协议层（Human-Agent Shared Surface）**」。Velo 不应卷入「右侧聊天框 + 续写/润色」红海，而应依托现有架构优势，成为 **AI 时代的本地 Markdown 审阅、批注与协作工作台**。
>
> **当前状态**：顶层方向与核心取舍已初步收敛，待选定首个落地切入点后展开对应专题细化调研。

---

## 1. 背景定位与错位优势

当前 90% 的编辑器 AI 集成都在做「侧边栏 Chat + 选中改写/续写」，但开发者、PM 与技术写作者手头已有 Claude Code、Cursor、Codex 等外部 Agent，并不缺另一个聊天框。当这些 Agent 修改长篇 Markdown（PRD、架构文档、文章、知识库）时，真正缺失的是**面向成稿的审阅与协作界面**——在 IDE 里看绿红源码行审阅长文体验极差。

对比全面向 Agent 开放的 Obsidian 等产品，Velo 具备两项明显的错位优势：

1. **无 Vault 绑架**：开发者的 `docs/`、PM 的项目文档散落在各个 Git 仓库中，无需为了写文档专门维护独立 Vault。Velo 双击即开、打开任意目录即工作区，天然契合项目制工作流。
2. **WYSIWYG 下的语义级 Diff**：Velo 已经具备 **Block Tree 语义 Diff**、高质量富文本渲染（表格、KaTeX 公式、Mermaid 图表）与 **`fs:watch` 外部变更监听**，天生擅长「像审阅成稿一样审阅 AI 的大段修改」。

---

## 2. 顶层路线对比与依赖评估：外部 Agent 协议 vs 内置 BYOK

| 路线 | 研发与包体积成本 | 长期维护负担 | 第三方依赖 | 适用场景 |
| --- | --- | --- | --- | --- |
| **拥抱外部 Agent**（开放 CLI / 轻量 MCP） | 低～中（Tauri Rust 端开放本地 IPC/CLI 暴露状态） | **极低**（不承担模型迭代、Token 计费、多文件 RAG 上下文） | 零或极轻（依托现有 Tauri 能力） | **重度任务**：跨多篇 PRD/架构文档重构、读代码写文档、全文审校 |
| **克制的 BYOK**（仅支持 OpenAI 兼容协议） | **很低**（原生 `fetch` + SSE 流式解析，约 300–500 行 TS，包体积 +0 KB） | 中低（聚焦少数固定场景的 Prompt 与交互态调优） | **零 SDK 依赖** | **文档内即时微操**：选中描述转表格/Mermaid、单条批注就地修订、局部审校 |

### 推荐策略

采用 **「Agent 协议优先 + 极简 BYOK 兜底」**：

- **重活外包**：读整个仓库、多轮推理、联网检索全部交由用户自己的外部 Agent；Velo 不做重型 RAG，也不做复杂聊天框。
- **轻量内置**：若未来引入 BYOK，仅保留 `Base URL + API Key + Model Name` 最小配置（一套 OpenAI-compatible 协议即可覆盖 OpenAI、DeepSeek、OpenRouter 及本地 Ollama），只服务编辑器内的结构化微操。

---

## 3. 四大能力方向与现有架构结合点

### 3.1 外部 Agent 改动的「富文本语义审阅工作台」（最高优先级）

- **富文本内联 Accept / Reject**：当外部 Agent 修改当前打开的 `.md` 文件时，用户可在带完整排版（表格、公式、Mermaid）的语义 Diff 视图中按块一键 **Accept / Reject / 退回修改**。
- **内容归因层（Authorship / Review Lens）**：解决「多轮改稿后分不清哪些段落尚未人工核实」的痛点。结合版本时间线与外部写入识别，提供可开关的审阅状态边线——外部/AI 新写入段落带浅色高亮，经人工编辑或点击「已确认」后消退。
- **架构结合点**：复用现有 `blockDiff` / `WysiwygDiffView`、`DiffOverviewRuler` 及 [document-io.md](../architecture/document-io.md) 中的 `fs:watch` 外部变更检测链路。

### 3.2 「批注驱动协作」+「本地 Agent 协议（CLI / MCP Bridge）」

人脑对文档的修改意图天然**锚定在具体段落**上，而非抽象的侧边栏对话。

- **行内批注闭环**：在文档任意选区添加批注（如「精简成三点」「补一个时序图」「与上文数据冲突」）→ 一键交给内置模型或通过本地协议暴露给外部 Agent → Agent 修订后回到语义 Diff 逐块 Accept → 批注自动 Resolve。
- **本地上下文桥接**：让外部 Agent 不再「盲人摸象」，通过轻量本地接口感知当前焦点文档、光标所在章节与选区、未解决批注，并支持以 **「建议修改（Proposed Edit）」** 而非直接覆写磁盘的方式推送到 Velo 审阅视图。
- **架构结合点**：复用 `Breadcrumbs`（`headingChainFromDoc`）与 `documentStore` 当前状态，依托 [tauri.md](../architecture/tauri.md) 既有的 CLI / single-instance 能力扩展。

### 3.3 AST 驱动的内置轻量智能（`#ai-assist`）

避开同质化的「润色/翻译/续写」，聚焦只有 ProseMirror 节点能力才能做好的场景：

- **块级结构化变形（Block Morphing）**：选中复杂逻辑描述 → 一键生成 Mermaid 流程图/时序图并作为节点嵌入；选中对比段落 → 无损转为 Markdown 表格；选中凌乱草稿 → 重排为结构化大纲。
- **挑刺模式（Critic / Red-Team Lens）**：定位为「苛刻的审稿人」而非「代写工具」。扫描全文并在边栏输出可点击跳转的问题列表（逻辑断层、前后术语不一致、论据缺失、段落重复）。

### 3.4 `AI Coherence Layer`（`#coherence-layer`）分步演进

不必等到远期一次性落地，可拆为三步渐进交付：

1. **Step 1（紧贴当前）**：将现有 Block Tree Diff 抽象为结构化变更数据（「在哪个标题路径下，增/删/改了什么类型的块」），先服务于 **AI 审阅工作台**。
2. **Step 2（中期）**：工作区级影响分析——修改核心文档（如 `ARCHITECTURE.md` 或主 PRD）时，结合全文搜索与结构化 Diff，提示工作区中引用了相关术语或章节的其他文档。
3. **Step 3（远期）**：将版本演进历史、批注记录与术语表沉淀为共享数据层，让任何接入 Velo 的 Agent 都能快速理解文档演进脉络。

---

## 4. 落地前的 4 个核心架构抉择

以投入产出比最高、辨识度最强的组合——**「外部 Agent 实时变更的富文本语义审阅」+「批注驱动修订闭环」+「轻量本地 Agent 接口」**——为例，进入实现前需拍板以下 4 项关键取舍：

### 抉择 1：外部 Agent 修改文件后，Velo 如何响应？

当前 [document-io.md](../architecture/document-io.md) 中 `checkExternalChange` 在 `!dirty` 状态下会直接**静默 reload**，用户难以察觉外部 Agent 究竟改了哪些段落。

| 候选方案 | 机制 | 优点 | 代价 |
| --- | --- | --- | --- |
| **方案 A：轻量胶囊 + 块级 Revert（倾向）** | 维持静默 reload 推进 `lastSavedContent`，同时自动保留变更前快照；顶部/状态栏弹出无打扰胶囊 `检测到外部修改 (+24 / -8) · [查看变更]`，点击进入语义 Diff 并支持单块 Revert | 零侵入现有 `lastSavedContent` 四入口红线，实现干净、无阻塞 | 非强制拦截，用户不点开即默认接受 |
| **方案 B：Staging 待定模式** | 开启审阅开关后，外部改动不直接落盘/替换正文，先进入待定对比层，逐块 Accept/Reject 后再写回 | 审阅控制力最强 | 显著增加 `dirty` / echo 哨兵 / 外部二次写入的状态机复杂度 |

### 抉择 2：行内批注（Inline Comments）存在哪里？

| 候选方案 | 存储方式 | 优点 | 代价 |
| --- | --- | --- | --- |
| **方案 A：写入 `.md` 原文** | HTML 注释（如 `<!-- @todo: ... -->`）或 CriticMarkup 语法 | 天然随文件与 Git 流转；**任何外部 Agent 零配置直接读文件即可看到批注并按批注修改** | 源码中会短暂留下注释标记（需在 Resolve 时清理） |
| **方案 B：Sidecar 旁路存储** | 存放在 `appDataDir` 或 `.velo/comments/` JSON，靠「标题路径 + 引用文本上下文」锚定到 ProseMirror Decoration | `.md` 原文 100% 纯净，不会把草稿批注带入 Git | 需解决外部编辑后的**文本锚点漂移（Text Quote Anchoring）**；外部 Agent 必须通过 CLI / MCP 或复制 Prompt 才能读取 |

> **取舍观察**：面向「个人 + AI 迭代草稿」的高频场景，临时指令流倾向方案 A（批注完让 AI 改，改完注释消失）；面向「长期审阅 / 团队评审」才强依赖方案 B 的纯净性。

### 抉择 3：局部 Accept / Reject 的最小原子粒度

| 粒度 | 评估 |
| --- | --- |
| **字符 / 词级（类似 Word 修订）** | **不推荐**。在 ProseMirror + Markdown canonical 往返（尤其涉及表格、嵌套列表、代码块）下做词级局部合并极易破坏 AST 结构，维护成本极高 |
| **顶层块级（推荐）** | **展示层**高亮字符级差异方便肉眼核对，**操作层**以顶层 Block（段落 / 列表 / 代码块 / 表格）为最小原子单位整块替换。与现有 Block Tree Diff 天生同构，绝不产出破损 Markdown |

### 抉择 4：与外部 Agent 的对接形态（CLI vs MCP）

当前主流 Coding Agent（如 Claude Code）调用 **CLI** 往往比长驻 **MCP** 更省上下文、更零配置：

- **轻量 CLI 优先**：依托 [tauri.md](../architecture/tauri.md) 现有的 single-instance 基础，暴露少量只读/交互子命令，例如：
  - `velo status`：输出当前激活工作区、打开的 Tab、焦点文件及光标所在标题链
  - `velo comments <file>`：输出目标文件所有未解决的行内批注及行号上下文
  - 配套一份约 20 行的 Skill 说明文件，即可让主流 Agent 零门槛联动。
- **本地 MCP Server（后续可选）**：若需要 Agent 主动向 Velo 推送「Proposed Edit」或双向订阅编辑事件，再在 Rust 端补充极薄的本地 MCP / IPC 通道。

---

## 5. 风险点

- **同步红线风险**：任何外部修改审阅机制都不得破坏 `documentStore` 现有的 `lastSavedContent` 更新顺序与 `echosToAccept` echo 哨兵语义，避免引入幽灵脏状态或误判冲突。
- **Markdown 往返噪音**：外部 Agent 写出的 Markdown 风格（列表符号、空行、表格对齐）可能与 Velo canonical 序列化存在细微差异，语义 Diff 需避免把纯格式噪音放大成「假变更」。
- **锚点漂移风险**：若批注走 Sidecar 路线，外部 Agent 大幅重写段落后可能导致批注失锚，需要明确降级展示策略（如归入「已失锚批注」列表）。
- **本地接口安全边界**：CLI / 本地 MCP 若支持写入或触发操作，需严格限定仅本机访问、校验工作区边界，避免越权读写任意路径。

---

## 6. 推荐路线与待定切入点

建议先从以下 3 个候选中拍板 **1 个**作为 Velo 迈向 AI 协作的第一个标志性能力，再为其补全细化方案与接口设计：

1. **外部修改感知 + 块级 Revert/Accept 审阅闭环**：投入最小、零新增外部协议，直接把现有 DiffView 升级为 AI 改稿审阅台。
2. **面向 AI 协作的行内批注系统**：在文档内划词下指令，打通「人批注 → AI 改稿 → 审阅 Resolve」体验闭环。
3. **Velo CLI / MCP 开放上下文接口**：先打通与外部 Agent 的上下文协议，让所有主流 Agent 感知 Velo 的编辑器状态。
