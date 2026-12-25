import { describe, expect, it } from 'vitest'

import { EditorState, TextSelection } from 'prosemirror-state'

import { Slice, Fragment } from 'prosemirror-model'

import { EditorView } from 'prosemirror-view'

import { CellSelection, tableEditing, handlePaste } from 'prosemirror-tables'

import { schema } from '../editor/schema'

import { createTableCellInputGuardPlugin } from '../plugins/tableCellInputGuard'

// ============================================================
//  辅助
// ============================================================

function mkText(t: string) {
  return schema.nodes.paragraph.create(null, t ? schema.text(t) : undefined)
}

// 构造 header + body 表格,每个 cell 含可辨识文本。
function buildTable(headerCols: number, bodyRows: number, prefix = 'R') {
  const h = Array.from({ length: headerCols }, (_, c) =>
    schema.nodes.table_header.create(null, mkText(`H${c}`)))
  const headerRow = schema.nodes.table_header_row.create(null, h)
  const body = Array.from({ length: bodyRows }, (_, r) =>
    schema.nodes.table_row.create(null,
      Array.from({ length: headerCols }, (_, c) =>
        schema.nodes.table_cell.create(null, mkText(`${prefix}${r}/C${c}`)))))
  return schema.nodes.table.create(null, [headerRow, ...body])
}

function collectCellPos(view: EditorView): number[] {
  const cells: number[] = []
  view.state.doc.descendants((n, pos) => {
    if (n.type.name === 'table_cell' || n.type.name === 'table_header') {
      cells.push(pos)
      return false
    }
    return true
  })
  return cells
}

// 用 cells[start..end] 构造 CellSelection(矩形拖蓝)。
function selectRect(view: EditorView, start: number, end: number) {
  const cells = collectCellPos(view)
  view.dispatch(
    view.state.tr.setSelection(
      new CellSelection(view.state.doc.resolve(cells[start]), view.state.doc.resolve(cells[end])),
    ),
  )
}

function mount(blocks: ReturnType<typeof schema.node>[]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const doc = schema.node('doc', null, blocks)
  const view = new EditorView(host, {
    state: EditorState.create({
      schema,
      doc,
      plugins: [createTableCellInputGuardPlugin(), tableEditing()],
    }),
  })
  return { view, cleanup: () => { view.destroy(); host.remove() } }
}

// 收集表格 body cell 文本(row-major)。
function bodyCellTexts(view: EditorView): string[] {
  const texts: string[] = []
  view.state.doc.descendants((n) => {
    if (n.type.name === 'table_cell') {
      texts.push(n.textContent)
    }
    return true
  })
  return texts
}

// ============================================================
//  content():矩形 slice
// ============================================================

describe('CellSelection content():矩形 cell 块', () => {
  it('2×2 矩形 → slice 含 2 rows,每行 2 cells,openStart=openEnd=1', () => {
    // 3 col × 3 body:cells[3..11] = body
    //   index 3=R0/C0 4=R0/C1 5=R0/C2
    //   index 6=R1/C0 7=R1/C1 8=R1/C2
    //   index 9=R2/C0 10=R2/C1 11=R2/C2
    // 矩形 R0/C0..R1/C1 = index 3..7
    const { view, cleanup } = mount([buildTable(3, 3), schema.node('paragraph')])
    selectRect(view, 3, 7)
    const slice = view.state.selection.content()
    expect(slice.openStart).toBe(1)
    expect(slice.openEnd).toBe(1)
    // 2 rows
    expect(slice.content.childCount).toBe(2)
    // 每行 2 cells
    expect(slice.content.child(0).childCount).toBe(2)
    expect(slice.content.child(1).childCount).toBe(2)
    // 内容正确
    expect(slice.content.child(0).child(0).textContent).toBe('R0/C0')
    expect(slice.content.child(0).child(1).textContent).toBe('R0/C1')
    expect(slice.content.child(1).child(0).textContent).toBe('R1/C0')
    expect(slice.content.child(1).child(1).textContent).toBe('R1/C1')
    cleanup()
  })

  it('整行选中 → slice 含完整行', () => {
    // 2 col × 2 body:选中第一行 body (index 2..3)
    const { view, cleanup } = mount([buildTable(2, 2), schema.node('paragraph')])
    selectRect(view, 2, 3)
    const slice = view.state.selection.content()
    expect(slice.content.childCount).toBe(1)
    expect(slice.content.child(0).childCount).toBe(2)
    expect(slice.content.child(0).child(0).textContent).toBe('R0/C0')
    expect(slice.content.child(0).child(1).textContent).toBe('R0/C1')
    cleanup()
  })
})

// ============================================================
//  clipboardTextSerializer:tab 分隔
// ============================================================

