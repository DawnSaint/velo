import type { Node as PMNode, ResolvedPos, Schema } from "prosemirror-model"
import type { EditorState, Transaction } from "prosemirror-state"
import { CellSelection, TableMap } from "prosemirror-tables"
import { TextSelection } from "prosemirror-state"

// 表格内矩形 { left, top, right, bottom }(left/top 含,right/bottom 不含)。
// 与 prosemirror-tables 的 Rect 同构,这里内联定义避免类型导出问题。
export interface TableRect { left: number; top: number; right: number; bottom: number }

export const HEADER_ROW = "table_header_row"
export const BODY_ROW = "table_row"
export const HEADER_CELL = "table_header"
export const BODY_CELL = "table_cell"
export const TABLE = "table"

// 计算 CellSelection 矩形覆盖到的所有列 index(去重、升序)。
export function columnsOfCellSelection(sel: CellSelection): number[] {
  const cols = new Set<number>()
  const table = sel.$anchorCell.node(-1)
  const tableStart = sel.$anchorCell.start(-1)
  const map = TableMap.get(table)
  sel.forEachCell((_cell: PMNode, pos: number) => {
    const cellRect = map.findCell(pos - tableStart)
    cols.add(cellRect.left)
  })
  return Array.from(cols).sort((a, b) => a - b)
}

// 取 CellSelection 覆盖的矩形 { left, top, right, bottom } (left/top 含, right/bottom 不含)。
export function rectOfCellSelection(sel: CellSelection) {
  const table = sel.$anchorCell.node(-1)
  const tableStart = sel.$anchorCell.start(-1)
  return TableMap.get(table).rectBetween(sel.$anchorCell.pos - tableStart, sel.$headCell.pos - tableStart)
}

export function createEmptyBodyRow(schema: Schema, numCols: number): PMNode {
  const cells = Array.from({ length: numCols }, () =>
    schema.nodes[BODY_CELL].create(null, schema.nodes.paragraph.create()))
  return schema.nodes[BODY_ROW].create(null, cells)
}

// 沿 $from 树向上找最近的 table 节点,返回 { table, pos }（descendants 语义,open token 前的 gap）。
// 不使用 prosemirror-tables 的 findTable：Velo 定制 table 节点(isolate: true、
// 强制 header/body row)后其列宽偏移探测会错位。
export function findTableWrapper($from: ResolvedPos): { table: PMNode; pos: number } | null {
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === TABLE) return { table: $from.node(d), pos: $from.start(d) - 1 }
  }
  return null
}

// 行索引,用 descendants 语义定位。
export function rowIndexForSelection($from: ResolvedPos, table: PMNode, tablePos: number): number {
  let rowAbsStart = -1
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === BODY_ROW || $from.node(d).type.name === HEADER_ROW) {
      rowAbsStart = $from.start(d); break
    }
  }
  if (rowAbsStart < 0) return -1
  let found = -1, idx = 0
  table.forEach((_c, offset) => {
    if (tablePos + 1 + offset === rowAbsStart - 1) found = idx
    idx++
  })
  return found
}

// 注意: Fragment.forEach 第三个参数才是 0-based child index。
export function findColIndex($from: ResolvedPos): number {
  let cell = null, cellDepth = -1
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d)
    if (n.type.name === BODY_CELL || n.type.name === HEADER_CELL) { cell = n; cellDepth = d; break }
  }
  if (!cell) return -1
  const row = $from.node(cellDepth - 1)
  if (!row) return -1
  let idx = 0
  row.forEach((c, _offset, i) => { if (c === cell) idx = i })
  return idx
}

export function countCells(row: PMNode): number {
  let n = 0
  row.forEach(() => n++)
  return n
}

export function createCell(schema: Schema, rowType: string): PMNode {
  return rowType === HEADER_ROW
    ? schema.nodes[HEADER_CELL].create(null, schema.nodes.paragraph.create())
    : schema.nodes[BODY_CELL].create(null, schema.nodes.paragraph.create())
}

export function cloneRowSchema(schema: Schema, row: PMNode): PMNode {
  const cells: PMNode[] = []
  row.forEach(() => cells.push(createCell(schema, row.type.name)))
  return row.type.create(null, cells)
}

export function tableChildren(table: PMNode): PMNode[] {
  const out: PMNode[] = []
  table.forEach((c) => out.push(c))
  return out
}

