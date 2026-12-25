import { describe, expect, it, beforeAll } from 'vitest'

import { EditorState, TextSelection } from 'prosemirror-state'

import { Slice } from 'prosemirror-model'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { fromMarkdown } from '../editor/markdownIO'

import { linkClickPlugin } from '../plugins/linkClick'

import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'

import { taskListPlugin } from '../nodes/TaskListNodeView'

import { registerBlockSyntax, registerInlineSyntax, _resetSyntaxRegistry } from '../editor/syntaxRegistry'

import { headingSyntax } from '../syntax/block/heading'

import { codeBlockEnterCommand, codeBlockSyntax } from '../syntax/block/codeBlock'

import { blockquoteSyntax } from '../syntax/block/blockquote'

import { bulletListSyntax } from '../syntax/block/bulletList'

import { orderedListSyntax } from '../syntax/block/orderedList'

import { hrEnterCommand, hrSyntax } from '../syntax/block/hr'

import { frontmatterSyntax } from '../syntax/block/frontmatter'

import { alertSyntax } from '../syntax/block/alert'

import { footnoteRefSyntax } from '../syntax/inline/footnoteRef'

import { linkSyntax } from '../syntax/inline/link'

import { emphasisUnderscoreSyntax } from '../syntax/inline/emphasis'

import { emphasisStarSyntax } from '../syntax/inline/emphasisStar'

import { strongSyntax } from '../syntax/inline/strong'

import { strikeSyntax } from '../syntax/inline/strike'

import { highlightSyntax } from '../syntax/inline/highlight'

import { underlineSyntax } from '../syntax/inline/underline'

import { inlineCodeSyntax } from '../syntax/inline/code'

import { inlineMathSyntax } from '../syntax/inline/inlineMath'

import { subSyntax } from '../syntax/inline/sub'

import { supSyntax } from '../syntax/inline/sup'

import { htmlTagSyntax } from '../syntax/inline/htmlTag'

beforeAll(() => {
  _resetSyntaxRegistry()
  registerBlockSyntax(headingSyntax)
  registerBlockSyntax(codeBlockSyntax)
  registerBlockSyntax(blockquoteSyntax)
  registerBlockSyntax(bulletListSyntax)
  registerBlockSyntax(orderedListSyntax)
  // frontmatter 必须在 hr 之前:两者 pattern 重叠(---),frontmatter 仅在文档首段
  // 触发,hr 在任意位置触发;注册顺序决定优先级(与 syntax/index.ts 对齐)。
  registerBlockSyntax(frontmatterSyntax)
  registerBlockSyntax(hrSyntax)
  registerBlockSyntax(alertSyntax)
  registerInlineSyntax(linkSyntax)
  registerInlineSyntax(footnoteRefSyntax)
  registerInlineSyntax(inlineMathSyntax)
  // 与 syntax/index.ts 注册顺序对齐:emphasisStar → strong → sub → strike →
  // emphasisUnderscore → highlight → underline → sup
  registerInlineSyntax(emphasisStarSyntax)
  registerInlineSyntax(strongSyntax)
  registerInlineSyntax(subSyntax)
  registerInlineSyntax(strikeSyntax)
  registerInlineSyntax(emphasisUnderscoreSyntax)
  registerInlineSyntax(highlightSyntax)
  registerInlineSyntax(underlineSyntax)
  registerInlineSyntax(supSyntax)
  registerInlineSyntax(inlineCodeSyntax)
  registerInlineSyntax(htmlTagSyntax)
})

function mountView(blocks: ReturnType<typeof schema.node>[] = [schema.node('paragraph')]): {
  view: EditorView
  cleanup: () => void
} {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const doc = schema.node('doc', null, blocks)
  const state = EditorState.create({
    schema,
    doc,
    selection: TextSelection.atEnd(doc),
    plugins: [linkClickPlugin, syntaxAutoFormatPlugin, taskListPlugin],
  })
  const view = new EditorView(host, { state })
  return { view, cleanup: () => { view.destroy(); host.remove() } }
}

