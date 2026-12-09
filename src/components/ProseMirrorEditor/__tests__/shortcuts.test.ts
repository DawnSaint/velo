// v0.4.4 快捷键 declarative registry 集成测试
//
// 覆盖:
//   - 注册表可重置 / 重新注册
//   - toggleMarkWithWrap:
//     * 选区非空 → toggle
//     * 选区空 + 未在 mark 内 + 有闭合符 → 插 `**...**` + setStoredMark
//     * 选区空 + 在 mark 内 → removeStoredMark
//     * code_block 内 → noop(黑名单)
//     * linkClick session 内 → 只 setStoredMark,不插包裹符
//   - blockCommands:
//     * setHeading(2) → heading 2;再按一次 setHeading(2) → 退化为段落
//     * setParagraph → paragraph
//     * insertHr → hr 节点
//   - listCommands:wrapIn 系列
//   - tableCommands:insertTable2x2 → 光标进第一个 cell
//   - linkCommands:triggerLinkEdit → 启动 linkClick session

import { describe, expect, it, beforeEach } from 'vitest'
import { EditorState, TextSelection, Plugin } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { schema } from '../editor/schema'
import { linkClickPlugin, linkClickPluginKey } from '../plugins/linkClick'
import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'
import {
  registerShortcut,
  getShortcuts,
  _resetShortcutRegistry,
  type ShortcutCommand,
} from '../editor/shortcuts/registry'
import { toggleMarkWithWrap, isMarkActive, clearInlineFormat } from '../editor/shortcuts/commands/markCommands'
import { setHeading, setParagraph, insertHr, promoteHeading } from '../editor/shortcuts/commands/blockCommands'
import { fromMarkdown, toMarkdown } from '../editor/markdownIO'
import { wrapInBulletList, wrapInBlockquote, wrapInCodeBlock } from '../editor/shortcuts/commands/listCommands'
import {
  insertTable,
  insertTable2x2,
  canInsertTable,
  cmdAddRowAfter,
  cmdAddRowBefore,
  cmdDeleteRow,
  cmdDeleteColumn,
  setCellAlignment,
  cmdTableCellEnter,
  cmdTableCellHardBreak,
  cmdTableTab,
  cmdMoveRow,
  cmdMoveColumn,
} from '../editor/shortcuts/commands/tableCommands'
import { buildMarkdownTable } from '@/components/editor/tableInsert'
import { CellSelection } from 'prosemirror-tables'
import { createTableResizeCursorPlugin } from '../plugins/tableResizeCursor'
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
//  blockCommands
// ============================================================

