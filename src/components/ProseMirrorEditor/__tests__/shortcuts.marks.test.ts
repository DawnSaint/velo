import { describe, expect, it, beforeEach } from 'vitest'

import { EditorState, TextSelection, Plugin } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { linkClickPlugin, linkClickPluginKey } from '../plugins/linkClick'

import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'

import { registerShortcut, getShortcuts, _resetShortcutRegistry, type ShortcutCommand } from '../editor/shortcuts/registry'

import { toggleMarkWithWrap, isMarkActive, clearInlineFormat } from '../editor/shortcuts/commands/markCommands'

import { toMarkdown } from '../editor/markdownIO'

import { triggerLinkEdit, triggerImageInsert } from '../editor/shortcuts/commands/linkCommands'

import { createImageEditPlugin, imageEditKey } from '../image/imageEditPlugin'

function mountView(blocks: ReturnType<typeof schema.node>[] = [schema.node('paragraph')], plugins: Plugin[] = [linkClickPlugin, syntaxAutoFormatPlugin]): {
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
    plugins,
  })
  const view = new EditorView(host, { state })
  return { view, cleanup: () => { view.destroy(); host.remove() } }
}

// ============================================================
//  registry
// ============================================================

describe('shortcuts: registry', () => {
  beforeEach(() => {
    _resetShortcutRegistry()
  })

  it('registerShortcut + getShortcuts 双向一致', () => {
    const cmd: ShortcutCommand = () => true
    registerShortcut({ key: 'Mod-x', command: cmd, label: '测试', group: 'system' })
    const list = getShortcuts()
    expect(list.length).toBe(1)
    expect(list[0].key).toBe('Mod-x')
    expect(list[0].command).toBe(cmd)
  })

  it('同名 registerShortcut 覆盖(后注册覆盖前注册,HMR 友好)', () => {
    const cmd1: ShortcutCommand = () => false
    const cmd2: ShortcutCommand = () => true
    registerShortcut({ key: 'Mod-x', command: cmd1, label: 'v1', group: 'system' })
    registerShortcut({ key: 'Mod-x', command: cmd2, label: 'v2', group: 'system' })
    const list = getShortcuts()
    expect(list.length).toBe(1)
    expect(list[0].label).toBe('v2')
  })

  it('_resetShortcutRegistry 清空所有', () => {
    registerShortcut({ key: 'Mod-x', command: () => true, label: 'x', group: 'system' })
    expect(getShortcuts().length).toBe(1)
    _resetShortcutRegistry()
    expect(getShortcuts().length).toBe(0)
  })

})

// ============================================================
//  toggleMarkWithWrap
// ============================================================

