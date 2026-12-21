// Round-trip 测试:fromMarkdown(md) → doc → toMarkdown(doc) → md',
// 比较 normalize(md) === normalize(md')。
//
// normalize 容忍合理的格式漂移:
// - 末尾换行
// - 多个连续空行 → 单空行
// - 中间空白(remark stringify 可能会规整 list 项前的缩进)
//
// 这个测试是 Phase 1 的成功判据。任一 sample 失败都说明 markdownIO 还没收敛,
// 不能进 Phase 2(EditorInner 接入)。

import { describe, expect, it } from 'vitest'
import type { Node } from 'prosemirror-model'
import { fromMarkdown, fromMarkdownWithBaseline, toMarkdown } from '../editor/markdownIO'
import { schema } from '../editor/schema'

function normalize(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')   // 行尾空白
    .replace(/\n{3,}/g, '\n\n') // 多空行折叠
    // 表格列宽对齐空格折叠:`| a  | b  |` → `| a | b |`
    // remark-gfm stringify 会对齐列宽,这是合理格式化,不算语义漂移
    .replace(/\|[ \t]+/g, '| ')
    .replace(/[ \t]+\|/g, ' |')
    .trim()
}

const samples: Array<{ name: string, md: string }> = [
  {
    name: '纯段落',
    md: 'Hello world.',
  },
  {
    name: '标题 1-3 级',
    md: '# H1\n\n## H2\n\n### H3',
  },
  {
    name: '强调:bold / italic / strike',
    md: '**bold** _italic_ ~~strike~~',
  },
  {
    name: '下划线 underline',
    md: '<u>underlined</u> and <u>nested **bold**</u>',
  },
  {
    name: '行内 code 与链接',
    md: 'Use `npm install` to add [the package](https://example.com).',
  },
  {
    name: '代码块',
    md: '```js\nconst x = 1\nconsole.log(x)\n```',
  },
  {
    name: '列表 + 任务',
    md: '- normal item\n- [ ] todo\n- [x] done',
  },
  {
    name: '表格',
    md: '| a | b |\n| - | - |\n| 1 | 2 |',
  },
  {
    name: 'mermaid',
    md: '```mermaid\ngraph TD\n  A --> B\n```',
  },
  {
    name: '行内公式 + 块级公式',
    md: 'Energy: $E=mc^2$\n\n$$\nx^2 + y^2 = z^2\n$$',
  },
  {
    name: '脚注',
    md: 'See note[^a].\n\n[^a]: This is the note.',
  },
  {
    name: '警告框 NOTE',
    md: '> [!NOTE]\n> Quick note about something.',
  },
  {
    name: '警告框 WARNING + 多行',
    md: '> [!WARNING]\n> First line.\n>\n> Second paragraph.',
  },
  {
    name: 'HTML 块级 details',
    md: '<details><summary>Click</summary>\n\nHidden content.\n\n</details>',
  },
  {
    name: 'HTML 行内 kbd',
    md: 'Press <kbd>Ctrl+C</kbd> to copy.',
  },
  {
    // 块级 details 嵌 summary + 行内 abbr —— 对齐 src/assets/sample.md 实际写法
    name: 'HTML 块级 details + 行内 abbr',
    md: '<details>\n<summary>点击展开</summary>\n带标题的缩写：<abbr title="Cascading Style Sheets">CSS</abbr>\n</details>',
  },
  {
    name: 'TOC marker',
    md: '[TOC]',
  },
  {
    // TOC 前后有空行也要 round-trip 正常
    name: 'TOC marker with surrounding blank lines',
    md: 'hello\n\n[TOC]\n\nworld',
  },
  {
    // hr:block+atom 节点无 attrs,round-trip 严格 idempotent。
    name: '分割线 hr',
    md: 'above\n\n---\n\nbelow',
  },
  {
    // 独立 <img> 标签(仅 src/alt/title)→ image 节点(htmlSource),
    // 序列化写回 <img> 而非 ![](),不规范化为 markdown 语法
    name: 'HTML 独立 img → image 节点 round-trip',
    md: '<img src="pic.png" alt="图片">',
  },
  {
    name: 'HTML 独立 img 带 title round-trip',
    md: '<img src="pic.png" alt="图片" title="标题">',
  },
  {
    name: 'HTML 独立 img 无 alt round-trip',
    md: '<img src="pic.png">',
  },
  {
    name: 'HTML img 含 width round-trip',
    md: '<img src="pic.png" alt="图片" width="100">',
  },
  {
    // emoji 短码 round-trip：:smile: → emoji node → :smile:
    name: 'emoji 短码 round-trip',
    md: 'Hello :smile: world',
  },
  {
    name: 'emoji 多个短码混排',
    md: ':smile: :rocket: :heart:',
  },
  {
    // 不合法的短码不转换，保留原文（用不含 _ 的名称避免 remark-stringify 转义 _ ）
    name: '不合法短码保留原文',
    md: 'text :notanemoji: more',
  },
  {
    // 12:30 不误匹配（只有一个 : ）
    name: '时间格式不误匹配',
    md: 'Meeting at 12:30 today',
  },
]