describe('shortcuts: blockCommands', () => {
  it('setHeading(2) → heading 2', () => {
    const { view, cleanup } = mountView()
    const cmd = setHeading(schema, 2)
    cmd(view.state, view.dispatch)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('heading')
    expect(block.attrs.level).toBe(2)
    cleanup()
  })

  it('连续两次 setHeading(2) → 第二次退回段落', () => {
    const { view, cleanup } = mountView()
    const cmd = setHeading(schema, 2)
    cmd(view.state, view.dispatch)
    expect(view.state.doc.firstChild!.type.name).toBe('heading')
    cmd(view.state, view.dispatch)
    expect(view.state.doc.firstChild!.type.name).toBe('paragraph')
    cleanup()
  })

  it('setParagraph 在 heading 上 → 转 paragraph', () => {
    const { view, cleanup } = mountView([
      schema.node('heading', { level: 1 }, [schema.text('h')]),
    ])
    const cmd = setParagraph(schema)
    cmd(view.state, view.dispatch)
    expect(view.state.doc.firstChild!.type.name).toBe('paragraph')
    cleanup()
  })

  it('insertHr → 插入 hr 节点', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('above')]),
      schema.node('paragraph', null, [schema.text('below')]),
    ])
    // selection at pos between paragraphs (e.g., start of second para)
    const cmd = insertHr(schema)
    cmd(view.state, view.dispatch)
    let foundHr = false
    view.state.doc.descendants((n) => {
      if (n.type.name === 'hr') foundHr = true
    })
    expect(foundHr).toBe(true)
    cleanup()
  })

  it('软换行段落首行按 setHeading(5) → 仅首行转 h5，次行保留为 paragraph', () => {
    const parsed = fromMarkdown(
      '发展重点\n围绕啤酒饮品，重点引进麦芽、麦汁、啤酒花、制瓶、罐盖、外包装等项目',
      schema,
    )
    const { view, cleanup } = mountView([parsed.firstChild!])
    // 光标在 "发展|重点"(pos 3)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    setHeading(schema, 5)(view.state, view.dispatch)

    const doc = view.state.doc
    expect(doc.childCount).toBe(2)
    expect(doc.child(0).type.name).toBe('heading')
    expect(doc.child(0).attrs.level).toBe(5)
    expect(doc.child(0).textContent).toBe('发展重点')
    expect(doc.child(1).type.name).toBe('paragraph')
    expect(doc.child(1).textContent).toBe('围绕啤酒饮品，重点引进麦芽、麦汁、啤酒花、制瓶、罐盖、外包装等项目')
    // 光标保持在 "发展|重点"(pos 3)
    expect(view.state.selection.from).toBe(3)
    // 序列化后无 &#xA; 实体污染
    const md = toMarkdown(doc)
    expect(md).not.toContain('&#xA;')
    expect(md).toBe('##### 发展重点\n\n围绕啤酒饮品，重点引进麦芽、麦汁、啤酒花、制瓶、罐盖、外包装等项目\n')
    cleanup()
  })

  it('软换行段落次行按 setHeading(3) → 首行留 paragraph，次行转 h3 且光标对齐', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('发展重点'),
        schema.node('hardbreak'),
        schema.text('围绕啤酒饮品'),
      ]),
    ])
    // 光标在 "围绕|啤酒饮品"(pos 1 + 4 + 1 + 2 = 8)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8)))
    setHeading(schema, 3)(view.state, view.dispatch)

    const doc = view.state.doc
    expect(doc.childCount).toBe(2)
    expect(doc.child(0).type.name).toBe('paragraph')
    expect(doc.child(0).textContent).toBe('发展重点')
    expect(doc.child(1).type.name).toBe('heading')
    expect(doc.child(1).attrs.level).toBe(3)
    expect(doc.child(1).textContent).toBe('围绕啤酒饮品')
    // 新 pos: paragraph("发展重点") nodeSize=6, heading 起始 6, 内容起始 7, 偏移 2 → 9
    expect(view.state.selection.from).toBe(9)
    cleanup()
  })

  it('3 行软换行段落首行转标题 → 后两行保持在同一个 paragraph 内', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('第一行'),
        schema.node('hardbreak'),
        schema.text('第二行'),
        schema.node('hardbreak'),
        schema.text('第三行'),
      ]),
    ])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    setHeading(schema, 2)(view.state, view.dispatch)

    const doc = view.state.doc
    expect(doc.childCount).toBe(2)
    expect(doc.child(0).type.name).toBe('heading')
    expect(doc.child(0).textContent).toBe('第一行')
    expect(doc.child(1).type.name).toBe('paragraph')
    expect(doc.child(1).childCount).toBe(3)
    expect(doc.child(1).child(1).type.name).toBe('hardbreak')
    cleanup()
  })

  it('3 行软换行段落中间行转标题 → 前后行各留 paragraph，中间行转 heading', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('第一行'),
        schema.node('hardbreak'),
        schema.text('第二行'),
        schema.node('hardbreak'),
        schema.text('第三行'),
      ]),
    ])
    // 光标在 "第二行" 内(pos 1 + 3 + 1 + 1 = 6)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)))
    setHeading(schema, 4)(view.state, view.dispatch)

    const doc = view.state.doc
    expect(doc.childCount).toBe(3)
    expect(doc.child(0).type.name).toBe('paragraph')
    expect(doc.child(0).textContent).toBe('第一行')
    expect(doc.child(1).type.name).toBe('heading')
    expect(doc.child(1).attrs.level).toBe(4)
    expect(doc.child(1).textContent).toBe('第二行')
    expect(doc.child(2).type.name).toBe('paragraph')
    expect(doc.child(2).textContent).toBe('第三行')
    cleanup()
  })

  it('跨软换行拖选两行按 setHeading(5) → 各自成为独立 heading，不产生多行 heading', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('第一行'),
        schema.node('hardbreak'),
        schema.text('第二行'),
      ]),
    ])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2, 7)))
    setHeading(schema, 5)(view.state, view.dispatch)

    const doc = view.state.doc
    expect(doc.childCount).toBe(2)
    expect(doc.child(0).type.name).toBe('heading')
    expect(doc.child(0).textContent).toBe('第一行')
    expect(doc.child(1).type.name).toBe('heading')
    expect(doc.child(1).textContent).toBe('第二行')
    cleanup()
  })

  it('软换行段落首行按 promoteHeading(Ctrl+=) → 仅首行升为 h6', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [
        schema.text('发展重点'),
        schema.node('hardbreak'),
        schema.text('正文内容'),
      ]),
    ])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    promoteHeading(schema)(view.state, view.dispatch)

    const doc = view.state.doc
    expect(doc.childCount).toBe(2)
    expect(doc.child(0).type.name).toBe('heading')
    expect(doc.child(0).attrs.level).toBe(6)
    expect(doc.child(0).textContent).toBe('发展重点')
    expect(doc.child(1).type.name).toBe('paragraph')
    expect(doc.child(1).textContent).toBe('正文内容')
    cleanup()
  })
})

// ============================================================
//  listCommands
// ============================================================

describe('shortcuts: listCommands', () => {
  it('wrapInBulletList → bullet_list + list_item', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('item')]),
    ])
    const cmd = wrapInBulletList(schema)
    cmd(view.state, view.dispatch)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('bullet_list')
    expect(block.firstChild!.type.name).toBe('list_item')
    cleanup()
  })

  it('wrapInBlockquote → blockquote', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('quote')]),
    ])
    const cmd = wrapInBlockquote(schema)
    cmd(view.state, view.dispatch)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('blockquote')
    cleanup()
  })

  it('wrapInCodeBlock → code_block', () => {
    const { view, cleanup } = mountView([
      schema.node('paragraph', null, [schema.text('let x = 1')]),
    ])
    const cmd = wrapInCodeBlock(schema)
    cmd(view.state, view.dispatch)
    const block = view.state.doc.firstChild!
    expect(block.type.name).toBe('code_block')
    cleanup()
  })
})

// ============================================================
//  tableCommands
// ============================================================

describe('shortcuts: insertTable2x2', () => {
  it('空 paragraph → 插入 2x2 表格', () => {
    const { view, cleanup } = mountView()
    const cmd = insertTable2x2(schema)
    cmd(view.state, view.dispatch)
    let tableCount = 0
    view.state.doc.descendants((n) => {
      if (n.type.name === 'table') tableCount++
    })
    expect(tableCount).toBe(1)
    cleanup()
  })

  it('插入后光标进第一个 cell 的 paragraph 内', () => {
    const { view, cleanup } = mountView()
    const cmd = insertTable2x2(schema)
    cmd(view.state, view.dispatch)
    const $head = view.state.selection.$head
    // 光标应在某个 cell 的 paragraph 内
    let inCell = false
    for (let d = $head.depth; d > 0; d--) {
      const name = $head.node(d).type.name
      if (name === 'table_header' || name === 'table_cell') {
        inCell = true
        break
      }
    }
    expect(inCell).toBe(true)
    cleanup()
  })

  it('在已有 table 内 → noop', () => {
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
    ])
    const { view, cleanup } = mountView([table])
    const cmd = insertTable2x2(schema)
    const before = view.state.doc.toString()
    const result = cmd(view.state, view.dispatch)
    expect(result).toBe(false)
    expect(view.state.doc.toString()).toBe(before)
    cleanup()
  })
})

