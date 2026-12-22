import type { Node as PMNode } from "prosemirror-model"
import type { EditorView } from "prosemirror-view"
import { CellSelection, TableMap } from "prosemirror-tables"

export const HIDE_DELAY = 200
export const TRACK_OFFSET = 8
export const DOT_HIT_SIZE = 14
export const PICK_HIT_THICKNESS = 12
export const ROW_PILL_MAX = 20
export const ROW_PILL_MIN = 8
export const ROW_PILL_MARGIN = 16
export const COL_PILL_MAX = 28
export const COL_PILL_MIN = 10
export const COL_PILL_MARGIN = 18

export const PLUS_SVG =
  '<svg width="10" height="10" viewBox="0 0 12 12" fill="none">' +
  '<path d="M6 1.5v9M1.5 6h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'

export interface CellCoords {
  row: number
  col: number
}

export interface PickRange {
  ui: "pick-row" | "pick-col"
  from: number
  to: number
}

export interface DragStartInfo {
  ui: "pick-row" | "pick-col"
  index: number
  x: number
  y: number
  moved: boolean
  pointerId: number
  tableDom: HTMLTableElement
}

export function findScrollContainer(el: HTMLElement): HTMLElement | null {
  let cur: Node | null = el
  while (cur && cur.nodeType === Node.ELEMENT_NODE) {
    const node = cur as HTMLElement
    if (node === document.body || node === document.documentElement) break
    const cs = getComputedStyle(node)
    if (cs.overflowX === "auto" || cs.overflowX === "scroll" || cs.overflow === "auto" || cs.overflow === "scroll") {
      return node
    }
    cur = cur.parentNode
  }
  return null
}

export function findCellDom(view: EditorView, target: Node): HTMLTableCellElement | null {
  let cur: Node | null = target instanceof HTMLElement ? target : target.parentElement
  while (cur && cur !== view.dom) {
    if (cur instanceof HTMLTableCellElement) return cur
    cur = cur.parentNode
  }
  return null
}

export function findTableDom(cell: HTMLElement): HTMLTableElement | null {
  let cur: Node | null = cell
  while (cur) {
    if (cur instanceof HTMLTableElement) return cur
    cur = cur.parentNode
  }
  return null
}

export function findCellCoordsDom(tableDom: HTMLTableElement, cellDom: HTMLTableCellElement): CellCoords | null {
  const tr = cellDom.parentElement
  if (!(tr instanceof HTMLTableRowElement)) return null
  const rows = Array.from(tableDom.querySelectorAll("tr"))
  const row = rows.indexOf(tr)
  if (row < 0) return null
  const col = Array.from(tr.cells).indexOf(cellDom)
  if (col < 0) return null
  return { row, col }
}

function collectCellsOfTable(tableStart: number, table: PMNode): number[] {
  const cells: number[] = []
  try {
    table.descendants((n, p) => {
      if (n.type.name === "table_cell" || n.type.name === "table_header") {
        cells.push(tableStart + p)
        return false
      }
      return true
    })
  } catch (e) {
    console.warn("[tableInsertHandle] collectCellsOfTable error", e)
  }
  return cells
}

export function tableMetaFromDom(v: EditorView, tableDom: HTMLElement) {
  if (!tableDom || tableDom.tagName !== "TABLE") return null
  const openGapPos = v.posAtDOM(tableDom, 0)
  const $gap = v.state.doc.resolve(openGapPos)
  for (let d = $gap.depth; d >= 0; d--) {
    const n = $gap.node(d)
    if (n.type.name === "table") {
      const tableStart = $gap.start(d) - 1
      const cells = collectCellsOfTable(tableStart, n)
      if (cells.length) return { table: n as PMNode, tableStart, cells }
    }
  }
  return null
}

export function cellPosAt(v: EditorView, tableDom: HTMLElement, rowIdx: number, colIdx: number): number | null {
  const meta = tableMetaFromDom(v, tableDom)
  if (!meta) return null
  const map = TableMap.get(meta.table)
  if (!map?.positionAt) return null
  const rel = map.positionAt(rowIdx, colIdx, meta.table)
  if (rel == null || rel < 0) return null
  return meta.tableStart + 1 + rel
}

export function inPickRange(
  pick: PickRange | null,
  ui: "pick-row" | "pick-col",
  idx: number,
): boolean {
  if (!pick || pick.ui !== ui) return false
  const lo = Math.min(pick.from, pick.to)
  const hi = Math.max(pick.from, pick.to)
  return idx >= lo && idx <= hi
}

export function hitRowColIndexAtPoint(
  tableDom: HTMLTableElement,
  ui: "pick-row" | "pick-col",
  clientX: number,
  clientY: number,
): number | null {
  if (ui === "pick-row") {
    const rows = tableDom.querySelectorAll("tr")
    if (rows.length === 0) return null
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect()
      if (clientY <= r.bottom) return i
    }
    return rows.length - 1
  }
  const firstRow = tableDom.querySelector("tr")
  if (!firstRow) return null
  const cells = firstRow.querySelectorAll("th, td")
  if (cells.length === 0) return null
  for (let i = 0; i < cells.length; i++) {
    const r = cells[i].getBoundingClientRect()
    if (clientX <= r.right) return i
  }
  return cells.length - 1
}