describe('clipboardTextSerializer:CellSelection → tab 分隔文本', () => {
  it('2×2 矩形 → "R0/C0\\tR0/C1\\nR1/C0\\tR1/C1"', () => {
    const { view, cleanup } = mount([buildTable(3, 3), schema.node('paragraph')])
    selectRect(view, 3, 7) // R0/C0..R1/C1
    const slice = view.state.selection.content()
    // 调 clipboardTextSerializer(通过 view.someProp)
    let text: string | undefined
    view.someProp('clipboardTextSerializer' as never, (f: (s: typeof slice) => string) => {
      text = f(slice)
      return text
    })
    expect(text).toBe('R0/C0\tR0/C1\nR1/C0\tR1/C1')
    cleanup()
  })

  it('整行选中(1×3)→ "H0\\tH1\\tH2"', () => {
    // 3 col × 1 body:header = index 0..2
    const { view, cleanup } = mount([buildTable(3, 1), schema.node('paragraph')])
    selectRect(view, 0, 2)
    const slice = view.state.selection.content()
    let text: string | undefined
    view.someProp('clipboardTextSerializer' as never, (f: (s: typeof slice) => string) => {
      text = f(slice)
      return text
    })
    expect(text).toBe('H0\tH1\tH2')
    cleanup()
  })

  it('TextSelection slice → 返回 undefined(走 PM 默认)', () => {
    const { view, cleanup } = mount([schema.node('paragraph', null, schema.text('hello')), schema.node('paragraph')])
    // 选中 "hello" 的前 3 个字符
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 4)))
    const slice = view.state.selection.content()
    let text: string | undefined
    view.someProp('clipboardTextSerializer' as never, (f: (s: typeof slice) => string) => {
      text = f(slice)
      return text
    })
    // TextSelection 的 slice openStart=0/openEnd=0 → 不匹配 → 返回 undefined
    expect(text).toBeUndefined()
    cleanup()
  })
})

// ============================================================
//  cut:deleteSelection 清空矩形内所有 cell
// ============================================================

describe('CellSelection cut:deleteSelection 清空选中 cell', () => {
  it('2×2 矩形 → 4 个 cell 被清空,其余保留', () => {
    // 3 col × 3 body
    const { view, cleanup } = mount([buildTable(3, 3), schema.node('paragraph')])
    selectRect(view, 3, 7) // R0/C0..R1/C1
    // deleteSelection = cut 的删除部分
    view.dispatch(view.state.tr.deleteSelection())
    const texts = bodyCellTexts(view)
    // body cells row-major: R0/C0, R0/C1, R0/C2, R1/C0, R1/C1, R1/C2, R2/C0, R2/C1, R2/C2
    // 矩形 R0/C0..R1/C1 清空 → index 0,1,3,4 为空
    expect(texts[0]).toBe('') // R0/C0 清空
    expect(texts[1]).toBe('') // R0/C1 清空
    expect(texts[2]).toBe('R0/C2') // 保留
    expect(texts[3]).toBe('') // R1/C0 清空
    expect(texts[4]).toBe('') // R1/C1 清空
    expect(texts[5]).toBe('R1/C2') // 保留
    expect(texts[6]).toBe('R2/C0') // 保留
    expect(texts[7]).toBe('R2/C1') // 保留
    expect(texts[8]).toBe('R2/C2') // 保留
    cleanup()
  })

  it('整行选中 → 整行清空', () => {
    // 2 col × 3 body:选中第二行 body (index 4..5)
    const { view, cleanup } = mount([buildTable(2, 3), schema.node('paragraph')])
    selectRect(view, 4, 5) // R1/C0..R1/C1
    view.dispatch(view.state.tr.deleteSelection())
    const texts = bodyCellTexts(view)
    // R0/C0, R0/C1, R1/C0(空), R1/C1(空), R2/C0, R2/C1
    expect(texts[0]).toBe('R0/C0')
    expect(texts[1]).toBe('R0/C1')
    expect(texts[2]).toBe('')
    expect(texts[3]).toBe('')
    expect(texts[4]).toBe('R2/C0')
    expect(texts[5]).toBe('R2/C1')
    cleanup()
  })
})

// ============================================================
//  paste:handlePaste 整块填充
// ============================================================

