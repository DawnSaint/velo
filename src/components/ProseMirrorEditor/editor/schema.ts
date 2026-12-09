// 基础 schema 装配。一处提供整套 ProseMirror schema(commonmark + gfm + 自定义节点)。
//
// 设计原则:
// - **自定义节点(math_inline / math_block / mermaid)只占 schema 槽位**,
//   parseDOM/toDOM 是占位,真正的渲染走 NodeView / Decoration.widget。
//   见 docs/architecture/editor.md 的 mermaid Decoration/widget 说明。
// - **list_item 一并合并 task list checked attr**。NodeView 在
//   TaskListNodeView.ts 里按 checked != null 分支渲染 checkbox。
//
// 不在这里:input rules、keymap、history —— 那些是 Plugin,不是 schema spec。

import { Schema } from 'prosemirror-model'
import type { NodeSpec, MarkSpec } from 'prosemirror-model'
import { tableNodes } from 'prosemirror-tables'

// ============================================================
//  Nodes
// ============================================================

const nodes: Record<string, NodeSpec> = {
  doc: {
    // frontmatter 可选首子,限定只能出现在文档开头且最多一个。
    // frontmatter 不属于 block 组,不会被 syntaxAutoFormat / setBlockType 误创建。
    content: 'frontmatter? block+',
  },

  // YAML / TOML Front Matter:文档首部 `---`(yaml) 或 `+++(toml)` 包裹的元数据块。
  // remark-frontmatter(['yaml','toml']) 解析为对应 mdast 节点,markdownIO 双向转成此
  // PM 节点,并通过 lang 属性记录种类(序列化时还原为对应 fence + shiki grammar)。
  // content:'text*' 让用户可直接在 WYSIWYG 编辑内容(同 code_block 范式);
  // code:true + marks:'' 同 code_block 隔离语义;defining + isolating 防跨节点合并。
  // NodeView(FrontmatterNodeView.ts)渲染 Typora 风格:标题栏 + styled code block。
  // 不设 group —— 不属于 block/inline,只通过 doc content 'frontmatter?' 出现。
  frontmatter: {
    content: 'text*',
    marks: '',
    defining: true,
    isolating: true,
    code: true,
    attrs: {
      // 种类:'yaml'(---) 或 'toml'(+++);决定序列化分隔符和 shiki 语法高亮 grammar。
      // 默认 'yaml' —— 兼容旧版无此属性的节点。
      lang: { default: 'yaml' },
    },
    parseDOM: [{
      tag: 'div[data-type="frontmatter"]',
      getAttrs: (dom: HTMLElement) => ({
        lang: dom.dataset.lang === 'toml' ? 'toml' : 'yaml',
      }),
      preserveWhitespace: 'full',
    }],
    toDOM: (node) => [
      'div',
      { 'data-type': 'frontmatter', 'data-lang': node.attrs.lang as string },
      0,
    ],
  },

  text: {
    group: 'inline',
  },

  paragraph: {
    content: 'inline*',
    group: 'block',
    parseDOM: [{ tag: 'p' }],
    toDOM: () => ['p', 0],
  },

  heading: {
    content: 'inline*',
    group: 'block',
    defining: true,
    attrs: {
      id: { default: '' },
      level: { default: 1 },
    },
    parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({
      tag: `h${level}`,
      getAttrs: (dom: HTMLElement) => ({ level, id: dom.id }),
    })),
    toDOM: (node) => {
      const id = (node.attrs.id as string)
        || (node.textContent || '').toLowerCase().trim().replace(/\s+/g, '-')
      return [`h${node.attrs.level}`, { id }, 0]
    },
  },

  blockquote: {
    content: 'block+',
    group: 'block',
    defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', 0],
  },

  // GitHub 风格警告框 / callout / admonition。
  // 由 plugins/remarkAlert.ts 在 mdast 阶段从 blockquote(首行 [!TYPE])改造而来;
  // toMarkdown 时反向写回 blockquote + [!TYPE] 文本前缀,保 GFM 可读性。
  // 5 种 variant:note / tip / important / warning / caution
  alert: {
    content: 'block+',
    group: 'block',
    defining: true,
    attrs: {
      variant: { default: 'note' },
    },
    parseDOM: [{
      tag: 'div[data-type="alert"]',
      getAttrs: (dom: HTMLElement) => ({
        variant: dom.dataset.variant ?? 'note',
      }),
    }],
    toDOM: (node) => [
      'div',
      {
        'data-type': 'alert',
        'data-variant': node.attrs.variant as string,
        'class': `velo-alert velo-alert-${node.attrs.variant}`,
      },
      0,
    ],
  },

  // TOC (Table of Contents):[TOC] 独占段落的渲染节点。
  // 由 nodes/TocDecoration.ts 的 Decoration.widget 接管真实渲染;
  // schema 只占槽位,toDOM 输出空 div。
  // 注意:不能加 atom: true —— setBlockType 要求目标类型是 textblock,
  // atom 类型会被拒绝(报 "Type given to setBlockType should be a textblock")。
  toc: {
    group: 'block',
    marks: '',
    parseDOM: [{
      tag: 'div[data-type="toc"]',
    }],
    toDOM: () => ['div', { 'data-type': 'toc' }],
  },

  bullet_list: {
    content: 'list_item+',
    group: 'block',
    attrs: {
      spread: { default: false },
    },
    parseDOM: [{
      tag: 'ul',
      getAttrs: (dom: HTMLElement) => ({
        spread: dom.dataset.spread === 'true',
      }),
    }],
    toDOM: (node) => ['ul', { 'data-spread': String(node.attrs.spread) }, 0],
  },

  ordered_list: {
    content: 'list_item+',
    group: 'block',
    attrs: {
      order: { default: 1 },
      spread: { default: false },
    },
    parseDOM: [{
      tag: 'ol',
      getAttrs: (dom: HTMLElement) => ({
        spread: dom.dataset.spread === 'true',
        order: dom.hasAttribute('start') ? Number(dom.getAttribute('start')) : 1,
      }),
    }],
    toDOM: (node) => {
      const order = node.attrs.order as number
      const attrs: Record<string, string> = { 'data-spread': String(node.attrs.spread) }
      if (order !== 1) attrs.start = String(order)
      return ['ol', attrs, 0]
    },
  },

  list_item: {
    group: 'list_item',
    content: 'paragraph block*',
    defining: true,
    attrs: {
      label: { default: '•' },
      listType: { default: 'bullet' },
      spread: { default: true },
      // task list 扩展:null = 普通项 / true = 已勾选 / false = 未勾选
      // TaskListNodeView 按 checked != null 分支渲染 checkbox
      checked: { default: null },
    },
    parseDOM: [
      // task 项优先匹配
      {
        tag: 'li[data-item-type="task"]',
        getAttrs: (dom: HTMLElement) => ({
          label: dom.dataset.label,
          listType: dom.dataset.listType,
          spread: dom.dataset.spread === 'true',
          checked: dom.dataset.checked
            ? dom.dataset.checked === 'true'
            : null,
        }),
      },
      {
        tag: 'li',
        getAttrs: (dom: HTMLElement) => ({
          label: dom.dataset.label,
          listType: dom.dataset.listType,
          spread: dom.dataset.spread === 'true',
        }),
      },
    ],
    toDOM: (node) => {
      const checked = node.attrs.checked as boolean | null
      const baseAttrs: Record<string, string> = {
        'data-label': node.attrs.label as string,
        'data-list-type': node.attrs.listType as string,
        'data-spread': String(node.attrs.spread),
      }
      if (checked != null) {
        return ['li', {
          ...baseAttrs,
          'data-item-type': 'task',
          'data-checked': String(checked),
        }, 0]
      }
      return ['li', baseAttrs, 0]
    },
  },

  code_block: {
    content: 'text*',
    group: 'block',
    marks: '',
    defining: true,
    code: true,
    attrs: {
      language: { default: '' },
    },
    parseDOM: [{
      tag: 'pre',
      preserveWhitespace: 'full',
      getAttrs: (dom: HTMLElement) => ({
        language: dom.dataset.language ?? '',
      }),
    }],
    toDOM: (node) => {
      const language = node.attrs.language as string
      // velo-code-block class:CSS 懒加载高度预留的锚点(_editor-code.scss)。
      // 只标 schema 渲染的 code_block pre,不波及 frontmatter / html_block
      // NodeView 内部的 pre(它们没有 code header widget,预留会加错)。
      const preAttrs: Record<string, string> = { class: 'velo-code-block' }
      if (language) preAttrs['data-language'] = language
      return ['pre', preAttrs, ['code', {}, 0]]
    },
  },

  // fold_placeholder:折叠占位符 `...`。v0.7.2 改为真实 inline atom 节点
  // (之前是 Decoration.widget,widget 无法让光标停在两侧、无法被划选)。
  // 作为真实节点,光标可自然停在前后、可被 TextSelection 覆盖、删除时连同
  // 折叠内容一起删。toMarkdown 跳过(不序列化),fromMarkdown 不产出(非
  // markdown 语法)。折叠/展开时由 FoldDecoration plugin 插入/删除,不进
  // history(addToHistory:false)。isFoldable 节点(heading/list_item)的
  // content 是 'inline*',fold_placeholder 属于 inline group 可自然进入。
  fold_placeholder: {
    inline: true,
    group: 'inline',
    atom: true,
    selectable: false,
    marks: '',
    parseDOM: [{ tag: 'span[data-type="fold-placeholder"]' }],
    toDOM: () => ['span', { 'data-type': 'fold-placeholder', class: 'velo-fold-placeholder', contenteditable: 'false' }, '...'],
  },

  hardbreak: {
    inline: true,
    group: 'inline',
    selectable: false,
    attrs: {
      isInline: { default: false },
      // hard=true: 来自 mdast break(`\\\n` / `  \n`),序列化为 mdast break
      // hard=false: 来自 text `\n`(soft break),序列化为裸 `\n`
      hard: { default: false },
    },
    parseDOM: [
      { tag: 'br' },
      { tag: 'span[data-type="hardbreak"]', getAttrs: () => ({ isInline: true }) },
    ],
    toDOM: (node) => node.attrs.isInline ? ['span', {}, ' '] : ['br'],
    leafText: () => '\n',
  },

  hr: {
    group: 'block',
    // 可选中 + 整块删除:走 block+atom 三件套(selectable + atom + defining),
    // 与 image / math_block 同范式,让 imageKeymap 的 select-then-delete 路径
    // 一并覆盖 hr。NodeView 在 nodes/HrNodeView.ts。
    selectable: true,
    atom: true,
    defining: true,
    parseDOM: [{ tag: 'hr' }],
    toDOM: () => ['hr'],
  },

  image: {
    inline: true,
    group: 'inline',
    selectable: true,
    draggable: true,
    marks: '',
    atom: true,
    defining: true,
    isolating: true,
    attrs: {
      src: { default: '' },
      alt: { default: '' },
      title: { default: '' },
      // true = 来源于 HTML `<img>` 标签,序列化时写回 `<img>` 而非 `![]()`。
      // 不进 toDOM(纯序列化元数据,不影响渲染)。
      htmlSource: { default: false },
      // htmlSource=true 时存储 src/alt/title 之外的额外 HTML 属性(width/style 等),
      // toDOM 展开到 img 标签让 width 等视觉效果生效;序列化时写回 <img>。
      // null = 无额外属性(markdown image 或纯 src/alt/title 的 html image)。
      htmlAttrs: { default: null },
    },
    parseDOM: [{
      tag: 'img[src]',
      getAttrs: (dom: HTMLElement) => ({
        src: dom.getAttribute('src') || '',
        alt: dom.getAttribute('alt') || '',
        title: dom.getAttribute('title') || dom.getAttribute('alt') || '',
        htmlSource: false,
        htmlAttrs: null,
      }),
    }],
    toDOM: (node) => {
      // htmlSource / htmlAttrs 是序列化元数据,htmlAttrs 需展开到 DOM
      const { htmlSource: _htmlSource, htmlAttrs, ...domAttrs } = node.attrs
      if (htmlAttrs) Object.assign(domAttrs, htmlAttrs)
      return ['img', domAttrs]
    },
  },

  // ============================================================
  //  GFM 扩展节点
  // ============================================================

  // 脚注 definition 的 label 现在是 footnote_label 节点的 text content(非 attrs),
  // 与 footnote_reference 同范式(见 editor.md 红线「脚注编号不写回 label」)。
  // 改之前 label 在 attrs.label + NodeView 自管一个不在 contentDOM 子树里的 labelSpan
  // (input/keydown 同步),PM 看不到 labelSpan → 点击 label 时 PM 默认把光标推进
  // 到最近的 content 子树 = 描述段前,Backspace/Delete 删错位置。
  // 把 label 拆成 footnote_label 节点(content:'text*')作为强制首子,PM 接管
  // label 文本编辑(光标自然进入、selection 正确)。
  // 序列化:toMarkdown 从 firstChild.textContent 读 identifier;parseDOM
  // 通过 <dt> 反向解析回 footnote_label。<dl> 整体作为 contentElement 让 PM
  // 解析 <dt>(→ footnote_label) + <dd>(→ paragraph) 两个 block 兄弟节点。
  footnote_definition: {
    group: 'block',
    content: 'footnote_label block+',
    defining: true,
    parseDOM: [{
      tag: 'dl[data-type="footnote_definition"]',
      contentElement: 'dl',
    }],
    toDOM: (node) => {
      const label = node.firstChild?.textContent ?? ''
      return [
        'dl',
        { 'data-label': label, 'data-type': 'footnote_definition' },
        0,
      ]
    },
  },

  // footnote_definition 的强制首子:承载 label 文本(content:'text*')。
  // 与 footnote_reference 同范式 —— 文本由 PM 接管,NodeView 不需要自管 input。
  // 不用 inline:true(它是 block,与 definition 同一行 flex 排版由 SCSS 处理);
  // 不用 marks:''(让 label text 能带 mark)。
  footnote_label: {
    group: 'block',
    content: 'text*',
    parseDOM: [{ tag: 'dt' }],
    toDOM: () => ['dt', 0],
  },

  footnote_reference: {
    group: 'inline',
    inline: true,
    // 不设 atom —— PM selection 能进入 sup 内的 text,逐字符编辑 label。
    // 之前用 atom + contentEditable sup 的方案在 ProseMirror 的 contentEditable
    // (view.dom) 内拿不到独立 focus(contentEditable 嵌套 selection 统一由外层
    // 管理),导致 sup 上的 keydown/beforeinput listener 全部不触发,Backspace
    // 被 PM 按 selection(sup 外)处理 → "删错位置"。去 atom 后 label 作为 text
    // content 由 PM 接管,光标自然进入,不需要 contentEditable / 事件隔离补丁。
    // label 合法性(不能含空白/])靠 toMarkdown 自然惩罚(含非法字符时 remark
    // 解析不回 footnote,round-trip 后变普通文本)。
    content: 'text*',
    marks: '',
    parseDOM: [{
      tag: 'sup[data-type="footnote_reference"]',
      // priority 必须高于 superscript mark 的 `sup` 通用规则(默认 50),否则
      // 粘贴 <sup data-type="footnote_reference"> 时 DOMParser.matchTag 先命中
      // superscript mark(mark 规则在 schemaRules 里先于 node 插入、同优先级时
      // 排在前),脚注被吞成带 superscript mark 的普通文本,丢失 .footnote-ref-node
      // 样式与 Ctrl+click 跳转功能。
      priority: 100,
    }],
    toDOM: () => [
      'sup',
      { 'data-type': 'footnote_reference', class: 'footnote-ref-node' },
      0,
    ],
  },

  // ============================================================
  //  自定义节点(math)—— 见各 NodeView 文件
  // ============================================================

  // math_inline:LaTeX 行内公式。Obsidian/Typora 风格:source 是 node 的 text content
  // (非 atom),NodeView 显式渲染两端的 `$` 分隔符 + katex 预览;光标进入时切到
  // edit 模式显示 source,光标离开时切到 display 模式只显示预览 —— 与
  // footnote_reference "label as text content" 修复同范式(contentDOM 由 PM 接管,
  // 选区自然进入节点内,Backspace/Delete 按节点内 selection 处理)。
  //
  // 之前 `atom: true` 的设计:NodeView 自己挂 input/textarea 做编辑,blur 后销毁编辑
  // 壳重渲染 —— 用户感知"显式输入框",与"光标进入即编辑、离开即预览"的现代编辑器
  // 体验割裂;NodeView 还要自管 stopEvent / isolateInput / 异步 stale-check 一堆补丁
  // (editor.md 关键取舍「需逐字符编辑的 inline 节点不要做 atom + contentEditable」)。
  // 去 atom 后这些补丁一并消失。
  //
  // 保留 `code: true` —— 选区不可"跨" math_inline(防止从外部文本选到公式中间
  // 又从公式中间选到外部文本,与 footnote_reference 同形)。
  // 保留 `marks: ''` —— source text 不参与外部 mark 继承。
  math_inline: {
    group: 'inline',
    inline: true,
    atom: false,
    content: 'text*',
    marks: '',
    code: true,
    parseDOM: [{
      tag: 'span[data-type="math_inline"]',
      preserveWhitespace: 'full',
    }],
    toDOM: () => ['span', { 'data-type': 'math_inline' }, 0],
  },

  // PM 直接管理源码文本(含 `$$` 分隔符),与 math_inline / footnote_reference
  // 同范式。NodeView 渲染两态:display(光标在外)只显示 katex 预览,edit(光标在内)
  // 显示 source + 预览。不再需要 textarea 编辑壳。
  //
  // content 含首尾 `$$`(如 `$$x^2$$`),序列化时剥离首尾 $ 得纯 source 给 mdast math.value;
  // 反序列化时在 source 前后补 `$$` 包裹回 content。
  // marks:'' + code:true 隔离语义(选区不跨节点、mark 不继承),与 math_inline 一致。
  math_block: {
    group: 'block',
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    isolating: true,
    parseDOM: [{
      tag: 'div[data-type="math_block"]',
      preserveWhitespace: 'full',
    }],
    toDOM: () => ['div', { 'data-type': 'math_block' }, 0],
  },

  // mermaid 节点已废弃(v0.4.6+ 走 code_block { language: 'mermaid' },与其他 fenced
  // code 同管线;MermaidDecoration widget 扫描 code_block 渲染 SVG / 编辑壳)。

  // html_block / html_inline:atom 节点,attrs.value 存原始 HTML 字符串。
  // toDOM 输出占位(数据传递),真实渲染由 nodes/HtmlNodeView.ts 的 NodeView
  // 用 DOMPurify sanitize 后 innerHTML 写入。
  // 与 math_block / math_inline 同形态。
  html_block: {
    group: 'block',
    atom: true,
    isolating: true,
    defining: true,
    marks: '',
    attrs: {
      value: { default: '' },
    },
    parseDOM: [{
      tag: 'div[data-type="html_block"]',
      preserveWhitespace: 'full',
      getAttrs: (dom: HTMLElement) => ({ value: dom.dataset.value ?? '' }),
    }],
    toDOM: (node) => [
      'div',
      { 'data-type': 'html_block', 'data-value': node.attrs.value as string },
    ],
  },

  html_inline: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: {
      value: { default: '' },
    },
    parseDOM: [{
      tag: 'span[data-type="html_inline"]',
      getAttrs: (dom: HTMLElement) => ({ value: dom.dataset.value ?? '' }),
    }],
    toDOM: (node) => [
      'span',
      { 'data-type': 'html_inline', 'data-value': node.attrs.value as string },
    ],
  },

  // emoji 短码(:smile: → 😄):inline atom 节点,attrs.shortcode 存短码名。
  // 与 image / html_inline 同范式:atom 不可内部编辑,选中后 Backspace 整块删。
  // NodeView 查 node-emoji 表把 shortcode 转 Unicode emoji char 渲染到 <span>。
  // toMarkdown 输出 `:shortcode:`(短码可逆,round-trip idempotent)。
  emoji: {
    inline: true,
    group: 'inline',
    atom: true,
    selectable: true,
    marks: '',
    attrs: {
      shortcode: { default: '' },
    },
    parseDOM: [{
      tag: 'span[data-type="emoji"]',
      getAttrs: (dom: HTMLElement) => ({
        shortcode: dom.dataset.shortcode ?? '',
      }),
    }],
    toDOM: (node) => [
      'span',
      {
        'data-type': 'emoji',
        'data-shortcode': node.attrs.shortcode as string,
      },
    ],
  },

  // ============================================================
  //  Tables (gfm) —— 用 prosemirror-tables 的 tableNodes 工厂
  // ============================================================

  ...tableNodes({
    tableGroup: 'block',
    cellContent: 'paragraph',
    cellAttributes: {
      alignment: {
        default: 'left',
        getFromDOM: (dom) => (dom as HTMLElement).style.textAlign || 'left',
        setDOMAttr: (value, attrs) => {
          attrs.style = `text-align: ${value || 'left'}`
        },
      },
    },
  }),
}