describe('markdownIO round-trip', () => {
  for (const { name, md } of samples) {
    it(name, () => {
      const doc = fromMarkdown(md, schema)
      const back = toMarkdown(doc)
      expect(normalize(back)).toEqual(normalize(md))
    })
  }

  // 表格列对齐走 GFM 分隔行 `|:---:|`,整列同值才能 round-trip 闭合。
  // 列级对齐命令(setCellAlignment)保证同列所有行 alignment 一致,这是该
  // round-trip 成立的前提——pmTableToMdast 只从首行推导 align[]。
  // v0.7.1:列级对齐(setCellAlignment)的前提是同列所有行 alignment 一致,
  // 这样 pmTableToMdast 才能从首行推出完整 align[]。本测试锁定该前提下的
  // 保存/加载状态 round-trip:对齐语义经 toMarkdown → fromMarkdown 后必须保留。
  // (注意:remark-stringify 会对分隔符语法做规范化,如 :--- → -,所以比较 attrs 而非原始字符串)
  it('v0.7.1:表格列对齐经保存/加载后 alignment 语义保留', () => {
    const md = '| 左 | 中 | 右 |\n|:---|:---:|---:|\n| a | b | c |\n| d | e | f |'
    const doc1 = fromMarkdown(md, schema)
    const aligns1: string[] = []
    doc1.descendants((n) => {
      if (n.type.name === 'table_cell') aligns1.push((n.attrs.alignment as string) || 'left')
    })
    // 保存后再加载,body 6 个 cell 的 alignment 语义应与原来一致。
    const doc2 = fromMarkdown(toMarkdown(doc1), schema)
    const aligns2: string[] = []
    doc2.descendants((n) => {
      if (n.type.name === 'table_cell') aligns2.push((n.attrs.alignment as string) || 'left')
    })
    expect(aligns1).toEqual(['left', 'center', 'right', 'left', 'center', 'right'])
    expect(aligns2).toEqual(aligns1)
  })

  it('无基线直接序列化表格时关闭跨行空格对齐：删除含 astral emoji 行不改写其它行', () => {
    const md = [
      '| 模块名称 | 负责人 | 优先级 | 当前状态 | 预计完成时间 |',
      '| - | :-: | :-: | :-: | :-: |',
      '| 用户登录与鉴权 | 张三 | 高 | ✅ 已完成 | 2026-12-18 |',
      '| 数据看板页面 | 李四 | 高 | 🔄 进行中 | 2026-12-23 |',
      '| 导出报表功能 | 王五 | 中 | ⏳ 待开始 | 2026-12-25 |',
    ].join('\n')
    const doc = fromMarkdown(md, schema)
    const full = toMarkdown(doc).trim()
    expect(full).toBe(md)

    // 删除含 🔄 的第 2 条数据行，其余行字符串完全不变
    const table = doc.child(0)
    const nextTable = table.type.create(table.attrs, [table.child(0), table.child(1), table.child(3)])
    const nextDoc = schema.topNodeType.create(null, [nextTable])
    const after = toMarkdown(nextDoc).trim()
    expect(after).toBe([
      '| 模块名称 | 负责人 | 优先级 | 当前状态 | 预计完成时间 |',
      '| - | :-: | :-: | :-: | :-: |',
      '| 用户登录与鉴权 | 张三 | 高 | ✅ 已完成 | 2026-12-18 |',
      '| 导出报表功能 | 王五 | 中 | ⏳ 待开始 | 2026-12-25 |',
    ].join('\n'))
  })

  // v0.5.11:WYSIWYG 代码块行号是纯视觉装饰(Decoration.widget),不进
  // schema attrs、不进 markdown 序列化。round-trip 必须严格 idempotent。
  it('v0.5.11:code_block 行号不污染 markdown 文本', () => {
    const md = '```js\nconst a = 1\nconst b = 2\n```'
    expect(normalize(toMarkdown(fromMarkdown(md, schema)))).toEqual(normalize(md))
  })

  // B2:math_block content 含 `$$\n...\n$$`(独占行),round-trip 必须严格 idempotent。
  it('块级公式 $$ round-trip', () => {
    const md = '$$\nx^2 + y^2 = z^2\n$$'
    expect(normalize(toMarkdown(fromMarkdown(md, schema)))).toEqual(normalize(md))
  })
})

describe('markdownIO - math fence guard', () => {
  it('行首 $$ 后有正文但没有闭合 $$ 时按普通段落解析', () => {
    const md = '$$L_{rank = \\sum_{r_i\n\np为要学习模型的输出\n\n$$p_i = \\frac{\\sum_t log P_\\pi(y_{i,t}|x,y_{i,'
    const doc = fromMarkdown(md, schema)

    let mathCount = 0
    doc.descendants(node => {
      if (node.type.name === 'math_block' || node.type.name === 'math_inline') mathCount++
    })

    expect(mathCount).toBe(0)
    expect(doc.child(0).type.name).toBe('paragraph')
    expect(doc.child(0).textContent).toBe('$$L_{rank = \\sum_{r_i')
    expect(doc.textContent).toContain('$$p_i = \\frac{\\sum_t log P_\\pi')
  })

  it('同一行闭合的 $$...$$ 仍解析为行内公式(保留双 $)', () => {
    const doc = fromMarkdown('$$p_i$$', schema)
    const para = doc.firstChild
    let foundInlineMath = false
    para?.forEach(child => {
      // delimiterCount 保留:$$p_i$$ 解析后 content 仍是 $$p_i$$(双 $)
      if (child.type.name === 'math_inline' && child.textContent === '$$p_i$$') foundInlineMath = true
    })
    expect(foundInlineMath).toBe(true)
  })

  it('$$...$$ 行内公式 round-trip 保留双 $(不降级成单 $)', () => {
    const md = '$$y=f(x)$$ and $x^2$'
    const doc = fromMarkdown(md, schema)
    const back = toMarkdown(doc)
    expect(normalize(back)).toEqual(normalize(md))
  })

  it('$$...$$ 行内公式 round-trip(独立段落)', () => {
    const md = 'Force: $$F=ma$$'
    const doc = fromMarkdown(md, schema)
    const back = toMarkdown(doc)
    expect(normalize(back)).toEqual(normalize(md))
  })
})