// 新表内 (rowIdx, clamp(colIdx)) cell 的 paragraph content start 在新表 content 内的偏移。
export function cellOffsetInNewTableContent(newTable: PMNode, rowIdx: number, colIdx: number): number {
  let rowOffset = 0
  for (let i = 0; i < rowIdx && i < newTable.childCount; i++) rowOffset += newTable.child(i).nodeSize
  const row = newTable.child(rowIdx)
  if (!row) return rowOffset
  const cellCount = row.childCount
  const safeCol = Math.max(0, Math.min(colIdx, cellCount - 1))
  let cellOffset = 0
  for (let i = 0; i < safeCol; i++) cellOffset += row.child(i).nodeSize
  return rowOffset + 1 + cellOffset + 1
}

// 替换整表后在新 doc 内重新定位光标；不能挂 tmpDoc 后设 selection 再映射，
// 因为 setSelection 会立即校验 selection.$from.doc === tr.doc。
export function dispatchReplaceWithCursor(
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  tablePos: number,
  oldTableSize: number,
  newTable: PMNode,
  offsetInContent: number,
) {
  const tr = state.tr.replaceWith(tablePos, tablePos + oldTableSize, newTable)
  const newDoc = tr.doc
  const cursorAbs = tablePos + offsetInContent + 1
  const clamped = Math.max(1, Math.min(Math.trunc(cursorAbs), newDoc.content.size - 1))
  dispatch(tr.setSelection(TextSelection.near(newDoc.resolve(clamped))).scrollIntoView())
}

// 新表中 (rowIdx,colIdx) cell 在外部 doc 的 descendants pos(open token 前的 gap position)。
function cellOpenGapAbs(newTable: PMNode, tablePos: number, rowIdx: number, colIdx: number): number {
  let rel = 0
  for (let i = 0; i < rowIdx && i < newTable.childCount; i++) rel += newTable.child(i).nodeSize
  const row = newTable.child(rowIdx)
  const safeCol = row ? Math.max(0, Math.min(colIdx, row.childCount - 1)) : 0
  for (let i = 0; i < safeCol; i++) rel += row.child(i).nodeSize
  return tablePos + rel + 2
}

// 移动专用 dispatch:replaceWith 整表后,在新 doc 重建 CellSelection,覆盖「移动后块」。
export function dispatchReplaceKeepingCellSelection(
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  tablePos: number,
  oldTableSize: number,
  newTable: PMNode,
  newTop: number,
  newBottom: number,
  newLeft: number,
  newRight: number,
) {
  const tr = state.tr.replaceWith(tablePos, tablePos + oldTableSize, newTable)
  const newDoc = tr.doc
  const anchorAbs = cellOpenGapAbs(newTable, tablePos, newTop, newLeft)
  const headAbs = cellOpenGapAbs(newTable, tablePos, Math.max(0, newBottom - 1), Math.max(0, newRight - 1))
  const anchor = newDoc.resolve(Math.max(1, Math.min(anchorAbs, newDoc.content.size - 1)))
  const head = newDoc.resolve(Math.max(1, Math.min(headAbs, newDoc.content.size - 1)))
  dispatch(tr.setSelection(new CellSelection(anchor, head)).scrollIntoView())
}

// 由 anchorPos(右键点中的 cell descendants pos)解析出 $from,为空则退到 selection.$from。
export function resolveAnchor(state: EditorState, anchorPos?: number) {
  return anchorPos != null ? state.doc.resolve(anchorPos) : state.selection.$from
}

// 判定 TextSelection 是否在 table cell 内(header/body 均可)。
export function isInTableCell($from: ResolvedPos): boolean {
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name
    if (name === BODY_CELL || name === HEADER_CELL) return true
  }
  return false
}

// 获取移动操作的矩形和表信息。支持 CellSelection 和 TextSelection-in-cell。
export function getMoveRect(state: EditorState): { rect: TableRect; table: PMNode; tablePos: number } | null {
  const sel = state.selection
  if (sel instanceof CellSelection) {
    const table = sel.$anchorCell.node(-1)
    const tablePos = sel.$anchorCell.start(-1) - 1
    return { rect: rectOfCellSelection(sel), table, tablePos }
  }
  const $from = sel.$from
  if (!isInTableCell($from)) return null
  const info = findTableWrapper($from)
  if (!info) return null
  const { table, pos: tablePos } = info
  const rowIdx = rowIndexForSelection($from, table, tablePos)
  const colIdx = findColIndex($from)
  if (rowIdx < 0 || colIdx < 0) return null
  return {
    rect: { left: colIdx, top: rowIdx, right: colIdx + 1, bottom: rowIdx + 1 },
    table, tablePos,
  }
}