// 在 pos 位置插入文本(模拟用户键入)。先把 selection 置到 pos,再 insertText
// —— 这样 ProseMirror / 后续 appendTransaction 修改 doc 时,selection 由
// tr.mapping 自动平移,不需要测试自己算最终位置(算了也不准:框架会在
// 同一笔 appendTransaction 内吃掉前缀,doc 长度比 pos+text.length 短)。
function typeAt(view: EditorView, pos: number, text: string) {
  const tr1 = view.state.tr.setSelection(
    TextSelection.create(view.state.doc, pos),
  )
  view.dispatch(tr1)
  view.dispatch(view.state.tr.insertText(text))
}

describe('syntaxAutoFormat: block syntaxes', () => {
  it('"# " ~ "###### " 各级 heading 都能触发', () => {
    for (let i = 1; i <= 6; i++) {
      const { view, cleanup } = mountView()
      typeAt(view, 1, '#'.repeat(i) + ' ')
      const block = view.state.doc.firstChild!
      expect(block.type.name).toBe('heading')
      expect(block.attrs.level).toBe(i)
      cleanup()
    }
  })

  it('段中(非段首)输入 "### " 不触发', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('foo ')]),
    ])
    // 在 "foo " 之后插 "### "
    typeAt(view, 5, '### ')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('paragraph')
    expect(block.textContent).toBe('foo ### ')
    cleanup()
  })

  it('软换行段落首行键入 "##### " → 仅首行转 h5，次行保留为 paragraph', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('发展重点'),
        schema.node('hardbreak'),
        schema.text('围绕啤酒饮品'),
      ]),
    ])
    typeAt(view, 1, '##### ')
    const doc = view.state.doc
    expect(doc.childCount).toBe(2)
    expect(doc.child(0).type.name).toBe('heading')
    expect(doc.child(0).attrs.level).toBe(5)
    expect(doc.child(0).textContent).toBe('发展重点')
    expect(doc.child(1).type.name).toBe('paragraph')
    expect(doc.child(1).textContent).toBe('围绕啤酒饮品')
    cleanup()
  })

  it('"> " 段首键入 → 转 blockquote', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '> ')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('blockquote')
    expect(block.firstChild?.type.name).toBe('paragraph')
    cleanup()
  })

  it('"- " 段首键入 → 转 bullet_list', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '- ')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('bullet_list')
    const item = block.firstChild!
    expect(item.type.name).toBe('list_item')
    expect(item.attrs.checked).toBeNull()
    cleanup()
  })

  it('"- [x] " 段首键入 → 转 task list_item', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '- [x] ')
    const item = view.state.doc.firstChild!.firstChild!
    expect(item.type.name).toBe('list_item')
    expect(item.attrs.checked).toBe(true)
    cleanup()
  })

  it('"- [ ] " 段首键入 → 转未勾选 task', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '- [ ] ')
    const item = view.state.doc.firstChild!.firstChild!
    expect(item.attrs.checked).toBe(false)
    cleanup()
  })

  it('先输入 "- " 生成列表,再输入 "[ ] " → 升级为未勾选 task item', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '- ')
    typeAt(view, 3, '[ ] ')
    const item = view.state.doc.firstChild!.firstChild!
    expect(item.attrs.checked).toBe(false)
    expect(item.firstChild!.textContent).toBe('')
    const li = view.dom.querySelector('li')!
    expect(li.getAttribute('data-item-type')).toBe('task')
    expect(li.querySelector('.task-checkbox')).not.toBeNull()
    cleanup()
  })

  it('先输入 "- " 生成列表,再输入 "[x] " → 升级为已勾选 task item', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '- ')
    typeAt(view, 3, '[x] ')
    const item = view.state.doc.firstChild!.firstChild!
    expect(item.attrs.checked).toBe(true)
    expect(item.firstChild!.textContent).toBe('')
    const li = view.dom.querySelector('li')!
    expect(li.getAttribute('data-item-type')).toBe('task')
    expect(li.getAttribute('data-checked')).toBe('true')
    expect(li.querySelector('.task-checkbox')).not.toBeNull()
    cleanup()
  })

  it('"1. " 段首键入 → 转 ordered_list,start=1', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '1. ')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('ordered_list')
    expect(block.attrs.order).toBe(1)
    cleanup()
  })

  it('"42. " 段首键入 → 转 ordered_list,start=42', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '42. ')
    expect(view.state.doc.firstChild!.attrs.order).toBe(42)
    cleanup()
  })

  it('"```js " 段首键入不立即转 code_block,允许继续编辑 language', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '```js ')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('paragraph')
    expect(block.textContent).toBe('```js ')
    cleanup()
  })

  it('"```js" + Enter → code_block,language=js', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '```js')
    expect(codeBlockEnterCommand(view.state, view.dispatch.bind(view))).toBe(true)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('code_block')
    expect(block.attrs.language).toBe('js')
    cleanup()
  })

  it('"``` js" + Enter → code_block,language=js', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '``` js')
    expect(codeBlockEnterCommand(view.state, view.dispatch.bind(view))).toBe(true)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('code_block')
    expect(block.attrs.language).toBe('js')
    cleanup()
  })

  it('"``` " + Enter(无 lang)→ code_block,language 为空', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '``` ')
    expect(codeBlockEnterCommand(view.state, view.dispatch.bind(view))).toBe(true)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('code_block')
    expect(block.attrs.language).toBe('')
    cleanup()
  })

  // hr 在 frontmatter 之后匹配:首段 `--- ` 已被 frontmatter 抢占,故 hr 测试
  // 必须在非首段触发(第二段才是 hr 的管辖域)。
  it('"--- " 整段单独行 → 转 hr', () => {
    const { view, cleanup } = mountView([schema.node('paragraph'), schema.node('paragraph')])
    // 第二段起点:doc open(1) + 首段空 paragraph(nodeSize 2) = 3
    typeAt(view, 3, '--- ')
    expect(view.state.doc.child(1)!.type.name).toBe('hr')
    cleanup()
  })

  it('CommonMark thematic break 空格触发:*** / ___ / ---- / - - - 均转 hr', () => {
    for (const text of ['*** ', '___ ', '---- ', ' - - - ']) {
      const { view, cleanup } = mountView()
      typeAt(view, 1, text)
      expect(view.state.doc.firstChild!.type.name).toBe('hr')
      cleanup()
    }
  })

  // frontmatterSyntax 是空格触发(同 hr 范式):裸 `---` 不触发,留给
  // frontmatterEnterCommand 的 Enter 通道接管;否则第三根 `-` 落下的瞬间
  // 就被立刻解析成 frontmatter,与"--- + Enter 才解析"的需求不符。
  it('"---" 不在第三个连字符处立即转 frontmatter,等待空格或 Enter 触发', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '---')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('paragraph')
    expect(block.textContent).toBe('---')
    cleanup()
  })

  it('"--- " 空格触发 → 转 frontmatter(yaml)', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '--- ')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('frontmatter')
    expect(block.attrs.lang).toBe('yaml')
    cleanup()
  })

  it('"+++ " 空格触发 → 转 frontmatter(toml)', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '+++ ')
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('frontmatter')
    expect(block.attrs.lang).toBe('toml')
    cleanup()
  })

  it('"---" + Enter → 转 hr', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '---')
    expect(hrEnterCommand(view.state, view.dispatch.bind(view))).toBe(true)
    expect(view.state.doc.firstChild!.type.name).toBe('hr')
    cleanup()
  })

  it('非 thematic break 行 Enter 不转 hr', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, 'abc---')
    expect(hrEnterCommand(view.state, view.dispatch.bind(view))).toBe(false)
    expect(view.state.doc.firstChild!.type.name).toBe('paragraph')
    cleanup()
  })

  it('4 个前导空格的 "---" 按 CommonMark 不作为 hr 自动转换', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '    --- ')
    expect(view.state.doc.firstChild!.type.name).toBe('paragraph')
    expect(hrEnterCommand(view.state, view.dispatch.bind(view))).toBe(false)
    cleanup()
  })

  it('blockquote 内 "[!NOTE]" + Enter → 转 alert(变体小写)', () => {
    // 起始 doc:blockquote(paragraph("[!NOTE"))  —— 用户敲了一半
    // 模拟用户敲完最后的 ']' 然后按 Enter:这两步等价于在 marker 段尾插入
    // ']' + 调 splitBlock 切第二段。这两笔都让 marker 段 dirty,框架的
    // dirty-range 自然能扫到它(与生产路径一致)。
    const { view, cleanup } = mountView([
      schema.node('blockquote', null, [
        schema.node('paragraph', null, [schema.text('[!NOTE')]),
      ]),
    ])
    // 1. 在 marker 段尾追加 ']'
    const markerEnd = 1 + 1 + 6 // bq.open + p.open + 6 字
    view.dispatch(view.state.tr.insertText(']', markerEnd))
    // 2. 模拟 Enter:在 marker 段尾(']' 之后)splitBlock,分裂出第二段
    view.dispatch(view.state.tr.split(markerEnd + 1))

    const top = view.state.doc.firstChild!
    expect(top.type.name).toBe('alert')
    expect(top.attrs.variant).toBe('note')
    // alert 内剩 1 段(原 marker 段被剥掉,保留 split 出的空段)
    expect(top.childCount).toBe(1)
    expect(top.firstChild!.type.name).toBe('paragraph')
    cleanup()
  })

  it('blockquote 只有 1 段(用户还没按 Enter)→ 不触发', () => {
    const { view, cleanup } = mountView([
      schema.node('blockquote', null, [
        schema.node('paragraph', null, [schema.text('[!NOTE')]),
      ]),
    ])
    // 只补 ']',不 split,模拟用户敲完 marker 但没按 Enter
    const markerEnd = 1 + 1 + 6
    view.dispatch(view.state.tr.insertText(']', markerEnd))
    // 应仍是 blockquote
    expect(view.state.doc.firstChild!.type.name).toBe('blockquote')
    cleanup()
  })

  it('普通段落(不在 blockquote 内)输入 "[!NOTE]" 不触发 alert', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('[!NOTE')]),
    ])
    view.dispatch(view.state.tr.insertText(']', 1 + 6))
    // 顶层段落,不该转 alert
    expect(view.state.doc.firstChild!.type.name).toBe('paragraph')
    cleanup()
  })

  it('alert 5 种 variant 都能识别', () => {
    for (const v of ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']) {
      const text = `[!${v}`
      const { view, cleanup } = mountView([
        schema.node('blockquote', null, [
          schema.node('paragraph', null, [schema.text(text)]),
        ]),
      ])
      const markerEnd = 1 + 1 + text.length
      view.dispatch(view.state.tr.insertText(']', markerEnd))
      view.dispatch(view.state.tr.split(markerEnd + 1))
      const top = view.state.doc.firstChild!
      expect(top.type.name).toBe('alert')
      expect(top.attrs.variant).toBe(v.toLowerCase())
      cleanup()
    }
  })

  it('alert variant 大小写不敏感(与 remarkAlert 对齐)', () => {
    for (const v of ['note', 'Tip', 'Important', 'warning', 'caUTION']) {
      const text = `[!${v}`
      const { view, cleanup } = mountView([
        schema.node('blockquote', null, [
          schema.node('paragraph', null, [schema.text(text)]),
        ]),
      ])
      const markerEnd = 1 + 1 + text.length
      view.dispatch(view.state.tr.insertText(']', markerEnd))
      view.dispatch(view.state.tr.split(markerEnd + 1))
      const top = view.state.doc.firstChild!
      expect(top.type.name).toBe('alert')
      expect(top.attrs.variant).toBe(v.toLowerCase())
      cleanup()
    }
  })

  it('alert 非法 variant "[!FOO]" 不被识别为 alert(防御 i flag 副作用)', () => {
    const text = '[!FOO'
    const { view, cleanup } = mountView([
      schema.node('blockquote', null, [
        schema.node('paragraph', null, [schema.text(text)]),
      ]),
    ])
    const markerEnd = 1 + 1 + text.length
    view.dispatch(view.state.tr.insertText(']', markerEnd))
    view.dispatch(view.state.tr.split(markerEnd + 1))
    // 仍是 blockquote,不是 alert
    expect(view.state.doc.firstChild!.type.name).toBe('blockquote')
    cleanup()
  })
})