describe('markdownIO - HTML 节点直接行为', () => {
  it('块级 html 解析为 html_block 节点,attrs.value 是整段原文', () => {
    const md = '<details><summary>x</summary>y</details>'
    const doc = fromMarkdown(md, schema)
    const block = doc.firstChild
    expect(block?.type.name).toBe('html_block')
    expect(block?.attrs.value).toBe(md)
  })

  it('跨空行的纯 HTML 容器合并为单个 html_block 并保 round-trip', () => {
    const md = [
      '<div align="center">',
      '  <img src="logo.png" alt="Logo" width="88" />',
      '  <h1>Velo</h1>',
      '  <p><strong>轻量纯粹</strong></p>',
      '',
      '  <p>',
      '    <a href="https://example.com"><img src="a.svg" alt="A" /></a>',
      '    <img src="b.svg" alt="B" />',
      '  </p>',
      '',
      '  <p>',
      '    <a href="#a">功能介绍</a> ·',
      '    <a href="#b">下载安装</a>',
      '  </p>',
      '</div>',
    ].join('\n')
    const { doc, baseline } = fromMarkdownWithBaseline(md, schema)
    expect(doc.childCount).toBe(1)
    expect(doc.firstChild?.type.name).toBe('html_block')
    expect(doc.firstChild?.attrs.value).toBe(md)
    expect(toMarkdown(doc).trimEnd()).toBe(md)
    expect(baseline).not.toBeNull()
    expect(baseline!.realBlocks).toHaveLength(1)
    expect(baseline!.realBlocks[0].raw).toBe(md)
  })

  it('跨多空行的纯 HTML 容器不渗入 <br /> 占位', () => {
    const md = '<div align="center">\n  <h1>Velo</h1>\n\n\n  <p>sub</p>\n</div>'
    const doc = fromMarkdown(md, schema)
    expect(doc.childCount).toBe(1)
    expect(doc.firstChild?.type.name).toBe('html_block')
    expect(doc.firstChild?.attrs.value).not.toContain('<br />')
    expect(doc.firstChild?.attrs.value).toBe(md)
  })

  it('跨空行含纯文本与行内 HTML 的 <details> 合并为单个 html_block 并保 round-trip', () => {
    const md = [
      '<details>',
      '<summary>点击展开</summary>',
      '',
      '带标题的缩写：<abbr title="Cascading Style Sheets">CSS</abbr>',
      '',
      '</details>',
    ].join('\n')
    const { doc, baseline } = fromMarkdownWithBaseline(md, schema)
    expect(doc.childCount).toBe(1)
    expect(doc.firstChild?.type.name).toBe('html_block')
    expect(doc.firstChild?.attrs.value).toBe(md)
    expect(toMarkdown(doc).trimEnd()).toBe(md)
    expect(baseline).not.toBeNull()
    expect(baseline!.realBlocks).toHaveLength(1)
    expect(baseline!.realBlocks[0].raw).toBe(md)
  })

  it('<details> 内段落紧接 </details>（无尾空行）时保留单换行', () => {
    const md = [
      '<details>',
      '<summary>点击展开</summary>',
      '',
      '带标题的缩写：<abbr title="Cascading Style Sheets">CSS</abbr>',
      '</details>',
    ].join('\n')
    const doc = fromMarkdown(md, schema)
    expect(doc.childCount).toBe(1)
    expect(doc.firstChild?.type.name).toBe('html_block')
    expect(doc.firstChild?.attrs.value).toBe(md)
    expect(toMarkdown(doc).trimEnd()).toBe(md)
  })

  it('含 Markdown 块或行内语法的 <details> 不强行合并，保留内部节点', () => {
    const mdList = '<details>\n<summary>提示</summary>\n\n- 第一项\n- 第二项\n</details>'
    const docList = fromMarkdown(mdList, schema)
    const types: string[] = []
    docList.forEach(n => types.push(n.type.name))
    expect(types).toContain('bullet_list')

    const mdBold = '<details>\n<summary>提示</summary>\n\n这里有 **加粗**。\n\n</details>'
    const docBold = fromMarkdown(mdBold, schema)
    expect(docBold.childCount).toBe(3)
    expect(docBold.child(1).type.name).toBe('paragraph')

    const mdEntity = '<details>\n<summary>提示</summary>\n\n&lt;div&gt;\n\n</details>'
    const docEntity = fromMarkdown(mdEntity, schema)
    expect(docEntity.childCount).toBe(3)
    expect(docEntity.child(1).type.name).toBe('paragraph')
  })

  it('未闭合的 HTML 块不吞并后续独立 HTML 块', () => {
    const md = '<div>\n  <p>unclosed</p>\n\n<p>next</p>'
    const doc = fromMarkdown(md, schema)
    expect(doc.childCount).toBe(2)
    expect(doc.child(0).type.name).toBe('html_block')
    expect(doc.child(1).type.name).toBe('html_block')
  })

  it('行内 html 区域合并:开标签+文本+闭标签 → 单个完整 html_inline', () => {
    // remark 把 <kbd>Ctrl</kbd> 拆成 3 段(<kbd> / Ctrl / </kbd>),合并层应
    // 收成单个 html_inline,value = '<kbd>Ctrl</kbd>'
    const doc = fromMarkdown('Press <kbd>Ctrl</kbd>.', schema)
    const para = doc.firstChild
    expect(para?.type.name).toBe('paragraph')
    let found = false
    para!.forEach(child => {
      if (child.type.name === 'html_inline' && child.attrs.value === '<kbd>Ctrl</kbd>') {
        found = true
        // atom 节点:不应带 mark
        expect(child.marks.length).toBe(0)
      }
    })
    expect(found).toBe(true)
  })

  it('行内多 HTML 区域:被纯文本隔开,各自合并成独立 html_inline', () => {
    // 模拟 sample.md 行内那串:`<kbd>Ctrl</kbd>+<kbd>C</kbd>`
    // 应该产生 2 个独立的 html_inline,value 各自完整;中间 `+` 仍是 text
    const doc = fromMarkdown('<kbd>Ctrl</kbd>+<kbd>C</kbd>', schema)
    const para = doc.firstChild
    const htmlValues: string[] = []
    para!.forEach(child => {
      if (child.type.name === 'html_inline') {
        htmlValues.push(child.attrs.value as string)
      }
    })
    expect(htmlValues).toEqual(['<kbd>Ctrl</kbd>', '<kbd>C</kbd>'])
  })

  it('行内嵌套 HTML 区域:开闭标签对跨多个 html_inline 节点,合并后嵌套结构保留', () => {
    // <kbd><strong>Ctrl</strong></kbd> → 应合成为单个 html_inline,
    // value = '<kbd><strong>Ctrl</strong></kbd>'
    const doc = fromMarkdown('<kbd><strong>Ctrl</strong></kbd>', schema)
    const para = doc.firstChild
    let found = false
    para!.forEach(child => {
      if (child.type.name === 'html_inline' && child.attrs.value === '<kbd><strong>Ctrl</strong></kbd>') {
        found = true
      }
    })
    expect(found).toBe(true)
  })

  it('空 value 不会产生 html_* 节点(纯文本段落保持原状)', () => {
    // 普通文本不应触发任何 html 节点
    const doc = fromMarkdown('hello world', schema)
    let htmlCount = 0
    doc.descendants(n => {
      if (n.type.name === 'html_block' || n.type.name === 'html_inline') htmlCount++
    })
    expect(htmlCount).toBe(0)
  })
})

