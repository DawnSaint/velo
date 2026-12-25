import { describe, expect, it } from 'vitest'

import { EditorState, TextSelection, Plugin } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { linkClickPlugin } from '../plugins/linkClick'

import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'

import { cmdAddRowAfter, cmdAddRowBefore, cmdDeleteRow, cmdDeleteColumn, setCellAlignment, cmdTableCellEnter, cmdTableCellHardBreak } from '../editor/shortcuts/commands/tableCommands'

import { CellSelection } from 'prosemirror-tables'

import { createTableResizeCursorPlugin } from '../plugins/tableResizeCursor'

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

  it("列级对齐 → 光标所在列(header + body)一起变,其他列不变", () => {
    const { view, cleanup } = mountTable() // 1 header + 1 body,各 2 cell
    // cell 文档顺序:h0,h1,b0,b1 → index 2 = body row0 col0
    setCursorInCellByIndex(view, 2)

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
    setCursorInCellByIndex(view, 8)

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
    const cells = collectAllCellPos(view) // h0..h3,b00..b33,共 16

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