describe('shortcuts: toggleMarkWithWrap', () => {
  it('选区非空 → toggle strong mark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hello world')]),
    ])
    // 选区 "hello"
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, 1, 6),
    ))
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    cmd(view.state, view.dispatch)
    const para = view.state.doc.firstChild!
    const bold = Array.from({ length: para.childCount }, (_, i) => para.child(i))
      .find((c: any) => c.text === 'hello')
    expect(bold?.marks.some((m: any) => m.type.name === 'strong')).toBe(true)
    cleanup()
  })

  it('选区空 + 空白处未在 mark 内 → 插 `****` + 光标居中 + setStoredMark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hi ')]),
    ])
    // selection at pos 4 (after trailing space)
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    cmd(view.state, view.dispatch)
    expect(view.state.doc.textContent).toBe('hi ****')
    // 光标在 `hi ****` 中间(pos 6)
    expect(view.state.selection.from).toBe(6)
    // storedMarks 包含 strong
    expect(view.state.storedMarks?.some(m => m.type.name === 'strong')).toBe(true)
    cleanup()
  })

  it('选区空 + 光标在英文单词内 → 自动对整个单词加粗(Typora 风格)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hello world, test')]),
    ])
    // 光标在 'wo|rld' (pos 9)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 9)))
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    cmd(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('hello **world**, test')
    // 再按一次撤销加粗
    cmd(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('hello world, test')
    cleanup()
  })

  it('选区空 + 中英文分界与标点边界 → 仅对光标所在短句/词应用格式', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('今天学习Velo编辑器，明天休息。')]),
    ])
    const bold = toggleMarkWithWrap(schema.marks.strong, '**')
    // 光标在 '今天|学习Velo...' (pos 3) → 加粗 '今天学习'
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    bold(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('**今天学习**Velo编辑器，明天休息。')

    // 光标在 '...Ve|lo...' (pos 7) → 用斜体仅标记 'Velo'(中英文分界不吞中文)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)))
    toggleMarkWithWrap(schema.marks.emphasis, '*')(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('**今天学习***Velo*编辑器，明天休息。')

    // 光标在 '...，明|天休息。' (pos 14) → 用高亮标记 '明天休息'(不吞标点)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 14)))
    toggleMarkWithWrap(schema.marks.highlight, '==')(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('**今天学习***Velo*编辑器，==明天休息==。')
    cleanup()
  })

  it('选区空 + 英文缩写 don\'t 保持整词、引号不吞入', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('don\'t \'stop\'')]),
    ])
    const bold = toggleMarkWithWrap(schema.marks.strong, '**')
    // 光标在 "do|n't" (pos 3)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    bold(view.state, view.dispatch)
    // 光标在 "'st|op'" (pos 10)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 10)))
    bold(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('**don\'t** \'**stop**\'')
    cleanup()
  })

  it('选区空 + 光标紧贴词左边界 hello |world 连续按两次可开可关', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hello world')]),
    ])
    // 光标在 'hello |world' (pos 7)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)))
    const bold = toggleMarkWithWrap(schema.marks.strong, '**')
    bold(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('hello **world**')
    bold(view.state, view.dispatch)
    expect(toMarkdown(view.state.doc).trim()).toBe('hello world')
    cleanup()
  })

  it('选区空 + 标点末尾你好，| → 插包裹符而非吞标点', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('你好，')]),
    ])
    const bold = toggleMarkWithWrap(schema.marks.strong, '**')
    bold(view.state, view.dispatch)
    expect(view.state.doc.textContent).toBe('你好，****')
    expect(view.state.selection.from).toBe(6)
    cleanup()
  })

  it('选区空 + 已在 strong mark 内 → 剥除 strong mark 并 removeStoredMark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('bold', [schema.marks.strong.create()])]),
    ])
    // 光标在 "bold" 中间
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    expect(isMarkActive(view.state, schema.marks.strong)).toBe(true)
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    cmd(view.state, view.dispatch)
    // 文本保留,但 strong mark 已被剥除
    expect(view.state.doc.textContent).toBe('bold')
    expect(isMarkActive(view.state, schema.marks.strong)).toBe(false)
    // storedMarks 中 strong 被移除
    expect(view.state.storedMarks?.some(m => m.type.name === 'strong') ?? false).toBe(false)
    cleanup()
  })

  it('选区空连续按两次 Ctrl-B(空白处)→ 插入 `****` 后再干净移除', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hi ')]),
    ])
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    cmd(view.state, view.dispatch)
    expect(view.state.doc.textContent).toBe('hi ****')
    cmd(view.state, view.dispatch)
    expect(view.state.doc.textContent).toBe('hi ')
    expect(view.state.storedMarks?.some(m => m.type.name === 'strong') ?? false).toBe(false)
    cleanup()
  })

  it('code_block 内 → noop(false)', () => {
    const { view, cleanup } = mountView([
      schema.node('code_block', { language: '' }, [schema.text('let x = 1')]),
    ])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    const before = view.state.doc.toString()
    const result = cmd(view.state, view.dispatch)
    expect(result).toBe(false)
    expect(view.state.doc.toString()).toBe(before)
    cleanup()
  })

  it('inline code mark 内 → noop(false)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('code', [schema.marks.code.create()]),
        schema.text(' text'),
      ]),
    ])
    // 光标在 code 文本节点内
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    expect(cmd(view.state, view.dispatch)).toBe(false)
    cleanup()
  })

  it('linkClick session 内 → 只 setStoredMark,不插 `**`', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('https://example.com')]),
    ])
    // 启动 linkClick session
    view.dispatch(view.state.tr.setMeta(linkClickPluginKey, {
      type: 'start',
      session: {
        editFrom: 1,
        editTo: view.state.doc.content.size - 1,
        href: 'https://example.com',
        originalSource: '[example](https://example.com)',
      },
    }))
    expect(linkClickPluginKey.getState(view.state)?.session).not.toBeNull()
    const before = view.state.doc.textContent
    const cmd = toggleMarkWithWrap(schema.marks.strong, '**')
    cmd(view.state, view.dispatch)
    // 文档不变(没插 `****`)
    expect(view.state.doc.textContent).toBe(before)
    // storedMarks 有 strong
    expect(view.state.storedMarks?.some(m => m.type.name === 'strong')).toBe(true)
    cleanup()
  })

  it('link mark(closingMarker=null)→ 只 setStoredMark', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hi')]),
    ])
    const cmd = toggleMarkWithWrap(schema.marks.link, '[', null)
    cmd(view.state, view.dispatch)
    // 文档不变
    expect(view.state.doc.textContent).toBe('hi')
    // storedMarks 有 link
    expect(view.state.storedMarks?.some(m => m.type.name === 'link')).toBe(true)
    cleanup()
  })

  it('clearInlineFormat(Ctrl+\\): 选区非空清除全部行内格式', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('styled', [schema.marks.strong.create(), schema.marks.emphasis.create()]),
        schema.text(' plain'),
      ]),
    ])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 7)))
    expect(clearInlineFormat(view.state, view.dispatch)).toBe(true)
    expect(toMarkdown(view.state.doc).trim()).toBe('styled plain')
    cleanup()
  })

  it('clearInlineFormat(Ctrl+\\): 空选区落在嵌套格式内 → 剥除整段全部格式', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('a '),
        schema.text('bolditalic', [schema.marks.strong.create(), schema.marks.emphasis.create()]),
        schema.text(' b'),
      ]),
    ])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)))
    expect(clearInlineFormat(view.state, view.dispatch)).toBe(true)
    expect(toMarkdown(view.state.doc).trim()).toBe('a bolditalic b')
    cleanup()
  })

  it('triggerImageInsert(Ctrl+Shift+I): 插入图片源码并选中 url 启动 imageEdit session', () => {
    const { view, cleanup } = mountView(
      [schema.node('paragraph', null, [schema.text('pic')])],
      [createImageEditPlugin({ proxyDomURL: src => src }), syntaxAutoFormatPlugin],
    )
    // 选中 'pic'
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 4)))
    expect(triggerImageInsert(view.state, view.dispatch)).toBe(true)
    expect(view.state.doc.textContent).toBe('![pic](url)')
    expect(imageEditKey.getState(view.state)?.session).not.toBeNull()
    const { from, to } = view.state.selection
    expect(view.state.doc.textBetween(from, to)).toBe('url')
    cleanup()
  })
})