describe('markdownIO - HTML img 接管为 image 节点', () => {
  it('独立 <img src alt> → image 节点(htmlSource=true)', () => {
    const doc = fromMarkdown('<img src="pic.png" alt="图片">', schema)
    const para = doc.firstChild!
    expect(para.type.name).toBe('paragraph')
    const img = para.firstChild!
    expect(img.type.name).toBe('image')
    expect(img.attrs.src).toBe('pic.png')
    expect(img.attrs.alt).toBe('图片')
    expect(img.attrs.htmlSource).toBe(true)
  })

  it('独立 <img src alt title> → image 节点,title 保留', () => {
    const doc = fromMarkdown('<img src="x.png" alt="a" title="t">', schema)
    const img = doc.firstChild!.firstChild!
    expect(img.type.name).toBe('image')
    expect(img.attrs.title).toBe('t')
    expect(img.attrs.htmlSource).toBe(true)
  })

  it('独立 <img src> (无 alt) → image 节点,alt 空串', () => {
    const doc = fromMarkdown('<img src="x.png">', schema)
    const img = doc.firstChild!.firstChild!
    expect(img.type.name).toBe('image')
    expect(img.attrs.src).toBe('x.png')
    expect(img.attrs.alt).toBe('')
    expect(img.attrs.htmlSource).toBe(true)
  })

  it('<img src alt width> 含额外属性 → image 节点,htmlAttrs 存 width', () => {
    const md = '<img src="x.png" alt="a" width="100">'
    const doc = fromMarkdown(md, schema)
    const img = doc.firstChild!.firstChild!
    expect(img.type.name).toBe('image')
    expect(img.attrs.src).toBe('x.png')
    expect(img.attrs.alt).toBe('a')
    expect(img.attrs.htmlSource).toBe(true)
    expect(img.attrs.htmlAttrs).toEqual({ width: '100' })
  })

  it('<div><img></div> img 嵌套 → 保留 html_block(不接管)', () => {
    const md = '<div><img src="x.png" alt="a"></div>'
    const doc = fromMarkdown(md, schema)
    const block = doc.firstChild!
    expect(block.type.name).toBe('html_block')
    expect(block.attrs.value).toBe(md)
  })

  it('image(htmlSource) 独占段落 → 序列化为 <img> html 块(非 ![]())', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.node('image', { src: 'x.png', alt: 'a', title: '', htmlSource: true }),
      ]),
    ])
    expect(toMarkdown(doc).trim()).toBe('<img src="x.png" alt="a">')
  })

  it('image(htmlSource) 带 title → 序列化含 title', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.node('image', { src: 'x.png', alt: 'a', title: 't', htmlSource: true }),
      ]),
    ])
    expect(toMarkdown(doc).trim()).toBe('<img src="x.png" alt="a" title="t">')
  })

  it('image(htmlSource) 含 htmlAttrs → 序列化含额外属性', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.node('image', { src: 'x.png', alt: 'a', title: '', htmlSource: true, htmlAttrs: { width: '100' } }),
      ]),
    ])
    expect(toMarkdown(doc).trim()).toBe('<img src="x.png" alt="a" width="100">')
  })

  it('普通 image(htmlSource=false) → 序列化为 ![]()(不变)', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.node('image', { src: 'x.png', alt: 'a', title: '', htmlSource: false }),
      ]),
    ])
    expect(toMarkdown(doc).trim()).toBe('![a](x.png)')
  })
})

describe('markdownIO - HTML hr 接管为 hr 节点', () => {
  it('<hr> → hr 节点(非 html_block)', () => {
    const doc = fromMarkdown('<hr>', schema)
    expect(doc.firstChild!.type.name).toBe('hr')
  })

  it('<hr /> → hr 节点', () => {
    const doc = fromMarkdown('<hr />', schema)
    expect(doc.firstChild!.type.name).toBe('hr')
  })

  it('<hr/> → hr 节点', () => {
    const doc = fromMarkdown('<hr/>', schema)
    expect(doc.firstChild!.type.name).toBe('hr')
  })

  it('<hr  > → hr 节点(尾部空格)', () => {
    const doc = fromMarkdown('<hr  >', schema)
    expect(doc.firstChild!.type.name).toBe('hr')
  })

  it('<HR> 大写 → hr 节点', () => {
    const doc = fromMarkdown('<HR>', schema)
    expect(doc.firstChild!.type.name).toBe('hr')
  })

  it('<hr class="x"> 带属性 → hr 节点', () => {
    const doc = fromMarkdown('<hr class="divider">', schema)
    expect(doc.firstChild!.type.name).toBe('hr')
  })

  it('<div><hr></div> hr 嵌套 → 保留 html_block(不接管)', () => {
    const md = '<div><hr></div>'
    const doc = fromMarkdown(md, schema)
    expect(doc.firstChild!.type.name).toBe('html_block')
    expect(doc.firstChild!.attrs.value).toBe(md)
  })

  it('<hr> 序列化为 ---(规范化,非 round-trip)', () => {
    const doc = fromMarkdown('<hr>', schema)
    expect(toMarkdown(doc).trim()).toBe('---')
  })

  it('<hr /> 序列化为 ---', () => {
    const doc = fromMarkdown('<hr />', schema)
    expect(toMarkdown(doc).trim()).toBe('---')
  })
})

describe('markdownIO - underline', () => {
  it('<u>text</u> 解析为带 underline mark 的 text 节点', () => {
    const doc = fromMarkdown('<u>hello</u>', schema)
    const para = doc.firstChild!
    expect(para.type.name).toBe('paragraph')
    const textNode = para.firstChild!
    expect(textNode.type.name).toBe('text')
    expect(textNode.text).toBe('hello')
    expect(textNode.marks.some(m => m.type.name === 'underline')).toBe(true)
  })

  it('<u>**bold**</u> 解析为 underline + strong 嵌套 mark', () => {
    const doc = fromMarkdown('<u>**bold**</u>', schema)
    const para = doc.firstChild!
    const textNode = para.firstChild!
    expect(textNode.text).toBe('bold')
    expect(textNode.marks.some(m => m.type.name === 'underline')).toBe(true)
    expect(textNode.marks.some(m => m.type.name === 'strong')).toBe(true)
  })

  it('underline mark 序列化为 <u>text</u>', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('hi', [schema.marks.underline.create()]),
      ]),
    ])
    expect(toMarkdown(doc).trim()).toBe('<u>hi</u>')
  })

  it('<u>text</u> round-trip 闭合', () => {
    const md = 'prefix <u>underlined</u> suffix'
    const back = toMarkdown(fromMarkdown(md, schema))
    expect(normalize(back)).toEqual(normalize(md))
  })

  it('多个 <u> 不混淆,各自独立配对', () => {
    const md = '<u>a</u> and <u>b</u>'
    const back = toMarkdown(fromMarkdown(md, schema))
    expect(normalize(back)).toEqual(normalize(md))
  })

  it('<u> 带属性也被识别为 underline mark', () => {
    const doc = fromMarkdown('<u class="x">text</u>', schema)
    const para = doc.firstChild!
    const textNode = para.firstChild!
    expect(textNode.text).toBe('text')
    expect(textNode.marks.some(m => m.type.name === 'underline')).toBe(true)
  })
})

