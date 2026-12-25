import { describe, expect, it, beforeAll } from 'vitest'

import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { baseKeymap } from 'prosemirror-commands'

import { keymap } from 'prosemirror-keymap'

import { schema } from '../editor/schema'

import { linkClickPlugin } from '../plugins/linkClick'

import { createImageEditPlugin, triggerImageEdit } from '../image/imageEditPlugin'

import { imageKeymapPlugin } from '../image/imageKeymap'

import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'

import { taskListPlugin } from '../nodes/TaskListNodeView'

import { registerBlockSyntax, registerInlineSyntax, _resetSyntaxRegistry } from '../editor/syntaxRegistry'

import { headingSyntax } from '../syntax/block/heading'

import { codeBlockSyntax } from '../syntax/block/codeBlock'

import { blockquoteSyntax } from '../syntax/block/blockquote'

import { bulletListSyntax } from '../syntax/block/bulletList'

import { orderedListSyntax } from '../syntax/block/orderedList'

import { hrSyntax } from '../syntax/block/hr'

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

describe('syntaxAutoFormat: 黑名单 / 防死循环', () => {
  it('code_block 内字面量 "### " 不被转 heading', () => {
    const { view, cleanup } = mountView([
      schema.node('code_block', { language: '' }, [schema.text('### foo\nbar')]),
    ])
    // doc 起点是 code_block,无 paragraph 在前;触发一个 noop transaction
    view.dispatch(view.state.tr.insertText(' ', view.state.doc.content.size))
    expect(view.state.doc.firstChild!.type.name).toBe('code_block')
    expect(view.state.doc.firstChild!.textContent.startsWith('### foo')).toBe(true)
    cleanup()
  })

  it('已转 heading 后再 dispatch noop selection → doc 不再变化', () => {
    const { view, cleanup } = mountView()
    typeAt(view, 1, '## ')
    expect(view.state.doc.firstChild!.type.name).toBe('heading')
    const docBefore = view.state.doc.toString()

    // noop selection 变更:不应再次触发任何转换
    view.dispatch(view.state.tr.setSelection(TextSelection.atStart(view.state.doc)))
    expect(view.state.doc.toString()).toBe(docBefore)
    cleanup()
  })

  it('转换后产生的 footnote_reference 不会被自身正则再次抓回', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, '[^a]')
    // 触发额外 transaction:再补一个无关字符,应该正常插入,不应让现有 footnote_ref 被再处理
    typeAt(view, view.state.doc.content.size - 1, 'x')
    let refCount = 0
    view.state.doc.descendants((n) => {
      if (n.type.name === 'footnote_reference') refCount++
    })
    expect(refCount).toBe(1)
    cleanup()
  })
})

describe('syntaxAutoFormat: image edit session 退避', () => {
  it('图片源码 ![alt](src) 不被 inline link 正则吃成 link mark', () => {
    // 回归:无 title 源码 `![alt](src)` 内层 `[alt](src)` 正好命中 link inline
    // 正则;imageEdit session 必须让 syntaxAutoFormat 退避,否则 `!` 成孤儿、
    // alt 被包成 link mark,用户看到的源码被即时转成渲染态 link。
    const imageNode = schema.nodes.image.create({ src: 'a.png', alt: 'alt', title: '' })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = schema.node('doc', null, [schema.node('paragraph', null, [imageNode])])
    const state = EditorState.create({
      schema,
      doc,
      plugins: [linkClickPlugin, createImageEditPlugin({ proxyDomURL: (u) => u }), syntaxAutoFormatPlugin],
    })
    const view = new EditorView(host, { state })

    let pos = -1
    view.state.doc.descendants((n, p) => {
      if (n.type.name === 'image') { pos = p; return false }
      return true
    })
    triggerImageEdit(view, pos)

    // 源码保留为纯文本,未被转成 link mark
    expect(view.state.doc.textContent).toBe('![alt](a.png)')
    let hasLink = false
    view.state.doc.descendants((n) => {
      if (n.isText && n.marks.some(m => m.type.name === 'link')) hasLink = true
    })
    expect(hasLink).toBe(false)

    view.destroy()
    host.remove()
  })
})

