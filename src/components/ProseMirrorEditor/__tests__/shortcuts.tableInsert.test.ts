import { describe, expect, it } from 'vitest'

import { EditorState, TextSelection, Plugin } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { linkClickPlugin } from '../plugins/linkClick'

import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'

import { insertTable, insertTable2x2, canInsertTable } from '../editor/shortcuts/commands/tableCommands'

import { buildMarkdownTable } from '@/components/editor/tableInsert'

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