describe('markdownIO - 多空行保留(preserveEmptyLine 链路)', () => {
  // 注:多空行 round-trip 验"结构闭合"而不是"字符串相等"。preprocessBlankLines
  // 会把 a\n\n\nb 转成 a\n\n<br />\n\nb(toMarkdown 又会还原成同样形态),
  // 所以源字符串跟回写字符串必然不等 —— 但 doc 结构在 from→to→from 循环后保持一致。

  it('CRLF 行尾的多空行也能被识别(从磁盘读 Windows 文件场景)', () => {
    // 修复前:`a\r\n\r\n\r\nb` 走 preprocessBlankLines 不会变(因 \r 卡住匹配),
    // 最终 doc 没有空 paragraph 占位;现在统一规范化,空段数与 LF 版本一致。
    const docLF = fromMarkdown('a\n\n\nb', schema)
    const docCRLF = fromMarkdown('a\r\n\r\n\r\nb', schema)
    expect(docCRLF.childCount).toBe(docLF.childCount)
    // 验证空段数对齐(LF 走 1 空段,CRLF 走 1 空段)
    const emptyLF = docLF.children.filter(c => c.childCount === 0).length
    const emptyCRLF = docCRLF.children.filter(c => c.childCount === 0).length
    expect(emptyCRLF).toBe(emptyLF)
    expect(emptyCRLF).toBeGreaterThan(0)
  })

  it('URL 含内部空格(中文页内锚点)→ 解析为链接,href 是可读形式(空格已 decode)', () => {
    // 链路:输入 `[text](url with space)` → preprocessor encode 让 remarkParse
    // 接受 → mdast → PM 时再 decode 回可读形式 → doc.link.attrs.href 是
    // 友好形态(用户看到的不是 %20)。
    // toMarkdown 序列化:remark-stringify 检测到 URL 含空格会自动用
    // `<url>` 包裹(标准 CommonMark 行为,跨工具通用),不依赖我们干预。
    const doc = fromMarkdown('页内 [回到开头](# Markdown 语法) 测试。', schema)
    const para = doc.firstChild!
    const linkChild = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.marks.some(m => m.type.name === 'link'))
    expect(linkChild).toBeDefined()
    const linkMark = linkChild!.marks.find(m => m.type.name === 'link')!
    // href 字段是 "可读形式"(空格未 encode)
    expect(linkMark.attrs.href).toBe('# Markdown 语法')

    // 验证后续 toMarkdown 也不暴露 %20 给用户(走 `<url>` 包裹)
    const back = toMarkdown(doc)
    expect(back).toContain('回到开头](<# Markdown 语法>)')
  })

  it('1 个空段解析为空 paragraph(childCount=0) 节点', () => {
    // a\n\n\nb → preprocess 注入 <br /> → remark-parse 出块级 html
    // → mdastBlockToPM 转空 paragraph。判断空段靠 childCount=0,
    // 不靠 attr 标记(简化 schema,空段行为只看是否有内容)
    const doc = fromMarkdown('a\n\n\nb', schema)
    expect(doc.childCount).toBe(3)
    const [a, mid, b] = doc.children
    expect(a.type.name).toBe('paragraph')
    expect(a.textContent).toBe('a')
    expect(mid.type.name).toBe('paragraph')
    expect(mid.childCount).toBe(0)  // 空段 = 无内容
    expect(b.type.name).toBe('paragraph')
    expect(b.textContent).toBe('b')
  })

  it('2 个空段解析为 2 个空 paragraph(childCount=0) 节点', () => {
    // 新公式下,N=3 → 1 空段,N=4 → 1 空段(都是 ceil 1),N=5 → 2 空段。
    // 用 N=5(3 空行)产生 2 个空段。
    const doc = fromMarkdown('a\n\n\n\n\nb', schema)
    const emptyNodes = doc.children.filter(c => c.childCount === 0)
    expect(emptyNodes.length).toBe(2)
  })

  it('空段 round-trip 结构闭合:doc 形状稳定(不被翻倍)', () => {
    // WIP 链路:preprocessBlankLines 注入 <br /> 块,toMarkdown 用 text 节点占位
    // (而非 html 节点),stringify 后不含 <br />,但 round-trip doc 结构闭合。
    // 验证 1 个空段 → toMarkdown → fromMarkdown 后仍然 1 个空段(N 不变)。
    const md = 'a\n\n\nb'
    const doc1 = fromMarkdown(md, schema)
    const back = toMarkdown(doc1)
    const doc2 = fromMarkdown(back, schema)
    const empty1 = doc1.children.filter(c => c.childCount === 0).length
    const empty2 = doc2.children.filter(c => c.childCount === 0).length
    expect(empty1).toBe(empty2)
    expect(empty1).toBeGreaterThan(0)
  })

  it('round-trip 结构闭合:from→to→from 产出相同 doc 形状', () => {
    // 关键不变量:多空行被 preprocess 注入 <br /> 后,doc 结构稳定。
    // 二次 parse 不会引入额外的空段 / 漏掉空段。
    // 用 N=5(3 空行)→ 2 个 <br /> 段,结构稳定可观察。
    const md = 'a\n\n\n\n\nb\n\nc'  // a-b 间 2 空段,b-c 间 0 空段
    const doc1 = fromMarkdown(md, schema)
    const back = toMarkdown(doc1)
    const doc2 = fromMarkdown(back, schema)
    expect(doc2.childCount).toBe(doc1.childCount)
    for (let i = 0; i < doc1.childCount; i++) {
      expect(doc2.children[i].type.name).toBe(doc1.children[i].type.name)
      expect(doc2.children[i].childCount).toBe(doc1.children[i].childCount)
      expect(doc2.children[i].textContent).toBe(doc1.children[i].textContent)
    }
  })

  it('真空文档(仅 schema 占位空段)canonical 仍是空串', () => {
    // 唯一空段是 schema 'block+' 强制的占位,不是用户留的空行 —— 保持 '' 语义,
    // 否则源码模式会显示 4 行空行、与 WYSIWYG 的 1 行对不上。
    const doc = fromMarkdown('', schema)
    expect(doc.childCount).toBe(1)
    expect(toMarkdown(doc)).toBe('')
  })

  it('空文档里敲出的多个空段不再塌缩成空串(旧行为:永不 dirty / 存盘后空白)', () => {
    // 修复前 `k === doc.childCount → return ''` 把用户按 Enter 造出的空段一并吞掉,
    // content 恒为 '' → 与 lastSavedContent 相等 → 不 dirty,Ctrl+S 后重开仍空白。
    const paras = Array.from({ length: 5 }, () => schema.node('paragraph'))
    const doc = schema.node('doc', null, paras)
    const out = toMarkdown(doc)
    expect(out).not.toBe('')
    // 走既有的尾部补偿约定:K 个空段 → 2K+1 个 \n
    expect(out).toBe('\n'.repeat(2 * 5 + 1))
    // round-trip 闭合:空段数不丢
    const back = fromMarkdown(out, schema)
    expect(back.childCount).toBe(5)
    expect(toMarkdown(back)).toBe(out)
  })

  it('代码块内的多空行不被注入 <br /> 占位(round-trip 字节相等)', () => {
    // 修复前:preprocessBlankLines 无差别替换全文档的 \n\n\n+,把 <br /> 注入
    // 代码块内容,toMarkdown 又当代码写回 → 源码被永久污染。
    const md = '# t\n\n```js\nlet a = 1\n\n\n\n\nlet b = 2\n```\n'
    const doc = fromMarkdown(md, schema)
    const code = doc.child(1)!
    expect(code.type.name).toBe('code_block')
    expect(code.textContent).toBe('let a = 1\n\n\n\n\nlet b = 2')
    expect(code.textContent).not.toContain('<br />')
    expect(toMarkdown(doc)).toBe(md)
  })

  it('emoji 节点在 PM doc 中 attrs.shortcode 保留', () => {
    // 验证 fromMarkdown 把 :smile: 解析为 emoji 节点,shortcode 在 attrs
    const doc = fromMarkdown(':smile:', schema)
    const para = doc.firstChild!
    expect(para.type.name).toBe('paragraph')
    expect(para.childCount).toBe(1)
    const emoji = para.firstChild!
    expect(emoji.type.name).toBe('emoji')
    expect(emoji.attrs.shortcode).toBe('smile')
    // atom 节点,无 content
    expect(emoji.childCount).toBe(0)
  })

  it('emoji 短码在 bold 内正确解析', () => {
    // :smile: 在 strong 内：remarkEmoji 在 strong children 上跑，正常转换
    const md = '**bold :smile: bold**'
    const doc = fromMarkdown(md, schema)
    const para = doc.firstChild!
    expect(para.firstChild?.type.name).toBe('text')
    expect(para.firstChild?.marks[0]?.type.name).toBe('strong')
    // 找到 emoji 节点
    let foundEmoji = false
    para.forEach(child => {
      if (child.type.name === 'emoji' && child.attrs.shortcode === 'smile') {
        foundEmoji = true
      }
    })
    expect(foundEmoji).toBe(true)
  })

  it('emoji 短码在 link 文本内正确解析', () => {
    // emoji 是 atom 节点(marks:''),link mark 不会被施加到它上面。
    // 这与 image 在 link 内同款已知限制 —— round-trip 后 emoji 会被拉出 link。
    // 这里只验证 fromMarkdown 解析正确(emoji 节点存在于 doc 中),不验证 round-trip。
    const md = '[a :rocket: link](https://x.com)'
    const doc = fromMarkdown(md, schema)
    let foundEmoji = false
    doc.descendants(node => {
      if (node.type.name === 'emoji' && node.attrs.shortcode === 'rocket') {
        foundEmoji = true
      }
    })
    expect(foundEmoji).toBe(true)
  })

  it('不合法短码不转换为 emoji 节点', () => {
    // :notanemoji: 不在 node-emoji 表中 → 保留为纯文本
    const doc = fromMarkdown('text :notanemoji: more', schema)
    const para = doc.firstChild!
    let emojiCount = 0
    para.forEach(child => {
      if (child.type.name === 'emoji') emojiCount++
    })
    expect(emojiCount).toBe(0)
    expect(para.textContent).toContain(':notanemoji:')
  })

  it('12:30 不误匹配为 emoji', () => {
    // 12:30 只有一个 :，不匹配 :[\w+-]+: 模式
    const doc = fromMarkdown('Meeting at 12:30 today', schema)
    const para = doc.firstChild!
    let emojiCount = 0
    para.forEach(child => {
      if (child.type.name === 'emoji') emojiCount++
    })
    expect(emojiCount).toBe(0)
    expect(para.textContent).toContain('12:30')
  })

  it('尾部空行 toMarkdown 严格 idempotent(K≥2 守恒,不再每轮丢 2)', () => {
    // 修复前:processor.stringify 按 CommonMark 吃掉尾部空段,每 round 丢 2\n。
    // 修复后:toMarkdown 出口按 doc 尾部连续空段数补 \n,使
    //   toMarkdown(fromMarkdown(toMarkdown(doc))) === toMarkdown(doc)
    // 严格成立。K=尾部空段数;这里测 K=1..3 对应的磁盘空行数。
    //   磁盘 'b\n\n\n'(2 空行)→ doc K=1 → canonical 'b\n\n\n'  (N=3)
    //   磁盘 'b\n\n\n\n\n'(4 空行)→ doc K=2 → canonical 'b\n\n\n\n\n'(N=5)
    //   磁盘 'b\n\n\n\n\n\n\n'(6 空行)→ doc K=3 → canonical 'b\n\n\n\n\n\n\n'(N=7)
    const cases = ['b\n\n\n', 'b\n\n\n\n\n', 'b\n\n\n\n\n\n\n']
    for (const md of cases) {
      const canon = toMarkdown(fromMarkdown(md, schema))
      const canon2 = toMarkdown(fromMarkdown(canon, schema))
      const canon3 = toMarkdown(fromMarkdown(canon2, schema))
      expect(canon2).toBe(canon)
      expect(canon3).toBe(canon)
    }
  })

  it('回归:多空行之后的 _斜体_ / **粗体** marker 仍正确(mdast offset 不串)', () => {
    // 修复前:preprocessBlankLines 在空行处注入 <br />\n\n,使 remark-parse 产出的
    // mdast position.offset 相对"改写后"字符串;annotateEmphasisMarker 若拿原始 md
    // 回查,offset 错位 → marker 识别失败(多为文档深层、多空行之后的节点)。
    // 现 mdastToPMDoc 统一用 preprocessSource(md) 回查,marker 保真。
    // 行尾的 *斜体* / _斜体_ 用行内代码包裹,只有首个 _斜体_ 是真正的 emphasis。
    const md = 'intro\n\n\n- _斜体_ 用一个下划线包裹文字，如 `*斜体*` 或 `_斜体_`。\n'
    const doc = fromMarkdown(md, schema)
    const markers: string[] = []
    doc.descendants(node => {
      if (node.isText) {
        const m = node.marks.find(mk => mk.type.name === 'emphasis')
        if (m) markers.push(m.attrs.marker as string)
      }
      return true
    })
    // 段落里仅首个 _斜体_ 是真正的 emphasis,其余在行内代码内
    expect(markers).toEqual(['_'])
  })

  it('回归:含空格的链接 URL 之后的 __粗体__ marker 仍正确(offset 不串)', () => {
    // 修复前:remarkEncodeLinkUrls 把 `# Markdown 语法` 改写成 `#%20Markdown%20语法`
    // (+4 字符),mdast position.offset 是相对这份改写字符串的;回查时只补偿了空行
    // 预处理,该链接之后所有节点的 offset 都错位 → marker 识别失败、`__块级公式__`
    // 被显示成 `**块级公式**`。现统一走 preprocessSource 回查。
    const md = '- [回到开头](# Markdown 语法)\n\n- __块级公式__：`$$` 独占一行。\n'
    const doc = fromMarkdown(md, schema)
    const markers: string[] = []
    doc.descendants(node => {
      if (node.isText) {
        const m = node.marks.find(mk => mk.type.name === 'strong')
        if (m) markers.push(m.attrs.marker as string)
      }
      return true
    })
    expect(markers).toEqual(['_'])
  })
})