describe('shortcuts: insertTable(M, N)', () => {
  it('按指定行数 × 列数插入表格（首行表头 + M-1 数据行）并补尾随空段', () => {
    const { view, cleanup } = mountView()
    const ok = insertTable(schema, 3, 4)(view.state, view.dispatch)
    expect(ok).toBe(true)

    const table = view.state.doc.child(0)
    expect(table.type.name).toBe('table')
    expect(table.childCount).toBe(3)
    expect(table.child(0).type.name).toBe('table_header_row')
    expect(table.child(0).childCount).toBe(4)
    expect(table.child(1).type.name).toBe('table_row')
    expect(table.child(1).childCount).toBe(4)
    expect(table.child(2).type.name).toBe('table_row')
    expect(table.child(2).childCount).toBe(4)

    // 文末插表自动补尾随空段落
    expect(view.state.doc.childCount).toBe(2)
    expect(view.state.doc.child(1).type.name).toBe('paragraph')

    // 光标落在首行首列 cell 的 paragraph 内
    const $head = view.state.selection.$head
    expect($head.parent.type.name).toBe('paragraph')
    expect($head.node(-1).type.name).toBe('table_header')
    cleanup()
  })

  it('支持 1 × N 纯表头表格', () => {
    const { view, cleanup } = mountView()
    expect(insertTable(schema, 1, 3)(view.state, view.dispatch)).toBe(true)
    const table = view.state.doc.child(0)
    expect(table.childCount).toBe(1)
    expect(table.child(0).type.name).toBe('table_header_row')
    expect(table.child(0).childCount).toBe(3)
    cleanup()
  })

  it('文档上方已有表格时，光标落到新表首 cell 而非第一张表', () => {
    const firstTable = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create(null, schema.text('T1'))),
      ]),
    ])
    const { view, cleanup } = mountView([firstTable, schema.nodes.paragraph.create()])
    // 把光标放到第二段(空段落)内
    const secondParaInner = firstTable.nodeSize + 1
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, secondParaInner)))

    expect(insertTable(schema, 2, 3)(view.state, view.dispatch)).toBe(true)

    // 应有 2 张表，光标落在第二张表首 cell（内容为空，而不是第一张表的 'T1'）
    let tableCount = 0
    const tablePositions: number[] = []
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === 'table') {
        tableCount++
        tablePositions.push(pos)
      }
    })
    expect(tableCount).toBe(2)
    expect(view.state.selection.$head.pos).toBe(tablePositions[1] + 4)
    expect(view.state.selection.$head.parent.textContent).toBe('')
    cleanup()
  })

  it('代码块内禁止插入表格', () => {
    const codeBlock = schema.nodes.code_block.create(null, schema.text('const x = 1'))
    const { view, cleanup } = mountView([codeBlock])
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    expect(canInsertTable(view.state)).toBe(false)
    expect(insertTable(schema, 2, 2)(view.state, view.dispatch)).toBe(false)
    cleanup()
  })

  it('buildMarkdownTable 生成标准 GFM 表格与首 cell 光标偏移', () => {
    const { markdown, firstCellOffset } = buildMarkdownTable(3, 2)
    expect(markdown).toBe(
      '|  |  |\n'
      + '| --- | --- |\n'
      + '|  |  |\n'
      + '|  |  |',
    )
    expect(firstCellOffset).toBe(2)
    expect(markdown.slice(0, firstCellOffset)).toBe('| ')
    expect(markdown.slice(firstCellOffset, firstCellOffset + 2)).toBe(' |')

    const headerOnly = buildMarkdownTable(1, 3)
    expect(headerOnly.markdown).toBe(
      '|  |  |  |\n'
      + '| --- | --- | --- |',
    )
  })
})

// —— 辅助:创建 2x2 表格(1 header + 1 body,各 2 cells) 并挂载 ——
// 表后补一个空 paragraph:一方面反映「编辑器里表后总有段落」的真实场景,
//另一方面让 replaceWith(tablePos, tablePos + table.nodeSize, newTable) 在 splice
//后新表增大时,不会因 range end 超出 doc.content.size 而越界报错。
function mountTable() {
  const headerCells = [
    schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
    schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
  ]
  const bodyCells = [
    schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
  ]
  const table = schema.nodes.table.create(null, [
    schema.nodes.table_header_row.create(null, headerCells),
    schema.nodes.table_row.create(null, bodyCells),
  ])
  const result = mountView([table, schema.nodes.paragraph.create()])
  return { view: result.view, cleanup: result.cleanup }
}

// —— 辅助:找第一个 table_cell (非 header) 的 doc pos ——
function firstBodyCellPos(view: EditorView): number {
  let result = -1
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === "table_cell" && result === -1) {
      result = pos
      return false
    }
    return true
  })
  return result
}