// =====================================================================
//  语法闭合后继续输入不继承 mark
// =====================================================================

describe('syntaxAutoFormat: 闭合后继续输入不继承 mark', () => {
  // 用户主诉:`**bold**` / `==hl==` / `*it*` 等闭合后继续输入仍是粗体/高亮/斜体。
  // 根因:apply 后光标停在 inner 末尾 = inclusive mark 右边界,storedMarks=null 时
  // ProseMirror 回退到 $from.marks()(含该 mark)→ 继续继承。
  // 修复:apply 末尾 removeStoredMark(markType) → storedMarks=[] 覆盖继承。
  // 不用 inclusive:false —— 会破坏 Ctrl+B 连续输入(storedMark 首字符消耗后靠
  // inclusive 边界继承);link 能用 inclusive:false 因它不靠 Ctrl+B 连续输入。

  /** 输入完整语法后继续输入 X,返回 X 是否带 markName(bug=true / 修复=false) */
  function continueTypingHasMark(input: string, markName: string): boolean {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('See ')]),
    ])
    typeAt(view, 5, input)
    // 闭合后继续输入 X(inner 不含 X,故 includes('X') 只命中继续输入的节点)
    view.dispatch(view.state.tr.insertText('X', view.state.selection.head))
    const para = view.state.doc.firstChild!
    const x = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => (c.text || '').includes('X'))
    const has = x?.marks.some(m => m.type.name === markName) ?? false
    cleanup()
    return has
  }

  it.each([
    ['**bold**', 'strong'],
    ['__bold__', 'strong'],
    ['*italic*', 'emphasis'],
    ['_italic_', 'emphasis'],
    ['~~strike~~', 'strike_through'],
    ['==hl==', 'highlight'],
    ['<u>u</u>', 'underline'],
    ['`code`', 'code'],
  ])('"%s" 闭合后继续输入不继承 %s', (input, markName) => {
    expect(continueTypingHasMark(input, markName)).toBe(false)
  })

  // hr 可选中 + select-then-delete 路径测试。
  // hr 是 block+atom 节点,点击后走 NodeSelection 选中(同 math_block 范式),
  // 再按 Backspace 由 baseKeymap 整块删除。
  // 需要 syntaxAutoFormatPlugin(--- 转 hr)+ imageKeymapPlugin(hr 在 ATOM_TYPES)
  // + baseKeymap(删 NodeSelection),单独建一个带 keymap 的 mount。
  describe('hr 可选中 + select-then-delete', () => {
    function mountViewWithKeymap(blocks: ReturnType<typeof schema.node>[] = [schema.node('paragraph')]) {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const doc = schema.node('doc', null, blocks)
      const state = EditorState.create({
        schema,
        doc,
        selection: TextSelection.atEnd(doc),
        plugins: [
          linkClickPlugin,
          syntaxAutoFormatPlugin,
          imageKeymapPlugin,
          keymap({ Backspace: baseKeymap['Backspace'] }),
          keymap({ Delete: baseKeymap['Delete'] }),
        ],
      })
      const view = new EditorView(host, { state })
      return { view, cleanup: () => { view.destroy(); host.remove() } }
    }

    // 模拟一次 Backspace 按键:调 imageKeymap 的 handleKeyDown handler。
    // prosemirror-keymap 1.2.x 不把命令暴露在 spec 上,需走 handleKeyDown prop。
    function pressBackspace(view: EditorView): boolean {
      const handler = (imageKeymapPlugin.spec as any).props
        ?.handleKeyDown
      if (!handler) throw new Error('imageKeymap.handleKeyDown not found')
      const event = {
        key: 'Backspace',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        preventDefault() {},
      } as unknown as KeyboardEvent
      return handler(view, event)
    }

    it('"--- " 转 hr,点击选中 hr 后再按 Backspace → 删除 hr', () => {
      // 两段:首段空 paragraph 占位,第二段 `--- ` 转 hr(首段已被 frontmatter 抢占)。
      const { view, cleanup } = mountViewWithKeymap([schema.node('paragraph'), schema.node('paragraph')])
      // 第二段内容起点 = doc open(1) + 首段 nodeSize(2) = 3
      typeAt(view, 3, '--- ')
      expect(view.state.doc.child(1)!.type.name).toBe('hr')
      expect(view.state.doc.childCount).toBe(3) // 首段 + hr + 尾部段落

      // 模拟点击 hr → NodeSelection 选中 hr 块。
      // hr 是 block atom(nodeSize 1)。两段场景下 doc 结构为
      //   paragraph[0,2) | hr[2,3) | paragraph[3,6),
      // 故 hr 的 $before = 2(实测 NodeSelection 锚点落在 2 而非 3)。
      const hrBlockPos = 2
      view.dispatch(view.state.tr.setSelection(
        NodeSelection.create(view.state.doc, hrBlockPos),
      ))
      expect(view.state.selection instanceof NodeSelection).toBe(true)
      expect((view.state.selection as NodeSelection).node.type.name).toBe('hr')

      // imageKeymap 对已选中的 atom 返回 false,让 baseKeymap 删。
      const handled = pressBackspace(view)
      expect(handled).toBe(false)

      // 走 baseKeymap 删除:block NodeSelection 整块删掉(等价于用户按 Backspace)。
      baseKeymap['Backspace'](view.state, (t: any) => view.dispatch(t))
      // hr 应被删,doc 剩首段 + 尾部段落。
      expect(view.state.doc.childCount).toBe(2)
      expect(view.state.doc.child(1)!.type.name).toBe('paragraph')
      cleanup()
    })

    it('imageKeymap 把 hr 纳入 atom 保护( Delete 键从 hr 前删→先选中 )', () => {
      const { view, cleanup } = mountViewWithKeymap()
      // 构造 [paragraph("above"), hr],光标在 paragraph 末尾(紧贴 hr 前)。
      // paragraph nodeSize = 7(开+5text+闭),其 depth-0 结束位置 = 7(此时 na=hr)。
      const para = schema.node('paragraph', null, [schema.text('above')])
      const hr = schema.node('hr')
      const doc = schema.node('doc', null, [para, hr])
      const paraEnd = para.nodeSize // depth-0 上 paragraph 结束位置(na=hr)
      const state = EditorState.create({
        schema,
        doc,
        selection: TextSelection.create(doc, paraEnd),
        plugins: [imageKeymapPlugin],
      })
      view.updateState(state)
      expect(view.state.selection.empty).toBe(true)

      // Delete 键:imageKeymap 应消费并把选区设成 NodeSelection 指向 hr。
      const handler = (imageKeymapPlugin.spec as any).props?.handleKeyDown
      const ev = {
        key: 'Delete', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {},
      } as unknown as KeyboardEvent
      const handled = handler(view, ev)
      expect(handled).toBe(true)
      expect(view.state.selection instanceof NodeSelection).toBe(true)
      expect((view.state.selection as NodeSelection).node.type.name).toBe('hr')
      cleanup()
    })
  })

  it('回归:手动 addStoredMark 后连续输入仍继承 strong(确认 inclusive 未被破坏)', () => {
    // removeStoredMark 只影响语法 apply 那一笔的 storedMarks,不改 schema 的
    // inclusive(默认 true)。Ctrl+B 路径(addStoredMark 后连续输入)依赖 inclusive:
    // 首字符消耗 storedMark 后,后续字符靠 inclusive 边界继承。此用例锁定该约束,
    // 防止未来误把 strong 改成 inclusive:false 回退性地"解决"本 bug。
    const { view, cleanup } = mountView()
    const strongType = schema.marks.strong
    view.dispatch(view.state.tr.addStoredMark(strongType.create()))
    view.dispatch(view.state.tr.insertText('b'))
    view.dispatch(view.state.tr.insertText('o'))
    view.dispatch(view.state.tr.insertText('x'))
    const para = view.state.doc.firstChild!
    const box = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find(c => c.text === 'box')
    expect(box?.marks.some(m => m.type.name === 'strong')).toBe(true)
    cleanup()
  })
})