// emphasis/strong marker attr (`*` vs `_`) 在 fromMarkdown → toMarkdown round-trip 中保留。
// mdast emphasis/strong 节点不记录分隔符种类,annotateEmphasisMarker 从原始文本
// position 回查并注入 _marker 字段,inlineNodeToPM 读取它创建带正确 marker 的 mark。
// 修复前:fromMarkdown 用 schema 默认值 marker:'*',导致 `_xxx_` 加载后
// markSourceEdit 显示成 `*xxx*`。
describe('emphasis/strong marker attr round-trip', () => {
  function getMarker(doc: Node, markName: string): string {
    let marker = ''
    doc.descendants(node => {
      if (node.isText) {
        const m = node.marks.find(mk => mk.type.name === markName)
        if (m) marker = m.attrs.marker as string
      }
      return true
    })
    return marker
  }

  it('_xxx_ → fromMarkdown → emphasis marker = _', () => {
    const doc = fromMarkdown('_xxx_', schema)
    expect(getMarker(doc, 'emphasis')).toBe('_')
  })

  it('*xxx* → fromMarkdown → emphasis marker = *', () => {
    const doc = fromMarkdown('*xxx*', schema)
    expect(getMarker(doc, 'emphasis')).toBe('*')
  })

  it('__bold__ → fromMarkdown → strong marker = _', () => {
    const doc = fromMarkdown('__bold__', schema)
    expect(getMarker(doc, 'strong')).toBe('_')
  })

  it('**bold** → fromMarkdown → strong marker = *', () => {
    const doc = fromMarkdown('**bold**', schema)
    expect(getMarker(doc, 'strong')).toBe('*')
  })

  it('_xxx_ and *yyy* 同一段 → marker 各自保留', () => {
    const doc = fromMarkdown('_xxx_ and *yyy*', schema)
    const markers: string[] = []
    doc.descendants(node => {
      if (node.isText) {
        const m = node.marks.find(mk => mk.type.name === 'emphasis')
        if (m) markers.push(m.attrs.marker as string)
      }
      return true
    })
    expect(markers).toEqual(['_', '*'])
  })

  it('CJK 格式化 round-trip: _xxx_ → toMarkdown → fromMarkdown → marker 仍为 _', () => {
    // 模拟 cmdFormatCJKDocument: toMarkdown → fromMarkdown
    const doc1 = fromMarkdown('_xxx_', schema)
    const md = toMarkdown(doc1)
    const doc2 = fromMarkdown(md, schema)
    expect(getMarker(doc2, 'emphasis')).toBe('_')
  })
})