describe("shortcuts: table row/column operations", () => {
  it("cmd* 不在表格内 → noop(false)", () => {
    const { view, cleanup } = mountView() // paragraph only
    expect(cmdAddRowAfter(schema)(view.state, view.dispatch)).toBe(false)
    expect(cmdDeleteRow(schema)(view.state, view.dispatch)).toBe(false)
    cleanup()
  })

  it("cmdAddRowAfter 后光标落到新增行第一格 paragraph content start", () => {
    const { view, cleanup } = mountTable()
    const cellPos = firstBodyCellPos(view)
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cellPos + 1)
      )
    )
    // 修改前计数
    let headerRowCountBefore = 0
    let bodyRowCountBefore = 0
    view.state.doc.descendants((n) => {
      if (n.type.name === "table_header_row") headerRowCountBefore++
      if (n.type.name === "table_row") bodyRowCountBefore++
    })
    expect(headerRowCountBefore).toBe(1)
    expect(bodyRowCountBefore).toBe(1)
    const cmd = cmdAddRowAfter(schema)
    cmd(view.state, view.dispatch)
    // 光标深度里应经过 table_row 与 table_cell
    const $head = view.state.selection.$head
    const names: string[] = []
    for (let d = $head.depth; d > 0; d--) names.push($head.node(d).type.name)
    expect(names).toContain("table_row")
    expect(names).toContain("table_cell")
    // 表格应从 1 header + 1 body → 1 header + 2 body
    let headerRowCount = 0
    let bodyRowCount = 0
    view.state.doc.descendants((n) => {
      if (n.type.name === "table_header_row") headerRowCount++
      if (n.type.name === "table_row") bodyRowCount++
    })
    expect(headerRowCount).toBe(1)
    expect(bodyRowCount).toBe(2)
    cleanup()
  })

  it("cmdAddRowBefore 后光标落到新增行第一格 paragraph content start", () => {
    const { view, cleanup } = mountTable()
    const cellPos = firstBodyCellPos(view)
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cellPos + 1)
      )
    )
    const cmd = cmdAddRowBefore(schema)
    cmd(view.state, view.dispatch)
    const $head = view.state.selection.$head
    const names: string[] = []
    for (let d = $head.depth; d > 0; d--) names.push($head.node(d).type.name)
    expect(names).toContain("table_row")
    expect(names).toContain("table_cell")
    cleanup()
  })

  it("cmdDeleteColumn 后光标落在同行相邻 cell 内(不漂离表格)", () => {
    // 构造 1 header + 1 body,各 3 cell,cell 内 paragraph 含一个文字(TextSelection 要求 inline)
    const headerCells = Array.from({ length: 3 },
      () => schema.nodes.table_header.create(null, schema.nodes.paragraph.create(null, [schema.text("h")])))
    const bodyCells = Array.from({ length: 3 },
      (_, i) => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create(null, [schema.text(String(i + 1))])))
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, headerCells),
      schema.nodes.table_row.create(null, bodyCells),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标放最后一个 cell 的 paragraph 内
    let lastCellPos = -1
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "table_cell") lastCellPos = pos
    })
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, lastCellPos + 2)
    ))
    const cmd = cmdDeleteColumn(schema)
    const ok = cmd(view.state, view.dispatch)
    expect(ok).toBe(true)
    // 删后表格仍存在,且 body row 剩 2 个 cell
    let tableChildCells = 0
    view.state.doc.descendants((n) => {
      if (n.type.name === "table") {
        const row = n.child(1)
        row.forEach(() => tableChildCells++)
      }
    })
    expect(tableChildCells).toBe(2)
    // 光标应仍在 table 内的某个 cell 里(不漂到表外)
    const $head = view.state.selection.$head
    const names: string[] = []
    for (let d = $head.depth; d > 0; d--) names.push($head.node(d).type.name)
    expect(names).toContain("table")
    expect(names).toContain("table_row")
    expect(names).toContain("table_cell")
    cleanup()
  })

  // 辅助:计算 header/body 每行的列数
  function rowCellCounts(view: EditorView): { header: number; bodies: number[] } {
    let header = 0
    const bodies: number[] = []
    view.state.doc.descendants((n) => {
      if (n.type.name === "table_header_row") { let c = 0; n.forEach(() => c++); header = c }
      if (n.type.name === "table_row") { let c = 0; n.forEach(() => c++); bodies.push(c) }
    })
    return { header, bodies }
  }

  it("cmdDeleteColumn 后 header 与 body 列数对齐(用户 bug 场景)", () => {
    // 用户原始场景:3 列表格,删中间列 / 最后列
    const headerCells = Array.from({ length: 3 },
      () => schema.nodes.table_header.create(null, schema.nodes.paragraph.create()))
    const bodyCellsArr = Array.from({ length: 3 }, () => [
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    ])
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, headerCells),
      ...bodyCellsArr.map((cs) => schema.nodes.table_row.create(null, cs)),
    ])
    // 场景 A:删中间列(col1)
    {
      const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
      let targetCellPos = -1, cnt = 0
      view.state.doc.descendants((n, pos) => {
        if (n.type.name === "table_cell" && cnt === 0) { targetCellPos = pos; cnt++ }
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, targetCellPos + 2)))
      expect(cmdDeleteColumn(schema)(view.state, view.dispatch)).toBe(true)
      const counts = rowCellCounts(view)
      expect(counts.header).toBe(2)
      expect(counts.bodies).toEqual([2, 2, 2])
      cleanup()
    }
    // 场景 B:删最后列(col2)
    {
      const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
      let lastCellPos = -1
      view.state.doc.descendants((n, pos) => {
        if (n.type.name === "table_cell") lastCellPos = pos
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, lastCellPos + 2)))
      expect(cmdDeleteColumn(schema)(view.state, view.dispatch)).toBe(true)
      const counts = rowCellCounts(view)
      expect(counts.header).toBe(2)
      expect(counts.bodies).toEqual([2, 2, 2])
      cleanup()
    }
  })

  it("cmdDeleteRow 删最后一行 → 光标回落到末行 cell 内", () => {
    // 构造 1 header + 3 body
    const headerCells = Array.from({ length: 2 },
      () => schema.nodes.table_header.create(null, schema.nodes.paragraph.create()))
    const bodyCellsArr = Array.from({ length: 3 }, () => [
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    ])
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, headerCells),
      ...bodyCellsArr.map((cs) => schema.nodes.table_row.create(null, cs)),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标放最后一行的 cell 内
    let lastCellPos = -1
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "table_cell") lastCellPos = pos
    })
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, lastCellPos + 1)
    ))
    const cmd = cmdDeleteRow(schema)
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 删后剩 2 个 body row
    let bodyRowCount = 0
    view.state.doc.descendants((n) => { if (n.type.name === "table_row") bodyRowCount++ })
    expect(bodyRowCount).toBe(2)
    // 光标应在某个 table_cell 内(不漂到表外)
    const $head = view.state.selection.$head
    const names: string[] = []
    for (let d = $head.depth; d > 0; d--) names.push($head.node(d).type.name)
    expect(names).toContain("table_cell")
    expect(names).toContain("table_row")
    expect(names).toContain("table")
    cleanup()
  })

  it("cmdDeleteRow 删第一行 → 光标落到上移的那行 cell 内", () => {
    const headerCells = Array.from({ length: 2 },
      () => schema.nodes.table_header.create(null, schema.nodes.paragraph.create()))
    const bodyCellsArr = Array.from({ length: 3 }, () => [
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    ])
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, headerCells),
      ...bodyCellsArr.map((cs) => schema.nodes.table_row.create(null, cs)),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    let firstCellPos = -1
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "table_cell" && firstCellPos === -1) firstCellPos = pos
    })
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, firstCellPos + 1)
    ))
    const cmd = cmdDeleteRow(schema)
    expect(cmd(view.state, view.dispatch)).toBe(true)
    let bodyRowCount = 0
    view.state.doc.descendants((n) => { if (n.type.name === "table_row") bodyRowCount++ })
    expect(bodyRowCount).toBe(2)
    const $head = view.state.selection.$head
    const names: string[] = []
    for (let d = $head.depth; d > 0; d--) names.push($head.node(d).type.name)
    expect(names).toContain("table_cell")
    expect(names).toContain("table_row")
    cleanup()
  })
})

