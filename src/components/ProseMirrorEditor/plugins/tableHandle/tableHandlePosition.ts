import {
  type PickRange,
  COL_PILL_MARGIN,
  COL_PILL_MAX,
  COL_PILL_MIN,
  DOT_HIT_SIZE,
  PICK_HIT_THICKNESS,
  ROW_PILL_MARGIN,
  ROW_PILL_MAX,
  ROW_PILL_MIN,
  TRACK_OFFSET,
  inPickRange,
} from "./tableHandleDom"

export function updateGuideEl(
  guideEl: HTMLDivElement,
  type: "row" | "column",
  tableRect: DOMRect,
  pos: number,
  ox: number,
  oy: number,
  clipLeft: number,
  clipRight: number,
): void {
  const dpr = window.devicePixelRatio || 1
  const linePos = Math.round((pos - (type === "column" ? ox : oy)) * dpr) / dpr
  if (type === "column") {
    guideEl.style.display = "block"
    guideEl.style.left = `${linePos}px`
    guideEl.style.top = `${Math.round(tableRect.top - oy)}px`
    guideEl.style.width = "1px"
    guideEl.style.height = `${Math.round(tableRect.bottom - tableRect.top)}px`
    return
  }
  guideEl.style.display = "block"
  guideEl.style.top = `${linePos}px`
  const hostLeft = tableRect.left - ox
  const hostRight = tableRect.right - ox
  const visibleLeft = Math.max(hostLeft, clipLeft - ox)
  const visibleRight = Math.min(hostRight, clipRight - ox)
  if (visibleRight <= visibleLeft) {
    guideEl.style.display = "none"
  } else {
    guideEl.style.left = `${Math.round(visibleLeft)}px`
    guideEl.style.width = `${Math.round(visibleRight - visibleLeft)}px`
  }
  guideEl.style.height = "1px"
}

export function positionRowHandle(
  el: HTMLDivElement,
  rowIdx: number,
  tr: HTMLTableRowElement,
  clipLeft: number,
  tableRect: DOMRect,
  ox: number,
  oy: number,
  activePick: PickRange | null,
  dragPickRange: PickRange | null,
): void {
  el.dataset.row = String(rowIdx)
  el.classList.toggle("is-active", inPickRange(activePick, "pick-row", rowIdx))
  el.classList.toggle("is-active-range", inPickRange(dragPickRange, "pick-row", rowIdx))
  if (tableRect.right < clipLeft - 2) {
    el.style.display = "none"
    return
  }
  const rowRect = tr.getBoundingClientRect()
  const pillH = Math.min(ROW_PILL_MAX, Math.max(ROW_PILL_MIN, Math.round(rowRect.height) - ROW_PILL_MARGIN))
  const rowMid = (rowRect.top + rowRect.bottom) / 2
  el.style.display = "flex"
  el.style.left = `${Math.round(clipLeft - TRACK_OFFSET - PICK_HIT_THICKNESS / 2 - ox)}px`
  el.style.top = `${Math.round(rowMid - pillH / 2 - oy)}px`
  el.style.width = `${PICK_HIT_THICKNESS}px`
  el.style.height = `${pillH}px`
}

export function positionColHandle(
  el: HTMLDivElement,
  colIdx: number,
  cell: HTMLTableCellElement,
  clipLeft: number,
  clipRight: number,
  ox: number,
  oy: number,
  activePick: PickRange | null,
  dragPickRange: PickRange | null,
): void {
  el.dataset.col = String(colIdx)
  el.classList.toggle("is-active", inPickRange(activePick, "pick-col", colIdx))
  el.classList.toggle("is-active-range", inPickRange(dragPickRange, "pick-col", colIdx))
  const cellRect = cell.getBoundingClientRect()
  const visLeft = Math.max(cellRect.left, clipLeft)
  const visRight = Math.min(cellRect.right, clipRight)
  const visW = visRight - visLeft
  if (visW < COL_PILL_MIN) {
    el.style.display = "none"
    return
  }
  const pillW = Math.min(COL_PILL_MAX, Math.max(COL_PILL_MIN, Math.round(visW) - COL_PILL_MARGIN))
  const colMid = (visLeft + visRight) / 2
  el.style.display = "flex"
  el.style.left = `${Math.round(colMid - pillW / 2 - ox)}px`
  el.style.top = `${Math.round(cellRect.top - TRACK_OFFSET - PICK_HIT_THICKNESS / 2 - oy)}px`
  el.style.width = `${pillW}px`
  el.style.height = `${PICK_HIT_THICKNESS}px`
}

export function positionDot(
  el: HTMLDivElement,
  x: number,
  y: number,
  visible: boolean,
  ox: number,
  oy: number,
): void {
  if (!visible) {
    el.style.display = "none"
    return
  }
  const halfDot = DOT_HIT_SIZE / 2
  el.style.left = `${Math.round(x - halfDot - ox)}px`
  el.style.top = `${Math.round(y - halfDot - oy)}px`
  el.style.display = "flex"
}
