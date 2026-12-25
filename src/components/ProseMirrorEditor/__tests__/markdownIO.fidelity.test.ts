import { describe, expect, it } from 'vitest'

import type { Node } from 'prosemirror-model'

import { fromMarkdown, toMarkdown } from '../editor/markdownIO'

import { schema } from '../editor/schema'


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