export function neighborSpanPx(table: HTMLTableElement | null, index: number, isRow: boolean): number {
  if (!table) return isRow ? 24 : 60
  if (isRow) {
    const rows = table.querySelectorAll("tr")
    const cur = rows[index]
    const next = rows[index + 1]
    if (cur && next) {
      const span = (next as HTMLTableRowElement).getBoundingClientRect().top - (cur as HTMLTableRowElement).getBoundingClientRect().top
      if (span > 0) return span
    }
    return Math.max(24, cur?.getBoundingClientRect().height ?? 24)
  }
  const firstRow = table.querySelector("tr")
  if (!firstRow) return 60
  const cells = firstRow.querySelectorAll("th,td")
  const cur = cells[index]
  const next = cells[index + 1]
  if (cur && next) {
    const span = next.getBoundingClientRect().left - cur.getBoundingClientRect().left
    if (span > 0) return span
  }
  return Math.max(60, cur?.getBoundingClientRect().width ?? 60)
}

export function selectionInTableNode(v: EditorView): boolean {
  const $head = v.state.selection instanceof CellSelection
    ? v.state.selection.$headCell
    : v.state.selection.$head
  for (let d = $head.depth; d >= 0; d--) {
    if ($head.node(d).type.name === "table") return true
  }
  return false
}

export function selectionInTableDom(v: EditorView): HTMLTableElement | null {
  const $head = v.state.selection instanceof CellSelection
    ? v.state.selection.$headCell
    : v.state.selection.$head
  for (let d = $head.depth; d >= 0; d--) {
    if ($head.node(d).type.name === "table") {
      const tablePos = $head.before(d)
      const dom = v.nodeDOM(tablePos)
      if (dom instanceof HTMLTableElement) return dom
      if (dom instanceof HTMLElement) {
        const inner = dom.querySelector("table")
        if (inner instanceof HTMLTableElement) return inner
      }
      return null
    }
  }
  return null
}

export function selectionCellCoords(v: EditorView): CellCoords | null {
  const sel = v.state.selection
  const $pos = sel instanceof CellSelection ? sel.$headCell : sel.$head
  let tableDepth = -1
  let cellPos = -1
  if (sel instanceof CellSelection) {
    cellPos = sel.$headCell.pos
    for (let d = $pos.depth; d >= 0; d--) {
      if ($pos.node(d).type.name === "table") {
        tableDepth = d
        break
      }
    }
  } else {
    for (let d = $pos.depth; d >= 0; d--) {
      const name = $pos.node(d).type.name
      if (cellPos < 0 && (name === "table_cell" || name === "table_header")) {
        cellPos = $pos.before(d)
      }
      if (name === "table") {
        tableDepth = d
        break
      }
    }
  }
  if (tableDepth < 0 || cellPos < 0) return null
  const tableNode = $pos.node(tableDepth)
  const tableStart = $pos.start(tableDepth)
  const map = TableMap.get(tableNode)
  try {
    const rect = map.findCell(cellPos - tableStart)
    return { row: rect.top, col: rect.left }
  } catch {
    return null
  }
}

export function dispatchPickSelection(
  v: EditorView,
  tableDom: HTMLTableElement,
  ui: "pick-row" | "pick-col",
  index: number,
): void {
  const meta = tableMetaFromDom(v, tableDom)
  if (!meta) return
  const map = TableMap.get(meta.table)
  const width = map.width
  const height = map.height
  let anchorPos = -1
  let headPos = -1
  if (ui === "pick-row") {
    const r = Math.max(0, Math.min(index, height - 1))
    const a = cellPosAt(v, tableDom, r, 0)
    const h = cellPosAt(v, tableDom, r, width - 1)
    if (a && h) { anchorPos = a; headPos = h }
  } else {
    const c = Math.max(0, Math.min(index, width - 1))
    const a = cellPosAt(v, tableDom, 0, c)
    const h = cellPosAt(v, tableDom, height - 1, c)
    if (a && h) { anchorPos = a; headPos = h }
  }
  if (anchorPos < 0 || headPos < 0) return
  const sel = new CellSelection(v.state.doc.resolve(anchorPos), v.state.doc.resolve(headPos))
  v.dispatch(v.state.tr.setSelection(sel).setMeta("addToHistory", false))
}

export function dispatchPickSelectionRect(
  v: EditorView,
  tableDom: HTMLTableElement,
  ui: "pick-row" | "pick-col",
  from: number,
  to: number,
): PickRange | null {
  const meta = tableMetaFromDom(v, tableDom)
  if (!meta) return null
  const map = TableMap.get(meta.table)
  const width = map.width
  const height = map.height
  const lo = Math.max(0, Math.min(from, to))
  const hi = Math.min(ui === "pick-row" ? height - 1 : width - 1, Math.max(from, to))
  let anchorPos = -1
  let headPos = -1
  if (ui === "pick-row") {
    const a = cellPosAt(v, tableDom, lo, 0)
    const h = cellPosAt(v, tableDom, hi, width - 1)
    if (a && h) { anchorPos = a; headPos = h }
  } else {
    const a = cellPosAt(v, tableDom, 0, lo)
    const h = cellPosAt(v, tableDom, height - 1, hi)
    if (a && h) { anchorPos = a; headPos = h }
  }
  if (anchorPos < 0 || headPos < 0) return null
  const sel = new CellSelection(v.state.doc.resolve(anchorPos), v.state.doc.resolve(headPos))
  v.dispatch(v.state.tr.setSelection(sel).setMeta("addToHistory", false))
  return { ui, from: lo, to: hi }
}
