import { describe, expect, it } from 'vitest'

import { EditorState, TextSelection, Plugin } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { linkClickPlugin } from '../plugins/linkClick'

import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'

import { setHeading, setParagraph, insertHr, promoteHeading } from '../editor/shortcuts/commands/blockCommands'

import { fromMarkdown, toMarkdown } from '../editor/markdownIO'

import { wrapInBulletList, wrapInBlockquote, wrapInCodeBlock } from '../editor/shortcuts/commands/listCommands'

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