// strong/emphasis 内容首尾空白移出界定符(不编码成 &#x20;)。
// 旧实现逐 span 独立包裹 mark,「加粗夹行内代码」被碎片化成多段 strong,
// 切口空格落在 strong 首尾;上游 inside 编码会把这些空格写成 `&#x20;` 污染源码。
// 现行实现按连续共享 mark 构建容器树,空格留在容器内,界定符只在整段两端出现。
describe('strong/emphasis 边界空白不编码成实体', () => {
  it('加粗夹行内代码:保留单个 strong 容器,不产生 &#x20;', () => {
    const doc = fromMarkdown('**a `b` c**', schema)
    const back = toMarkdown(doc)
    expect(back).not.toContain('&#x20;')
    expect(back.trim()).toBe('**a `b` c**')
  })

  it('标题内加粗夹行内代码(用户报告场景)不产生 &#x20;', () => {
    const md = '##### **用法 A：右栏（不传 `district`，...）**'
    const back = toMarkdown(fromMarkdown(md, schema))
    expect(back).not.toContain('&#x20;')
    expect(back.trim()).toBe(md)
  })

  it('加粗夹行内代码 round-trip 字符串幂等', () => {
    const once = toMarkdown(fromMarkdown('**a `b` c**', schema))
    const twice = toMarkdown(fromMarkdown(once, schema))
    expect(twice).toBe(once)
  })

  it('strong 首尾空格移出界定符(空格保留在加粗外,渲染等价)', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('x'),
        schema.text(' foo ', [schema.marks.strong.create({ marker: '*' })]),
        schema.text('y'),
      ]),
    ])
    expect(toMarkdown(doc).trim()).toBe('x **foo** y')
  })

  it('emphasis 首尾空格移出界定符', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('x'),
        schema.text(' foo ', [schema.marks.emphasis.create({ marker: '_' })]),
        schema.text('y'),
      ]),
    ])
    expect(toMarkdown(doc).trim()).toBe('x _foo_ y')
  })

  it('全空白 strong 丢弃界定符(不产出 ****)', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('x'),
        schema.text('   ', [schema.marks.strong.create({ marker: '*' })]),
        schema.text('y'),
      ]),
    ])
    const out = toMarkdown(doc).trim()
    expect(out).not.toContain('**')
    expect(out).toBe('x   y')
  })

  it('边界空格 strong round-trip 字符串幂等', () => {
    const md = 'x **foo** y'
    const once = toMarkdown(fromMarkdown(md, schema))
    const twice = toMarkdown(fromMarkdown(once, schema))
    expect(twice).toBe(once)
  })
})