// ============================================================
//  表格内 Enter / Shift+Enter
// ============================================================

describe("shortcuts: cmdTableCellEnter", () => {
  // 辅助:收集 table 内所有 cell 的 descendants pos(row-major,含 header)。
  function collectAllCellPos(view: EditorView): number[] {
    const cells: number[] = []
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "table_cell" || n.type.name === "table_header") {
        cells.push(pos)
        return false
      }
      return true
    })
    return cells
  }

  // 把光标放到第 index 个 cell 的 paragraph 内容位置(cellPos+2)。
  function setCursorInCellByIndex(view: EditorView, index: number): void {
    const cells = collectAllCellPos(view)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, cells[index] + 2))
    )
  }

  it("Enter 在 body cell 内 → 光标跳到下一行同列 cell", () => {
    // 1 header + 2 body,各 2 cell。body cell 文档顺序: index 2=b00, 3=b01, 4=b10, 5=b11
    const headerCells = [
      schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
    ]
    const bodyRow0 = [
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    ]
    const bodyRow1 = [
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    ]
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, headerCells),
      schema.nodes.table_row.create(null, bodyRow0),
      schema.nodes.table_row.create(null, bodyRow1),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row0 col0(index 2)
    setCursorInCellByIndex(view, 2)
    const cmd = cmdTableCellEnter()
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 光标应跳到 body row1 col0(index 4)
    const cellsAfter = collectAllCellPos(view)
    const expectedPos = cellsAfter[4] + 2
    expect(view.state.selection.from).toBe(expectedPos)
    cleanup()
  })

  it("Enter 在最后一行 → 追加空 body 行并跳到新行同列", () => {
    // 1 header + 1 body,各 2 cell
    const { view, cleanup } = mountTable()
    // 光标在 body row0 col1(index 3)
    setCursorInCellByIndex(view, 3)
    const cmd = cmdTableCellEnter()
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 表格应从 1 header + 1 body → 1 header + 2 body
    let bodyRowCount = 0
    view.state.doc.descendants((n) => { if (n.type.name === "table_row") bodyRowCount++ })
    expect(bodyRowCount).toBe(2)
    // 光标应在新行(原最后行 + 1)的 col1 内
    const $head = view.state.selection.$head
    const names: string[] = []
    for (let d = $head.depth; d > 0; d--) names.push($head.node(d).type.name)
    expect(names).toContain("table_cell")
    expect(names).toContain("table_row")
    cleanup()
  })

  it("Enter 在 header cell 内 → 跳到第一个 body row 同列", () => {
    // 1 header + 1 body,各 2 cell
    const { view, cleanup } = mountTable()
    // 光标在 header col0(index 0)
    setCursorInCellByIndex(view, 0)
    const cmd = cmdTableCellEnter()
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 光标应在 body row0 col0(index 2)
    const cellsAfter = collectAllCellPos(view)
    const expectedPos = cellsAfter[2] + 2
    expect(view.state.selection.from).toBe(expectedPos)
    cleanup()
  })

  it("Enter 不在表格内 → noop(false)", () => {
    const { view, cleanup } = mountView()
    const cmd = cmdTableCellEnter()
    expect(cmd(view.state, view.dispatch)).toBe(false)
    cleanup()
  })

  it("Enter 在 CellSelection 中 → noop(false)", () => {
    const { view, cleanup } = mountTable()
    const cellPos = firstBodyCellPos(view)
    const anchor = view.state.doc.resolve(cellPos)
    const head = view.state.doc.resolve(cellPos)
    view.dispatch(view.state.tr.setSelection(new CellSelection(anchor, head)))
    const cmd = cmdTableCellEnter()
    expect(cmd(view.state, undefined)).toBe(false)
    cleanup()
  })
})

describe("shortcuts: cmdTableCellHardBreak", () => {
  it("Shift+Enter 在 table cell 内 → 插入 hardbreak 节点", () => {
    const { view, cleanup } = mountTable()
    const cellPos = firstBodyCellPos(view)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, cellPos + 2))
    )
    const cmd = cmdTableCellHardBreak()
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // cell 内应出现 hardbreak 节点
    let foundHardBreak = false
    view.state.doc.descendants((n) => {
      if (n.type.name === "hardbreak") foundHardBreak = true
    })
    expect(foundHardBreak).toBe(true)
    cleanup()
  })

  it("Shift+Enter 不在表格内 → noop(false)", () => {
    const { view, cleanup } = mountView()
    const cmd = cmdTableCellHardBreak()
    expect(cmd(view.state, view.dispatch)).toBe(false)
    cleanup()
  })
})