describe('CellSelection paste:handlePaste 整块填充', () => {
  it('2×2 矩形粘贴 1×1 cell → 整块填同一个内容', () => {
    // 源:单 cell 内容 "SINGLE"
    const srcCell = schema.nodes.table_cell.create(null, mkText('SINGLE'))
    const srcRow = schema.nodes.table_row.create(null, [srcCell])
    // 构造一个 1×1 的 row slice(openStart=1/openEnd=1,content = single row with 1 cell)
    // handlePaste → pastedCells 返回 {width:1, height:1, rows:[Fragment(cell)]}
    // → clipCells 扩展到 2×2(重复填充)
    const singleCellSlice = new Slice(Fragment.from(srcRow), 1, 1)

    const { view, cleanup } = mount([buildTable(2, 2), schema.node('paragraph')])
    selectRect(view, 2, 5) // body 2×2
    const ok = handlePaste(view, {} as ClipboardEvent, singleCellSlice)
    expect(ok).toBe(true)

    const texts = bodyCellTexts(view)
    // clipCells 把 1×1 扩展到 2×2,每个 cell 填 "SINGLE"
    expect(texts[0]).toBe('SINGLE')
    expect(texts[1]).toBe('SINGLE')
    expect(texts[2]).toBe('SINGLE')
    expect(texts[3]).toBe('SINGLE')
    cleanup()
  })

  it('纯文本 slice(非表格)→ 塞入首个 cell', () => {
    // 纯文本 slice:openStart=0/openEnd=0,content = paragraph("plain")
    const textSlice = new Slice(
      Fragment.from(schema.nodes.paragraph.create(null, schema.text('plain'))),
      0, 0,
    )

    const { view, cleanup } = mount([buildTable(2, 2), schema.node('paragraph')])
    selectRect(view, 2, 5) // body 2×2
    const ok = handlePaste(view, {} as ClipboardEvent, textSlice)
    expect(ok).toBe(true)

    const texts = bodyCellTexts(view)
    // pastedCells 返回 null → handlePaste 走 fallback:fitSlice 塞入单 cell
    // clipCells 把 1×1 扩展到 2×2,但 fitSlice 只产出 1 个有内容的 cell + 空 cell
    // 实际行为:首个 cell 得到 "plain",其余被 clipCells 重复填充(但 fitSlice 产出的
    // 单 cell 有内容,clipCells 重复时会复制内容)
    // 验证至少首个 cell 有 "plain"
    expect(texts[0]).toContain('plain')
    cleanup()
  })

  it('单 cell 光标粘贴 2×1 cell 块 → 从当前 cell 开始填充', () => {
    // 目标:2 col × 2 body,光标在首个 body cell
    const { view, cleanup } = mount([buildTable(2, 2), schema.node('paragraph')])
    const cells = collectCellPos(view)
    view.dispatch(view.state.tr.setSelection(
      TextSelection.create(view.state.doc, cells[2] + 2), // body 首格
    ))

    // 源:1 row × 2 cells
    const srcRow = schema.nodes.table_row.create(null, [
      schema.nodes.table_cell.create(null, mkText('A')),
      schema.nodes.table_cell.create(null, mkText('B')),
    ])
    const srcSlice = new Slice(Fragment.from(srcRow), 1, 1)

    const ok = handlePaste(view, {} as ClipboardEvent, srcSlice)
    expect(ok).toBe(true)

    const texts = bodyCellTexts(view)
    // 从当前 cell 开始填:A, B, 原内容保留
    expect(texts[0]).toBe('A')
    expect(texts[1]).toBe('B')
    // 第二行原内容保留
    expect(texts[2]).toBe('R1/C0')
    expect(texts[3]).toBe('R1/C1')
    cleanup()
  })
})

// ============================================================
//  copy → paste round-trip
// ============================================================

describe('CellSelection copy → paste round-trip', () => {
  it('从源表复制 2×2 → 粘贴到目标表 2×2 → 内容一致', () => {
    // 源表:3 col × 3 body,内容 S 前缀
    const srcMount = mount([buildTable(3, 3, 'S'), schema.node('paragraph')])
    selectRect(srcMount.view, 3, 7) // S0/C0..S1/C1
    const srcSlice = srcMount.view.state.selection.content()

    // 目标表:3 col × 3 body,内容 T 前缀
    const { view, cleanup } = mount([buildTable(3, 3, 'T'), schema.node('paragraph')])
    selectRect(view, 3, 7) // T0/C0..T1/C1
    handlePaste(view, {} as ClipboardEvent, srcSlice)

    const texts = bodyCellTexts(view)
    // 矩形内被源表覆盖
    expect(texts[0]).toBe('S0/C0')
    expect(texts[1]).toBe('S0/C1')
    expect(texts[2]).toBe('T0/C2') // 矩形外保留
    expect(texts[3]).toBe('S1/C0')
    expect(texts[4]).toBe('S1/C1')
    expect(texts[5]).toBe('T1/C2') // 矩形外保留
    expect(texts[6]).toBe('T2/C0') // 矩形外保留
    expect(texts[7]).toBe('T2/C1') // 矩形外保留
    expect(texts[8]).toBe('T2/C2') // 矩形外保留
    srcMount.cleanup()
    cleanup()
  })
})