// tableNodes 默认 content 是 'table_row+',需要替换成头行优先。
// 同时新增 table_header_row 节点(prosemirror-tables 默认无)。
// 注意:改为 table_row*(而非 table_row+),允许"仅保留 header + 0 body 行"的表格
// (对齐 Typora 行为)。所有命令对 body 行的操作须兼容 bodyCount === 0 的场景。
nodes.table = {
  ...nodes.table,
  content: 'table_header_row table_row*',
  isolating: true,
}

nodes.table_header_row = {
  content: '(table_header)*',
  tableRole: 'row',
  parseDOM: [
    { tag: 'tr[data-is-header]' },
    {
      tag: 'tr',
      getAttrs: (dom: HTMLElement) =>
        dom.querySelector('th') ? {} : false,
    },
  ],
  toDOM: () => ['tr', { 'data-is-header': 'true' }, 0],
}

nodes.table_row = {
  ...nodes.table_row,
  content: '(table_cell)*',
  // table_row 在 OrderedMap 里排在 table_header_row 之前,裸 {tag:'tr'} 会先抢走
  // 带 data-is-header / 含 <th> 的头行,DOMParser 于是把 <tr>/<th> 拆到顶层,
  // HTML round-trip 后的表格断裂成「空 table + 散落 row/cell」。排除头行让规则
  // 落到 table_header_row,复制含表格的多块内容才能完整还原。
  parseDOM: [{
    tag: 'tr',
    getAttrs: (dom: HTMLElement) =>
      dom.hasAttribute('data-is-header') || dom.querySelector('th') ? false : {},
  }],
}