describe("shortcuts: tableResizeCursor plugin", () => {
  it("鼠标在 cell 右侧 8px 内 → table 加 class;离开 → 移除", () => {
    const plugin = createTableResizeCursorPlugin()
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
    ])
    const { view, cleanup } = mountView([table], [plugin])
    const tblDom = view.dom.querySelector("table") as HTMLTableElement
    expect(tblDom).toBeTruthy()

    // mock cell rect 右侧 5px → 命中 resize zone
    const cell = tblDom.querySelector("th")!
    cell.getBoundingClientRect = () => ({
      right: 100, left: 0, top: 0, bottom: 20, width: 100, height: 20,
      x: 0, y: 0, toJSON: () => "",
    })
    const moveEvt = new MouseEvent("mousemove", {
      clientX: 95,
      clientY: 10,
      bubbles: true,
    })
    // dispatch 前,事件 handler 通过 plugin.props.handleDOMEvents.mousemove 捕获
    // prosemirror-view 会自动转发 view.dom 上的事件到 handler
    Object.defineProperty(moveEvt, "target", { value: cell })
    // 通过 props.handleDOMEvents 直接调用 handler,绕过 view 的事件路由,
    // 因此需要对 this 上下文做一次 as any 适配
    const domHandlers: any = plugin.props.handleDOMEvents
    const r1 = domHandlers.mousemove(view, moveEvt)
    expect(r1).toBe(false)
    expect(tblDom.classList.contains("velo-table-resize-active")).toBe(true)

    // mouseleave 时移除
    const leaveEvt = new MouseEvent("mouseleave", { bubbles: true })
    domHandlers.mouseleave(view, leaveEvt)
    expect(tblDom.classList.contains("velo-table-resize-active")).toBe(false)

    cleanup()
  })
})