// 一段连续的强调里夹行内代码 / 删除线时,PM doc 会把内容拆成多个 text span
// (每个 span 都带完整 marks)。逐 span 独立包裹会把 `**a `b` c**` 写成
// `**a** `b` **c**`,canonical round-trip 据此静默改写用户源码。
// 这些用例锁定「共享外层 mark 必须合并成单个容器」。
describe('强调内含其它行内语法:round-trip 不改写源码', () => {
  const samples = [
    // ROADMAP.md 里被静默改写过的两行
    '- [ ] **工作区符号搜索（`#`模式）** `#workspace-symbol` `P2` `S` `← #workspace-index`',
    '- [ ] **diff 视角自动跳转第一个 diff + hunk 导航 ~~+ 折叠未变更区~~** `#diff-autoscroll` `P2` `S` → 折叠子项不实现，见下',
    '**加粗`代码`结束**',
    '**加粗~~删除~~结束**',
    '**a `b` ~~c~~ d**',
    '*斜体`代码`结束*',
    '__加粗`代码`__',
  ]

  it.each(samples)('保真: %s', (md) => {
    expect(toMarkdown(fromMarkdown(md, schema)).trim()).toBe(md)
  })

  it('两轮 round-trip 后仍等于原文', () => {
    const md = samples[0]
    const once = toMarkdown(fromMarkdown(md, schema))
    expect(toMarkdown(fromMarkdown(once, schema))).toBe(once)
  })
})

// remarkCjkEmphasis 只补 CJK 标点导致的 strong 漏判,不能扩大语法:CommonMark 里
// `** foo**` / `**foo **` 因界定符紧贴空白不构成 strong。修复前插件的宽松正则把
// 它们也补成 strong,wrapAttention 再把空格移出界定符,用户源码被静默改写成
// `**foo**` 且多一轮 round-trip 才稳定。现在跳这类匹配,与标准对齐。
describe('remarkCjkEmphasis 与 CommonMark 边界空白对齐', () => {
  function strongTexts(md: string): string[] {
    const runs: string[] = []
    fromMarkdown(md, schema).descendants(node => {
      if (node.isText && node.marks.some(m => m.type.name === 'strong')) runs.push(node.text ?? '')
    })
    return runs
  }

  it('** foo** 保持字面文本,不补 strong', () => {
    expect(strongTexts('** foo**')).toEqual([])
    expect(toMarkdown(fromMarkdown('** foo**', schema)).trim()).toBe('\\*\\* foo\\*\\*')
  })

  it('**foo ** 保持字面文本,不补 strong', () => {
    expect(strongTexts('**foo **')).toEqual([])
    expect(toMarkdown(fromMarkdown('**foo **', schema)).trim()).toBe('\\*\\*foo \\*\\*')
  })

  it('非法边界空白写法 round-trip 字符串幂等', () => {
    for (const md of ['** foo**', '**foo **']) {
      const once = toMarkdown(fromMarkdown(md, schema))
      expect(toMarkdown(fromMarkdown(once, schema))).toBe(once)
    }
  })

  it('同一行跳过非法匹配不影响后面的合法 / CJK 匹配', () => {
    const md = '** foo** 和 **正常** 和 **数据排序：**正文 和 **bar **'
    const runs = strongTexts(md)
    expect(runs).toContain('正常')
    expect(runs).toContain('数据排序：')
    expect(runs).not.toContain(' foo')
    expect(runs).not.toContain('bar ')
    const out = toMarkdown(fromMarkdown(md, schema))
    expect(out).toContain('\\*\\* foo\\*\\*')
    expect(out).toContain('**正常**')
    expect(out).toContain('**数据排序：**正文')
    expect(out).toContain('\\*\\*bar \\*\\*')
  })

  it('CJK 标点场景仍被补成 strong(不被误伤)', () => {
    expect(strongTexts('**数据排序：**正文')).toContain('数据排序：')
    expect(strongTexts('正文**（2）数据：**')).toContain('（2）数据：')
    expect(toMarkdown(fromMarkdown('**数据排序：**正文', schema)).trim()).toBe('**数据排序：**正文')
  })

  it('CJK 单星号斜体（中文紧贴弯引号/全角标点）正确解析且不自动补反斜杠', () => {
    const line1 = '直接联动展示，还能切换视角看*“如果按晋江的门槛算，莆田会有多少家企业入围”*。'
    const line2 = '比如莆*“鞋企智能化改造设备购置补助”，晋江叫“制鞋工业企业智改数转项目奖补”*”\\*，字面不一样'
    const line3 = '但如果政*“支持超临界发泡鞋材、TPU新型功能材料研发”*研发”\\*，就拿这段文本'
    for (const md of [line1, line2, line3]) {
      const doc = fromMarkdown(md, schema)
      let hasEmphasis = false
      doc.descendants((node) => {
        if (node.isText && node.marks.some(m => m.type.name === 'emphasis')) hasEmphasis = true
      })
      expect(hasEmphasis, md).toBe(true)
      expect(toMarkdown(doc).trim(), md).toBe(md)
    }
  })

  it('纯 ASCII 算式中的多个裸星号不误配为斜体', () => {
    const doc = fromMarkdown('计算 (2*-1) + (3*-1) 的结果', schema)
    let hasEmphasis = false
    doc.descendants((node) => {
      if (node.isText && node.marks.some(m => m.type.name === 'emphasis')) hasEmphasis = true
    })
    expect(hasEmphasis).toBe(false)
  })
})

describe('markdownIO - 文档开头空行与普通空格保真', () => {
  it('文档开头 1..4 行空行 round-trip 逐字节守恒（不再吃掉开头空行）', () => {
    for (const count of [1, 2, 3, 4]) {
      const md = '\n'.repeat(count) + '# 涉企政策匹配对比推送方案\n\n### 一、 业务本质拆解\n'
      const once = toMarkdown(fromMarkdown(md, schema))
      expect(once).toBe(md)
      expect(toMarkdown(fromMarkdown(once, schema))).toBe(md)
    }
  })

  it('空行处或行首输入普通空格 / Tab 时序列化为字面空格而非 &#x20;', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('第一段')]),
      schema.node('paragraph', null, [schema.text(' ')]),
      schema.node('paragraph', null, [schema.text('    缩进段 ')]),
    ])
    const md = toMarkdown(doc)
    expect(md).not.toContain('&#x20;')
    expect(md).not.toContain('&#x9;')
    expect(md).toBe('第一段\n\n \n\n    缩进段 \n')
  })
})