// ============================================================
//  Marks
// ============================================================

const marks: Record<string, MarkSpec> = {
  code: {
    code: true,
    parseDOM: [{ tag: 'code' }],
    toDOM: () => ['code'],
    // 仅同类互斥，不排斥外层容器 mark（CommonMark 允许 ``[`code`](url)`` / ``**`code`**``；
    // 反引号内部的语法转换与快捷键由 syntaxAutoFormat / markCommands 显式拦截）
    excludes: 'code',
  },

  emphasis: {
    attrs: {
      // marker 字段决定序列化时用 `*` 还是 `_`;UI 默认 `*`
      marker: { default: '*' },
    },
    parseDOM: [
      { tag: 'i' },
      { tag: 'em' },
      { style: 'font-style', getAttrs: v => v === 'italic' && null },
    ],
    toDOM: () => ['em', 0],
  },

  strong: {
    attrs: {
      marker: { default: '*' },
    },
    parseDOM: [
      { tag: 'b', getAttrs: (node: HTMLElement) => node.style.fontWeight !== 'normal' && null },
      { tag: 'strong' },
      { style: 'font-weight=400', clearMark: m => m.type.name === 'strong' },
      { style: 'font-weight', getAttrs: (v: string) => /^(bold(er)?|[5-9]\d{2,})$/.test(v) && null },
    ],
    toDOM: () => ['strong', 0],
  },

  link: {
    attrs: {
      href: {},
      title: { default: null },
    },
    // inclusive: false —— 光标在 link 边界输入新字符时不继承 link mark
    // 否则用户在链接末尾打字会变成链接的一部分(蓝色 + 可点击)
    inclusive: false,
    parseDOM: [{
      tag: 'a[href]',
      getAttrs: (dom: HTMLElement) => ({
        href: dom.getAttribute('href'),
        title: dom.getAttribute('title'),
      }),
    }],
    toDOM: (mark) => ['a', { ...mark.attrs }],
  },

  strike_through: {
    parseDOM: [
      { tag: 'del' },
      { style: 'text-decoration', getAttrs: v => v === 'line-through' && null },
    ],
    toDOM: () => ['del', 0],
  },

  // ==xxx== 高亮。toDOM 用原生 <mark>,复用 _editor-typography.scss:108
  // 已有的 #fff3a3 黄色背景。从 markdown 文本解析时,==xxx== 不在 GFM 范围,
  // 由 markdownIO 的 fromMarkdown 端做文本后处理切三段(前/带 highlight/后)。
  highlight: {
    parseDOM: [{ tag: 'mark' }],
    toDOM: () => ['mark', 0],
  },

  // <u>text</u> 下划线。parseDOM/toDOM 走原生 <u> 标签。
  // mdast 阶段由 remarkUnderline 把 <u> html 节点对重写为 underline 节点;
  // markdownIO 双向:fromMarkdown underline 节点 → text + underline mark;
  // toMarkdown underline mark → <u> html 节点(同 highlight 走 html 边界)。
  underline: {
    parseDOM: [{ tag: 'u' }],
    toDOM: () => ['u', 0],
  },

  // ^text^ 上标。Obsidian / Logseq / Pandoc 风格。
  // `^` 不与 math 冲突(math 用 `$` 包裹,行内 `$x^2$` 的 `^` 在 `$` 内,
  // 而 superscript 正则要求 `^` 在行内非 `$` 上下文——实际由 syntaxAutoFormat
  // 的 inline 扫描 + remarkSupSub 的 mdast 重写共同保证,`$x^2$` 先被 math_inline
  // 吃掉不会留给 sup)。
  // 闭口后不挡 `]`(允许 `[^1^]` 类 footnote 相邻场景误匹配,footnote 实际
  // 由 `[^id]` 正则先抢,且 id 不含 `^`,无冲突)。
  superscript: {
    parseDOM: [{ tag: 'sup' }],
    toDOM: () => ['sup', 0],
  },

  // ~text~ 下标。Obsidian / Logseq / Pandoc 风格。
  // 单 `~` 表下标,双 `~~` 表删除线(strike 走 `~~`,见 syntax/inline/strike.ts)。
  // 这是 breaking change:旧版 `~text~` 是删除线,改版后变下标。
  subscript: {
    parseDOM: [{ tag: 'sub' }],
    toDOM: () => ['sub', 0],
  },

  // 字符实体引用(&#x20; / &nbsp; ...)。PM text 存解码后的字符,segments 记原文的
  // 实体字面量,让 toMarkdown 原样写回、查找能命中字面量、源码态能临时显示字面量。
  // inclusive:false —— 边界打字不继承,新字符不会被误当实体的一部分。
  char_ref: {
    attrs: {
      segments: { default: [] as { raw: string, text: string }[] },
    },
    inclusive: false,
    toDOM: () => ['span', 0],
  },

  // Markdown 反斜杠转义(\* / \[ / \\ / \_ ...)。PM text 存转义后的实际字符,
  // 默认展示字符本身,光标移入/点击时由 escapeSourceEditPlugin 展开为源码 `\<char>`。
  // inclusive:false —— 边界打字不继承,新输入不会被当成转义字符。
  escape: {
    inclusive: false,
    parseDOM: [{ tag: 'span[data-escape]' }],
    toDOM: () => ['span', { 'data-escape': '' }, 0],
  },
}

// ============================================================
//  导出 Schema 实例
// ============================================================

export const schema = new Schema({ nodes, marks })

// 类型别名 —— 方便 NodeView / 插件代码引用统一类型
export type VeloSchema = typeof schema