describe("shortcuts: setCellAlignment", () => {
  // 收集整表每列的 alignment,按列优先(外层=列、内层=行,含 header)。
  // 返回 align[colIdx][rowIdx],方便断言"整列生效、其他列不变"。
  function collectAlignByColumn(view: EditorView): string[][] {
    const cols: string[][] = []
    view.state.doc.descendants((n) => {
      if (n.type.name === "table") {
        n.forEach((row) => {
          row.forEach((_cell, _off, colIdx) => {
            if (!cols[colIdx]) cols[colIdx] = []
            cols[colIdx].push((row.child(colIdx).attrs.alignment as string) || "left")
          })
        })
        return false
      }
      return true
    })
    return cols
  }

  // 找第 rowIdx 行(0-based,含 header)第 colIdx 列 cell 的"paragraph content start"位置,
  // 作为 TextSelection 光标落点。沿 table → rowOffset / cellOffset 算绝对位置:
  //   row descendantsPos = tablePos + 1(open token) + rowOffset
  //   cell paragraph content start = row descendantsPos + 1(row open) + cellOffset + 1(cell open)
  // 收集首个 table 的所有 cell 位置,按文档顺序(row-major)。
  // 返回第 index 个 cell 的 descendants pos(open token 前的 gap position)。
  // 注:descendants 回调返回 false 会停止下钻;只在 cell 叶子返回 false 跳过其 paragraph 子树。
  // 收集首个 table 所有 cell 的 descendants pos(open token 前 gap position),按文档顺序(row-major)。
  function collectCellDescendantsPos(view: EditorView): number[] {
    const cells: number[] = []
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "table_cell" || n.type.name === "table_header") {
        cells.push(pos)
        return false // cell 无需下钻到 paragraph
      }
      return true // doc / table / row 继续下钻
    })
    return cells
  }

  // 把光标放到第 index 个 cell 的 paragraph 内容位置(cellPos+2)。
  function setCursorInCell(view: EditorView, index: number): void {
    const cells = collectCellDescendantsPos(view)
    const cellPos = cells[index]
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, cellPos + 2))
    )
  }
  it("列级对齐 → 光标所在列(header + body)一起变,其他列不变", () => {
    const { view, cleanup } = mountTable() // 1 header + 1 body,各 2 cell
    // cell 文档顺序:h0,h1,b0,b1 → index 2 = body row0 col0
    setCursorInCell(view, 2)

    const result = setCellAlignment("center")(view.state, view.dispatch)
    expect(result).toBe(true)

    const cols = collectAlignByColumn(view)
    // 第 1 列整列(1 header + 1 body)= center;第 2 列不变(默认 left)
    expect(cols[0]).toEqual(["center", "center"])
    expect(cols[1]).toEqual(["left", "left"])
    cleanup()
  })

  it("对齐多行多列的末列 → 仅该列全部行变,两侧列不动", () => {
    // 1 header + 2 body,各 3 cell,各列预设不同 alignment。
    const makeCell = (a: string) =>
      schema.nodes.table_cell.create({ alignment: a }, schema.nodes.paragraph.create())
    const makeHeader = (a: string) =>
      schema.nodes.table_header.create({ alignment: a }, schema.nodes.paragraph.create())
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [makeHeader("left"), makeHeader("center"), makeHeader("right")]),
      schema.nodes.table_row.create(null, [makeCell("left"), makeCell("center"), makeCell("right")]),
      schema.nodes.table_row.create(null, [makeCell("left"), makeCell("center"), makeCell("right")]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // cell 文档顺序:h0,h1,h2,b00,b01,b02,b10,b11,b12 → index 8 = body row1 col2(当前 right)
    setCursorInCell(view, 8)

    setCellAlignment("center")(view.state, view.dispatch)

    const cols = collectAlignByColumn(view)
    expect(cols[0]).toEqual(["left", "left", "left"])      // 第 1 列不动
    expect(cols[1]).toEqual(["center", "center", "center"]) // 第 2 列不动(本来就是 center)
    expect(cols[2]).toEqual(["center", "center", "center"]) // 第 3 列整列翻成 center
    cleanup()
  })

  it("不在表格内 → noop(false)", () => {
    const { view, cleanup } = mountView()
    const result = setCellAlignment("center")(view.state, view.dispatch)
    expect(result).toBe(false)
    cleanup()
  })

  // CellSelection 矩形内右键对齐:以右键点中格的 descendants pos 为 anchorPos 传入,
  // 矩形覆盖的所有列一起对齐(选项 A),非覆盖列不动。
  it("CellSelection 矩形内右键对齐 → 覆盖的所有列一起变,非覆盖列不动", () => {
    const makeCell = () => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create())
    const makeHeader = () => schema.nodes.table_header.create(null, schema.nodes.paragraph.create())
    // 1 header + 3 body,各 4 cell。
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [makeHeader(), makeHeader(), makeHeader(), makeHeader()]),
      schema.nodes.table_row.create(null, [makeCell(), makeCell(), makeCell(), makeCell()]),
      schema.nodes.table_row.create(null, [makeCell(), makeCell(), makeCell(), makeCell()]),
      schema.nodes.table_row.create(null, [makeCell(), makeCell(), makeCell(), makeCell()]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    const cells = collectCellDescendantsPos(view) // h0..h3,b00..b33,共 16

    // 构造 CellSelection:anchor = b00 (index 4),head = b21 (index 13) → 覆盖 col0, col1 的 3 行。
    const anchorCellPos = cells[4]
    const headCellPos = cells[13]
    const anchor = view.state.doc.resolve(anchorCellPos)
    const head = view.state.doc.resolve(headCellPos)
    view.dispatch(view.state.tr.setSelection(new CellSelection(anchor, head)))

    // 右键点中矩形内 b10 (index 8) → anchorPos = 它的 descendants pos。
    const clickCellPos = cells[8]
    const ok = setCellAlignment("center", clickCellPos)(view.state, view.dispatch)
    expect(ok).toBe(true)

    const cols = collectAlignByColumn(view)
    // col0 / col1 = center(被矩形覆盖); col2 / col3 = left(未覆盖,默认)。
    expect(cols[0]).toEqual(["center", "center", "center", "center"])
    expect(cols[1]).toEqual(["center", "center", "center", "center"])
    expect(cols[2]).toEqual(["left", "left", "left", "left"])
    expect(cols[3]).toEqual(["left", "left", "left", "left"])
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

// ============================================================
//  表格内 Tab / Shift+Tab(cell 导航)
// ============================================================

describe("shortcuts: cmdTableTab", () => {
  // 辅助:收集 table 内所有 cell 的 descendants pos(row-major,含 header)。
  function collectAllCellPos(view: EditorView): number[] {
    const cells: number[] = []
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "table_cell" || n.type.name === "table_header") {
        cells.push(pos)
        return false
      }
      return true
    })
    return cells
  }

  // 把光标放到第 index 个 cell 的 paragraph 内容位置(cellPos+2)。
  function setCursorInCellByIndex(view: EditorView, index: number): void {
    const cells = collectAllCellPos(view)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, cells[index] + 2))
    )
  }

  it("Tab 在表格内 → 跳到下一个 cell", () => {
    // 1 header + 1 body,各 2 cell。文档顺序: index 0=h0, 1=h1, 2=b0, 3=b1
    const { view, cleanup } = mountTable()
    // 光标在 header col0(index 0)
    setCursorInCellByIndex(view, 0)
    const cmd = cmdTableTab(1)
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 应跳到 header col1(index 1)
    const cellsAfter = collectAllCellPos(view)
    expect(view.state.selection.from).toBe(cellsAfter[1] + 2)
    cleanup()
  })

  it("Tab 在表格内 → 跳到下一个 cell(阅读顺序)", () => {
    // 1 header + 2 body,各 2 cell。index: 0=h0,1=h1,2=b00,3=b01,4=b10,5=b11
    const headerCells = [
      schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
    ]
    const bodyRow0 = [
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    ]
    const bodyRow1 = [
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
      schema.nodes.table_cell.create(null, schema.nodes.paragraph.create()),
    ]
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, headerCells),
      schema.nodes.table_row.create(null, bodyRow0),
      schema.nodes.table_row.create(null, bodyRow1),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row0 col0(index 2)
    setCursorInCellByIndex(view, 2)
    const cmd = cmdTableTab(1)
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // goToNextCell 按阅读顺序:下一个 = body row0 col1(index 3)
    const cellsAfter = collectAllCellPos(view)
    expect(view.state.selection.from).toBe(cellsAfter[3] + 2)
    cleanup()
  })

  it("Tab 在最后一个 cell → 追加空 body 行并跳到新行同列", () => {
    // 1 header + 1 body,各 2 cell
    const { view, cleanup } = mountTable()
    // 光标在 body col1(最后一个 cell,index 3)
    setCursorInCellByIndex(view, 3)
    const cmd = cmdTableTab(1)
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 表格应从 1 header + 1 body → 1 header + 2 body
    let bodyRowCount = 0
    view.state.doc.descendants((n) => { if (n.type.name === "table_row") bodyRowCount++ })
    expect(bodyRowCount).toBe(2)
    // 光标应在新行(原末行 + 1)的 col1 内
    const $head = view.state.selection.$head
    const names: string[] = []
    for (let d = $head.depth; d > 0; d--) names.push($head.node(d).type.name)
    expect(names).toContain("table_cell")
    expect(names).toContain("table_row")
    cleanup()
  })

  it("Shift+Tab 在表格内 → 跳到前一个 cell", () => {
    // 1 header + 1 body,各 2 cell
    const { view, cleanup } = mountTable()
    // 光标在 body col1(index 3)
    setCursorInCellByIndex(view, 3)
    const cmd = cmdTableTab(-1)
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 应跳到 body col0(index 2)
    const cellsAfter = collectAllCellPos(view)
    expect(view.state.selection.from).toBe(cellsAfter[2] + 2)
    cleanup()
  })

  it("Shift+Tab 在第一个 cell → 消费但不做事", () => {
    // 1 header + 1 body,各 2 cell
    const { view, cleanup } = mountTable()
    // 光标在 header col0(index 0,第一个 cell)
    setCursorInCellByIndex(view, 0)
    const beforeDoc = view.state.doc.toString()
    const beforeSel = view.state.selection.from
    const cmd = cmdTableTab(-1)
    expect(cmd(view.state, view.dispatch)).toBe(true)
    // 文档和光标不变
    expect(view.state.doc.toString()).toBe(beforeDoc)
    expect(view.state.selection.from).toBe(beforeSel)
    cleanup()
  })

  it("Tab 不在表格内 → noop(false)", () => {
    const { view, cleanup } = mountView()
    const cmd = cmdTableTab(1)
    expect(cmd(view.state, view.dispatch)).toBe(false)
    cleanup()
  })
})

