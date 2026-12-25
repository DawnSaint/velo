import { describe, expect, it } from 'vitest'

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
