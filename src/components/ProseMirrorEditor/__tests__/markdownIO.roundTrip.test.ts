import { describe, expect, it } from 'vitest'

import { fromMarkdown, toMarkdown } from '../editor/markdownIO'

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