describe('回归: 表格单元格与带 mark 段首不触发块级语法', () => {
  it('粘贴含 "**1. 本地模型**" 等有序列表前缀的 Markdown 表格保持单张完整表格', () => {
    const md = [
      '| 路线 | 研发与包体积成本 | 长期维护负担 | 适合解决什么问题 |',
      '| :--- | :--- | :--- | :--- |',
      '| **1. 本地模型**（如本地 OCR/本地 LLM） | **极高**（二进制膨胀、跨平台编译地狱） | **极高** | 离线隐私极端场景（**建议坚决不做**） |',
      '| **2. 克制的 BYOK**（仅支持 OpenAI 兼容接口） | **很低**（零 SDK 依赖，原生 `fetch` + SSE 流式解析，约 300~500 行 TS，包体积 +0KB） | **中低**（主要是调优少数几个固定场景的 Prompt 和交互态） | **文档内即时微操**：选中一段话转表格/Mermaid、局部润色、单条批注就地改写 |',
      '| **3. 拥抱外部 Agent**（像 Obsidian 开放 CLI / MCP） | **低~中**（Tauri Rust 端开个本地 IPC/HTTP 或薄 CLI 暴露状态） | **极低**（不操心模型迭代、Token 计费、多文件 RAG 上下文） | **重度任务**：跨多篇 PRD/架构文档重构、读代码写文档、全文审校 |',
    ].join('\n')

    const { view, cleanup } = mountView()
    const parsed = fromMarkdown(md, schema)
    view.dispatch(view.state.tr.replaceSelection(new Slice(parsed.content, 0, 0)))

    const tables: string[] = []
    let orderedListCount = 0
    view.state.doc.forEach((child) => {
      if (child.type.name === 'table') tables.push(`${child.childCount}`)
      if (child.type.name === 'ordered_list') orderedListCount++
    })

    expect(tables).toEqual(['4'])
    expect(orderedListCount).toBe(0)
    const table = view.state.doc.firstChild!
    expect(table.type.name).toBe('table')
    expect(table.child(0).type.name).toBe('table_header_row')
    expect(table.child(1).child(0).textContent).toBe('1. 本地模型（如本地 OCR/本地 LLM）')
    expect(table.child(2).child(0).textContent).toBe('2. 克制的 BYOK（仅支持 OpenAI 兼容接口）')
    expect(table.child(3).child(0).textContent).toBe('3. 拥抱外部 Agent（像 Obsidian 开放 CLI / MCP）')
    cleanup()
  })

  it('在 table_cell 内键入块级前缀（1. / - / > / # / --- ）不撕裂表格且保留文本，行内语法仍生效', () => {
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create(null, schema.text('H'))),
      ]),
      schema.nodes.table_row.create(null, [
        schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      ]),
    ])
    const doc = schema.node('doc', null, [table])
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView(host, {
      state: EditorState.create({ schema, doc, plugins: [syntaxAutoFormatPlugin] }),
    })

    let cellParaStart = -1
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'table_cell') {
        cellParaStart = pos + 2
        return false
      }
      return true
    })
    expect(cellParaStart).toBeGreaterThan(0)

    for (const prefix of ['1. item', '- item', '> quote', '# title', '--- ']) {
      const cell = view.state.doc.firstChild!.child(1).child(0)
      const from = cellParaStart
      const to = cellParaStart + cell.firstChild!.content.size
      view.dispatch(view.state.tr.insertText(prefix, from, to))
      expect(view.state.doc.childCount).toBe(1)
      expect(view.state.doc.firstChild!.type.name).toBe('table')
      expect(view.state.doc.firstChild!.child(1).child(0).textContent).toBe(prefix)
    }

    // 行内语法在单元格内仍应正常转换
    const cell = view.state.doc.firstChild!.child(1).child(0)
    const to = cellParaStart + cell.firstChild!.content.size
    view.dispatch(view.state.tr.insertText('**加粗**', cellParaStart, to))
    const cellPara = view.state.doc.firstChild!.child(1).child(0).firstChild!
    expect(cellPara.textContent).toBe('加粗')
    expect(cellPara.firstChild!.marks.some(m => m.type.name === 'strong')).toBe(true)

    view.destroy()
    host.remove()
  })

  it('普通段落粘贴 "**1. 标题**" 不被二次转为 ordered_list', () => {
    const { view, cleanup } = mountView()
    const parsed = fromMarkdown('**1. 标题**正文', schema)
    view.dispatch(view.state.tr.replaceSelection(new Slice(parsed.content, 0, 0)))

    expect(view.state.doc.childCount).toBe(1)
    expect(view.state.doc.firstChild!.type.name).toBe('paragraph')
    expect(view.state.doc.firstChild!.textContent).toBe('1. 标题正文')
    expect(view.state.doc.firstChild!.firstChild!.marks.some(m => m.type.name === 'strong')).toBe(true)
    cleanup()
  })
})