// ============================================================
//  Alt+方向键:移动当前行/列(TextSelection-in-cell)
// ============================================================

describe("shortcuts: cmdMoveRow/cmdMoveColumn (TextSelection-in-cell)", () => {
  // 辅助:收集 table 内所有 cell 的 descendants pos(row-major,含 header)。
  function collectAllCellPos(view: EditorView): number[] {
    const cells: number[] = []
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "table_cell" || n.type.name === "table_header") {
        cells.push(pos)
        return false
      }
      return true
    })
    return cells
  }

  // 把光标放到第 index 个 cell 的 paragraph 内容位置(cellPos+2)。
  function setCursorInCellByIndex(view: EditorView, index: number): void {
    const cells = collectAllCellPos(view)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, cells[index] + 2))
    )
  }

  // 收集 body 行每行的 cell 文本(用 cell 内 paragraph 的 textContent)。
  function bodyRowTexts(view: EditorView): string[] {
    const rows: string[] = []
    view.state.doc.descendants((n) => {
      if (n.type.name === "table_row") {
        const texts: string[] = []
        n.forEach((cell) => { texts.push(cell.textContent) })
        rows.push(texts.join("|"))
      }
    })
    return rows
  }

  it("cmdMoveRow(1) 光标在 body cell 内 → 下移当前行", () => {
    // 1 header + 3 body,各 2 cell。body cell 文本: row0=a|b, row1=c|d, row2=e|f
    const mk = (t: string) => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create(null, [schema.text(t)]))
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
      schema.nodes.table_row.create(null, [mk("a"), mk("b")]),
      schema.nodes.table_row.create(null, [mk("c"), mk("d")]),
      schema.nodes.table_row.create(null, [mk("e"), mk("f")]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row0 col0(index 2)
    setCursorInCellByIndex(view, 2)
    expect(cmdMoveRow(1)(view.state, view.dispatch)).toBe(true)
    // 移动后:row0=c|d, row1=a|b, row2=e|f
    expect(bodyRowTexts(view)).toEqual(["c|d", "a|b", "e|f"])
    cleanup()
  })

  it("cmdMoveRow(-1) 光标在 body cell 内 → 上移当前行", () => {
    const mk = (t: string) => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create(null, [schema.text(t)]))
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
      schema.nodes.table_row.create(null, [mk("a"), mk("b")]),
      schema.nodes.table_row.create(null, [mk("c"), mk("d")]),
      schema.nodes.table_row.create(null, [mk("e"), mk("f")]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row1 col0(index 4: h0,h1,b00,b01,b10,b11 → index 4)
    setCursorInCellByIndex(view, 4)
    expect(cmdMoveRow(-1)(view.state, view.dispatch)).toBe(true)
    // 移动后:row0=c|d, row1=a|b, row2=e|f
    expect(bodyRowTexts(view)).toEqual(["c|d", "a|b", "e|f"])
    cleanup()
  })

  it("cmdMoveRow(-1) 光标在第一行 body → noop(header 不可越过)", () => {
    const mk = (t: string) => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create(null, [schema.text(t)]))
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
      schema.nodes.table_row.create(null, [mk("a"), mk("b")]),
      schema.nodes.table_row.create(null, [mk("c"), mk("d")]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row0 col0(index 2)
    setCursorInCellByIndex(view, 2)
    expect(cmdMoveRow(-1)(view.state, view.dispatch)).toBe(false)
    cleanup()
  })

  it("cmdMoveColumn(1) 光标在 body cell 内 → 右移当前列", () => {
    // 1 header + 2 body,各 3 cell。body row0=a|b|c, row1=d|e|f
    const mk = (t: string) => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create(null, [schema.text(t)]))
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
      schema.nodes.table_row.create(null, [mk("a"), mk("b"), mk("c")]),
      schema.nodes.table_row.create(null, [mk("d"), mk("e"), mk("f")]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row0 col0(index 3: h0,h1,h2,b00,b01,b02,b10,b11,b12 → index 3)
    setCursorInCellByIndex(view, 3)
    expect(cmdMoveColumn(1)(view.state, view.dispatch)).toBe(true)
    // 移动后:row0=b|a|c, row1=e|d|f
    expect(bodyRowTexts(view)).toEqual(["b|a|c", "e|d|f"])
    cleanup()
  })

  it("cmdMoveColumn(-1) 光标在 body cell 内 → 左移当前列", () => {
    const mk = (t: string) => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create(null, [schema.text(t)]))
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
      schema.nodes.table_row.create(null, [mk("a"), mk("b"), mk("c")]),
      schema.nodes.table_row.create(null, [mk("d"), mk("e"), mk("f")]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row0 col1(index 4)
    setCursorInCellByIndex(view, 4)
    expect(cmdMoveColumn(-1)(view.state, view.dispatch)).toBe(true)
    // 移动后:row0=b|a|c, row1=e|d|f
    expect(bodyRowTexts(view)).toEqual(["b|a|c", "e|d|f"])
    cleanup()
  })

  it("cmdMoveColumn(-1) 光标在首列 → noop(false)", () => {
    const mk = (t: string) => schema.nodes.table_cell.create(null, schema.nodes.paragraph.create(null, [schema.text(t)]))
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
        schema.nodes.table_header.create(null, schema.nodes.paragraph.create()),
      ]),
      schema.nodes.table_row.create(null, [mk("a"), mk("b")]),
    ])
    const { view, cleanup } = mountView([table, schema.nodes.paragraph.create()])
    // 光标在 body row0 col0(index 2)
    setCursorInCellByIndex(view, 2)
    expect(cmdMoveColumn(-1)(view.state, view.dispatch)).toBe(false)
    cleanup()
  })

  it("cmdMoveRow 不在表格内 → noop(false)", () => {
    const { view, cleanup } = mountView()
    expect(cmdMoveRow(1)(view.state, view.dispatch)).toBe(false)
    expect(cmdMoveColumn(1)(view.state, view.dispatch)).toBe(false)
    cleanup()
  })
})