// ============================================================
//  linkCommands
// ============================================================

describe('shortcuts: triggerLinkEdit', () => {
  it('空选区 → 插入 [text](url) + 启动 linkClick session', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hello')]),
    ])
    // 光标在 pos 1
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
    triggerLinkEdit(view.state, view.dispatch)
    // 源码应该出现 [text](url)
    expect(view.state.doc.textContent).toContain('[text](url)')
    // linkClick session 启动了
    expect(linkClickPluginKey.getState(view.state)?.session).not.toBeNull()
    cleanup()
  })

  it('选中文本 → 用选中文本作 [text] 部分', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('click here for details')]),
    ])
    // 选中 "here"(pos 7-11)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7, 11)))
    triggerLinkEdit(view.state, view.dispatch)
    expect(view.state.doc.textContent).toContain('[here](url)')
    expect(linkClickPluginKey.getState(view.state)?.session).not.toBeNull()
    cleanup()
  })

  it('插入的源码不被 syntaxAutoFormat 抢转 link mark(setMeta 防御)', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('hi')]),
    ])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
    triggerLinkEdit(view.state, view.dispatch)
    // 文档里不应有 link mark —— 源码文字面量还在
    let hasLinkMark = false
    view.state.doc.descendants((n) => {
      if (n.marks.some((m: any) => m.type.name === 'link')) hasLinkMark = true
    })
    expect(hasLinkMark).toBe(false)
    cleanup()
  })
})
