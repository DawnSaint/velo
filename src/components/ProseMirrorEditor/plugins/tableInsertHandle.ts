// 表格行列插入圆点与胶囊拾取条 —— Typora v2 风格：
// - 仅在 hover / focus 某单元格时显示当前行与当前列的短胶囊拾取条及两侧插入圆点
// - 拾取条与插入圆点共用同一水平/垂直中心线（TRACK_OFFSET = 8px），紧贴表格外缘且互不遮挡
// - 活动格的 2 个胶囊与 4 个圆点常驻复用，在相邻单元格间切换时通过 .velo-t-sliding 平滑滑动
// - 点击拾取条选中整行/整列，拖拽可扩展多行/多列选区或整块移动行/列
// - hover 圆点变主题色放大 + 显示 "+" 图标 + 高亮引导线，点击在分割线处插入行/列
// - 监听 doc 变更、表格 ResizeObserver 与 AutoWidthTableView 的 velo:table-layout-change，
//   增删行列及列宽锁定后实时同步位置。

import { Plugin, PluginKey, TextSelection } from "prosemirror-state"
import type { Node as PMNode } from "prosemirror-model"
import type { EditorView } from "prosemirror-view"
import type { EditorState } from "prosemirror-state"
import { CellSelection, TableMap } from "prosemirror-tables"
import { cmdMoveRow, cmdMoveColumn } from "../editor/shortcuts/commands/tableCommands"

export interface TableInsertHandleOptions {
  onInsert: (cellPos: number, type: "row" | "column", dir: "before" | "after") => void
}

const tableInsertHandleKey = new PluginKey("tableInsertHandle")

const HIDE_DELAY = 200 // ms — 鼠标离开表格单元格后延迟隐藏/回落到焦点格，留时间移到浮层上
const TRACK_OFFSET = 8 // px — 拾取条与插入圆点共用的轨道中心线距表格边缘的距离
const DOT_HIT_SIZE = 14 // px — 插入圆点命中区尺寸（与 editor-tables.css 同步）
const PICK_HIT_THICKNESS = 12 // px — 拾取条命中区厚度（::before 居中绘 4px 胶囊）
const ROW_PILL_MAX = 20 // px — 行胶囊最大长度
const ROW_PILL_MIN = 8 // px — 行胶囊最小长度
const ROW_PILL_MARGIN = 16 // px — 行高减去两端圆点预留后的胶囊长度上限
const COL_PILL_MAX = 28 // px — 列胶囊最大长度
const COL_PILL_MIN = 10 // px — 列胶囊最小长度
const COL_PILL_MARGIN = 18 // px — 列宽减去两端圆点预留后的胶囊长度上限

// 从给定元素向上找首个 overflow:auto|scroll 的祖先(含自身)。
function findScrollContainer(el: HTMLElement): HTMLElement | null {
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

const PLUS_SVG =
  '<svg width="10" height="10" viewBox="0 0 12 12" fill="none">' +
  '<path d="M6 1.5v9M1.5 6h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'

interface CellCoords {
  row: number
  col: number
}

function findCellDom(view: EditorView, target: Node): HTMLTableCellElement | null {
  let cur: Node | null = target instanceof HTMLElement ? target : target.parentElement
  while (cur && cur !== view.dom) {
    if (cur instanceof HTMLTableCellElement) return cur
    cur = cur.parentNode
  }
  return null
}

function findTableDom(cell: HTMLElement): HTMLTableElement | null {
  let cur: Node | null = cell
  while (cur) {
    if (cur instanceof HTMLTableElement) return cur
    cur = cur.parentNode
  }
  return null
}

function findCellCoordsDom(tableDom: HTMLTableElement, cellDom: HTMLTableCellElement): CellCoords | null {
  const tr = cellDom.parentElement
  if (!(tr instanceof HTMLTableRowElement)) return null
  const rows = Array.from(tableDom.querySelectorAll("tr"))
  const row = rows.indexOf(tr)
  if (row < 0) return null
  const col = Array.from(tr.cells).indexOf(cellDom)
  if (col < 0) return null
  return { row, col }
}

function tableMetaFromDom(v: EditorView, tableDom: HTMLElement) {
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

function collectCellsOfTable(tableStart: number, table: PMNode) {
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

function cellPosAt(v: EditorView, tableDom: HTMLElement, rowIdx: number, colIdx: number): number | null {
  const meta = tableMetaFromDom(v, tableDom)
  if (!meta) return null
  const map = TableMap.get(meta.table)
  if (!map?.positionAt) return null
  const rel = map.positionAt(rowIdx, colIdx, meta.table)
  if (rel == null || rel < 0) return null
  return meta.tableStart + 1 + rel
}

function inPickRange(
  pick: { ui: "pick-row" | "pick-col"; from: number; to: number } | null,
  ui: "pick-row" | "pick-col",
  idx: number,
): boolean {
  if (!pick || pick.ui !== ui) return false
  const lo = Math.min(pick.from, pick.to)
  const hi = Math.max(pick.from, pick.to)
  return idx >= lo && idx <= hi
}

// 拖拽扩展选区时直接按表格行/列的实时边界计算命中下标。
function hitRowColIndexAtPoint(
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

export function createTableInsertHandlePlugin(opts: TableInsertHandleOptions): Plugin {
  let view: EditorView | null = null
  let dotsContainer: HTMLDivElement | null = null
  let guideEl: HTMLDivElement | null = null

  // 活动格常驻复用的 4 个插入圆点 + 2 个主胶囊拾取条（同表切换单元格时靠 CSS transition 平滑滑动）
  let rowBeforeDot: HTMLDivElement | null = null
  let rowAfterDot: HTMLDivElement | null = null
  let colBeforeDot: HTMLDivElement | null = null
  let colAfterDot: HTMLDivElement | null = null
  let activeRowHandle: HTMLDivElement | null = null
  let activeColHandle: HTMLDivElement | null = null
  // 多行/多列选中或活动格与已选区间不重叠时动态渲染的额外胶囊条
  let extraHandles: HTMLDivElement[] = []

  let activeTable: HTMLTableElement | null = null
  let hoveredDot: HTMLDivElement | null = null
  let hoveredCell: CellCoords | null = null
  let focusedCell: CellCoords | null = null
  let lastRenderedTarget: CellCoords | null = null
  let activePick: { ui: "pick-row" | "pick-col"; from: number; to: number } | null = null
  let dragPickRange: { ui: "pick-row" | "pick-col"; from: number; to: number } | null = null
  let dragStart: {
    ui: "pick-row" | "pick-col"
    index: number
    x: number
    y: number
    moved: boolean
    pointerId: number
    tableDom: HTMLTableElement
  } | null = null
  let dragMode: "select" | "move" | null = null
  let moveBaseX = 0
  let moveBaseY = 0
  let hideTimer: ReturnType<typeof setTimeout> | null = null
  let repositionRaf: number | null = null
  let scrollHandler: ((e: Event) => void) | null = null
  let wrapperScrollEl: HTMLElement | null = null
  let wrapperScrollHandler: (() => void) | null = null
  let resizeObserver: ResizeObserver | null = null
  let tableResizeObserver: ResizeObserver | null = null
  let observedTable: HTMLTableElement | null = null
  let tableLayoutHandler: ((e: Event) => void) | null = null
  let resizeHandler: (() => void) | null = null
  let fontSizeHandler: (() => void) | null = null

  function selectionInTableNode(v: EditorView): boolean {
    const $head = v.state.selection instanceof CellSelection
      ? v.state.selection.$headCell
      : v.state.selection.$head
    for (let d = $head.depth; d >= 0; d--) {
      if ($head.node(d).type.name === "table") return true
    }
    return false
  }

  function selectionInTableDom(v: EditorView): HTMLTableElement | null {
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

  function selectionCellCoords(v: EditorView): CellCoords | null {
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

  function getEffectiveTarget(): CellCoords | null {
    return hoveredCell ?? focusedCell
  }

  function scheduleHoverLeave() {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (!view) return
      hoveredCell = null
      if (selectionInTableNode(view)) {
        const selTable = selectionInTableDom(view)
        focusedCell = selectionCellCoords(view)
        if (selTable && selTable !== activeTable) {
          activateTable(selTable)
        } else {
          repositionDots(true)
        }
      } else {
        hideAll()
      }
    }, HIDE_DELAY)
  }

  function cancelHide() {
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
  }

  function createPersistentDot(type: "row" | "column", dir: "before" | "after"): HTMLDivElement {
    const dot = document.createElement("div")
    dot.className = "velo-t-insert-dot"
    dot.innerHTML = PLUS_SVG
    dot.dataset.ui = "insert"
    dot.dataset.type = type
    dot.dataset.dir = dir
    dot.style.display = "none"

    dot.addEventListener("mouseenter", () => {
      cancelHide()
      hoveredDot = dot
      if (!activeTable) return
      const target = getEffectiveTarget()
      if (!target) return
      const freshRect = activeTable.getBoundingClientRect()
      if (type === "row") {
        const tr = activeTable.querySelectorAll("tr")[target.row] as HTMLTableRowElement | undefined
        if (!tr) return
        const rowRect = tr.getBoundingClientRect()
        showGuide("row", freshRect, dir === "before" ? rowRect.top : rowRect.bottom)
      } else {
        const firstRow = activeTable.querySelector("tr")
        const cell = firstRow?.querySelectorAll("th, td")[target.col] as HTMLTableCellElement | undefined
        if (!cell) return
        const cellRect = cell.getBoundingClientRect()
        showGuide("column", freshRect, dir === "before" ? cellRect.left : cellRect.right)
      }
    })

    dot.addEventListener("mouseleave", () => {
      hoveredDot = null
      hideGuide()
      scheduleHoverLeave()
    })

    dot.addEventListener("mousedown", (e) => {
      e.preventDefault()
      e.stopPropagation()
      const v = view
      if (!v || !activeTable) return
      const target = getEffectiveTarget()
      if (!target) return
      // 实时从当前活跃 DOM 解析 cellPos，避免打字或结构变更后闭包 pos 过期
      const anchorCell: Element | null = type === "row"
        ? (activeTable.querySelectorAll("tr")[target.row]?.querySelector("th, td") ?? null)
        : (activeTable.querySelector("tr")?.querySelectorAll("th, td")[target.col] ?? null)
      if (!anchorCell) return
      const cellPos = v.posAtDOM(anchorCell, 0)
      if (!v.hasFocus()) v.focus()
      const atCell = cellPos + 1
      v.dispatch(
        v.state.tr.setSelection(TextSelection.create(v.state.doc, atCell))
          .setMeta("addToHistory", false),
      )
      opts.onInsert(cellPos, type, dir)
    })

    return dot
  }

  function createPickHandleEl(ui: "pick-row" | "pick-col", isPrimary: boolean): HTMLDivElement {
    const el = document.createElement("div")
    el.className = `velo-t-pick-handle velo-t-pick-handle-${ui === "pick-row" ? "row" : "col"}`
    el.dataset.ui = ui
    if (!isPrimary) el.dataset.extra = "1"
    el.style.display = "none"

    el.addEventListener("mouseenter", () => cancelHide())
    el.addEventListener("mouseleave", () => scheduleHoverLeave())

    const DRAG_THRESHOLD = 4
    let capturedRange: { ui: "pick-row" | "pick-col"; from: number; to: number } | null = null

    el.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0 || !activeTable) return
      const idx = Number(ui === "pick-row" ? el.dataset.row : el.dataset.col)
      if (!Number.isFinite(idx) || idx < 0) return
      e.preventDefault()
      e.stopPropagation()
      try { (e.target as Element).setPointerCapture(e.pointerId) } catch { /* 忽略 */ }
      if (view && !view.hasFocus()) view.focus()
      el.classList.add("is-dragging")
      pointerDragging = true
      dragStart = {
        ui, index: idx, x: e.clientX, y: e.clientY,
        moved: false, pointerId: e.pointerId, tableDom: activeTable,
      }
      capturedRange = null
      const sel = view?.state.selection
      const inActiveRange = !!activePick && activePick.ui === ui
        && idx >= Math.min(activePick.from, activePick.to)
        && idx <= Math.max(activePick.from, activePick.to)
        && sel instanceof CellSelection
      if (inActiveRange) {
        dragMode = "move"
      } else {
        dragMode = "select"
        dragPickRange = { ui, from: idx, to: idx }
        capturedRange = dragPickRange
      }
      repositionDots(false)
    })

    const onPointerMove = (e: PointerEvent) => {
      if (!dragStart || e.pointerId !== dragStart.pointerId || !view) return
      const dx = e.clientX - dragStart.x
      const dy = e.clientY - dragStart.y
      if (!dragStart.moved) {
        if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
        dragStart.moved = true
        moveBaseX = e.clientX
        moveBaseY = e.clientY
      }
      if (dragMode === "select") {
        const hitIdx = hitRowColIndexAtPoint(dragStart.tableDom, dragStart.ui, e.clientX, e.clientY)
        if (hitIdx !== null) {
          dragPickRange = { ui: dragStart.ui, from: dragStart.index, to: hitIdx }
          capturedRange = dragPickRange
          repositionDots(false)
        }
      } else if (dragMode === "move") {
        const isRow = dragStart.ui === "pick-row"
        const res = maybeCrossAxisMove(dragStart, isRow, e.clientX, e.clientY, moveBaseX, moveBaseY)
        if (res.fired) { moveBaseX = res.baseX; moveBaseY = res.baseY }
      }
    }
    el.addEventListener("pointermove", onPointerMove)

    const onPointerUp = (e: PointerEvent) => {
      if (!dragStart || e.pointerId !== dragStart.pointerId) return
      const start = dragStart
      const mode = dragMode
      const hadRange = !!capturedRange
      const moved = start.moved
      pointerDragging = false
      clearDragState()
      if (!view) return
      if (mode === "select") {
        if (!moved) {
          setActivePick(start.ui, start.index)
          dispatchPickSelection(view, start.tableDom, start.ui, start.index)
        } else if (hadRange && capturedRange) {
          dispatchPickSelectionRect(view, start.tableDom, capturedRange.ui, capturedRange.from, capturedRange.to)
        }
      }
      repositionDots(false)
    }
    el.addEventListener("pointerup", onPointerUp)
    el.addEventListener("pointercancel", onPointerUp)

    return el
  }

  function ensureElements() {
    const host = view ? findScrollContainer(view.dom) ?? view.dom : document.body
    if (!dotsContainer) {
      dotsContainer = document.createElement("div")
      dotsContainer.className = "velo-t-insert-dots"
      rowBeforeDot = createPersistentDot("row", "before")
      rowAfterDot = createPersistentDot("row", "after")
      colBeforeDot = createPersistentDot("column", "before")
      colAfterDot = createPersistentDot("column", "after")
      activeRowHandle = createPickHandleEl("pick-row", true)
      activeColHandle = createPickHandleEl("pick-col", true)
      dotsContainer.append(
        rowBeforeDot,
        rowAfterDot,
        colBeforeDot,
        colAfterDot,
        activeRowHandle,
        activeColHandle,
      )
      host.appendChild(dotsContainer)
    }
    if (!guideEl) {
      guideEl = document.createElement("div")
      guideEl.className = "velo-t-insert-guide"
      host.appendChild(guideEl)
    }
  }

  function clearExtraHandles() {
    for (const el of extraHandles) el.remove()
    extraHandles = []
  }

  function getHostOffset(): { ox: number; oy: number } {
    if (!view) return { ox: 0, oy: 0 }
    const host = findScrollContainer(view.dom) ?? view.dom
    const r = host.getBoundingClientRect()
    return { ox: r.left - host.scrollLeft, oy: r.top - host.scrollTop }
  }

  function getWrapperClipX(): { clipLeft: number; clipRight: number } {
    if (!activeTable) return { clipLeft: -Infinity, clipRight: Infinity }
    const wrapper = activeTable.parentElement
    if (!wrapper) return { clipLeft: -Infinity, clipRight: Infinity }
    const r = wrapper.getBoundingClientRect()
    return { clipLeft: r.left, clipRight: r.right }
  }

  function unobserveActiveTable() {
    if (tableResizeObserver && observedTable) {
      tableResizeObserver.unobserve(observedTable)
      observedTable = null
    }
  }

  function observeActiveTable(table: HTMLTableElement) {
    if (typeof ResizeObserver === "undefined") return
    if (!tableResizeObserver) {
      tableResizeObserver = new ResizeObserver(() => repositionDots(false))
    }
    if (observedTable === table) return
    unobserveActiveTable()
    observedTable = table
    tableResizeObserver.observe(table)
  }

  function scheduleRepositionRaf() {
    if (repositionRaf !== null) return
    repositionRaf = requestAnimationFrame(() => {
      repositionRaf = null
      repositionDots(false)
    })
  }

  function hideAll() {
    cancelHide()
    if (dotsContainer) dotsContainer.classList.remove("velo-t-sliding")
    for (const el of [rowBeforeDot, rowAfterDot, colBeforeDot, colAfterDot, activeRowHandle, activeColHandle]) {
      if (el) el.style.display = "none"
    }
    clearExtraHandles()
    if (guideEl) guideEl.style.display = "none"
    unobserveActiveTable()
    activeTable = null
    hoveredDot = null
    hoveredCell = null
    focusedCell = null
    lastRenderedTarget = null
    activePick = null
  }

  function showGuide(
    type: "row" | "column",
    tableRect: DOMRect,
    pos: number,
  ) {
    if (!guideEl) return
    const { ox, oy } = getHostOffset()
    const dpr = window.devicePixelRatio || 1
    const linePos = Math.round((pos - (type === "column" ? ox : oy)) * dpr) / dpr
    if (type === "column") {
      guideEl.style.display = "block"
      guideEl.style.left = `${linePos}px`
      guideEl.style.top = `${Math.round(tableRect.top - oy)}px`
      guideEl.style.width = "1px"
      guideEl.style.height = `${Math.round(tableRect.bottom - tableRect.top)}px`
    } else {
      guideEl.style.display = "block"
      guideEl.style.top = `${linePos}px`
      const { clipLeft, clipRight } = getWrapperClipX()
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
  }

  function hideGuide() {
    if (guideEl) guideEl.style.display = "none"
  }

  function positionRowHandle(
    el: HTMLDivElement,
    rowIdx: number,
    tr: HTMLTableRowElement,
    clipLeft: number,
    tableRect: DOMRect,
    ox: number,
    oy: number,
  ) {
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

  function positionColHandle(
    el: HTMLDivElement,
    colIdx: number,
    cell: HTMLTableCellElement,
    clipLeft: number,
    clipRight: number,
    ox: number,
    oy: number,
  ) {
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

  function positionDot(
    el: HTMLDivElement,
    x: number,
    y: number,
    visible: boolean,
    ox: number,
    oy: number,
  ) {
    if (!visible) {
      el.style.display = "none"
      return
    }
    const halfDot = DOT_HIT_SIZE / 2
    el.style.left = `${Math.round(x - halfDot - ox)}px`
    el.style.top = `${Math.round(y - halfDot - oy)}px`
    el.style.display = "flex"
  }

  // 重算所有可见圆点与胶囊拾取条的坐标和显隐状态（animate=true 时开启平滑滑动动效）。
  function repositionDots(animate = false) {
    if (!dotsContainer || !activeTable || !activeTable.isConnected) return
    if (!rowBeforeDot || !rowAfterDot || !colBeforeDot || !colAfterDot || !activeRowHandle || !activeColHandle) {
      return
    }

    const rawTarget = getEffectiveTarget()
    const rows = activeTable.querySelectorAll("tr")
    const firstRow = rows[0] as HTMLTableRowElement | undefined
    const headerCells = firstRow ? firstRow.querySelectorAll("th, td") : null
    const rowCount = rows.length
    const colCount = headerCells?.length ?? 0

    // 防越界（如删掉最后一行/列后同步帧）
    const target: CellCoords | null = rawTarget && rowCount > 0 && colCount > 0
      ? {
          row: Math.max(0, Math.min(rawTarget.row, rowCount - 1)),
          col: Math.max(0, Math.min(rawTarget.col, colCount - 1)),
        }
      : null

    // 仅在同表内从一个已显示的单元格切换到另一个单元格且非拖拽态时启用滑动动效
    const shouldSlide = animate
      && !pointerDragging
      && target !== null
      && lastRenderedTarget !== null
      && (target.row !== lastRenderedTarget.row || target.col !== lastRenderedTarget.col)
    dotsContainer.classList.toggle("velo-t-sliding", shouldSlide)

    const { ox, oy } = getHostOffset()
    const { clipLeft, clipRight } = getWrapperClipX()
    const tableRect = activeTable.getBoundingClientRect()

    // 1) 主胶囊拾取条（常驻复用，支持相邻格平滑滑动）
    const activeTr = target ? (rows[target.row] as HTMLTableRowElement | undefined) : undefined
    if (target && activeTr) {
      positionRowHandle(activeRowHandle, target.row, activeTr, clipLeft, tableRect, ox, oy)
    } else {
      activeRowHandle.style.display = "none"
    }

    const activeHeaderCell = target && headerCells
      ? (headerCells[target.col] as HTMLTableCellElement | undefined)
      : undefined
    if (target && activeHeaderCell) {
      positionColHandle(activeColHandle, target.col, activeHeaderCell, clipLeft, clipRight, ox, oy)
    } else {
      activeColHandle.style.display = "none"
    }

    // 2) 选中/拖选区间覆盖到的其余行列胶囊条（不与主胶囊重复）
    // 拖拽中保留正在捕获指针的节点不移除
    const keepExtra = pointerDragging && dragStart
      ? extraHandles.find(el => el.classList.contains("is-dragging")) ?? null
      : null
    for (const el of extraHandles) {
      if (el !== keepExtra) el.remove()
    }
    extraHandles = keepExtra ? [keepExtra] : []

    const activeRowIndices = new Set<number>()
    const activeColIndices = new Set<number>()
    for (const pick of [activePick, dragPickRange]) {
      if (!pick) continue
      const lo = Math.max(0, Math.min(pick.from, pick.to))
      const hi = Math.max(pick.from, pick.to)
      if (pick.ui === "pick-row") {
        for (let r = lo; r <= Math.min(hi, rowCount - 1); r++) {
          if (target?.row !== r) activeRowIndices.add(r)
        }
      } else {
        for (let c = lo; c <= Math.min(hi, colCount - 1); c++) {
          if (target?.col !== c) activeColIndices.add(c)
        }
      }
    }

    for (const r of activeRowIndices) {
      const tr = rows[r] as HTMLTableRowElement | undefined
      if (!tr) continue
      const existing = keepExtra?.dataset.ui === "pick-row" && Number(keepExtra.dataset.row) === r ? keepExtra : null
      const el = existing ?? createPickHandleEl("pick-row", false)
      if (!existing) {
        dotsContainer.appendChild(el)
        extraHandles.push(el)
      }
      positionRowHandle(el, r, tr, clipLeft, tableRect, ox, oy)
    }
    for (const c of activeColIndices) {
      const cell = headerCells?.[c] as HTMLTableCellElement | undefined
      if (!cell) continue
      const existing = keepExtra?.dataset.ui === "pick-col" && Number(keepExtra.dataset.col) === c ? keepExtra : null
      const el = existing ?? createPickHandleEl("pick-col", false)
      if (!existing) {
        dotsContainer.appendChild(el)
        extraHandles.push(el)
      }
      positionColHandle(el, c, cell, clipLeft, clipRight, ox, oy)
    }

    // 3) 4 个常驻共线插入圆点（拖拽拾取条期间隐藏）
    const showDots = !pointerDragging && target !== null
    if (showDots && activeTr) {
      const rowRect = activeTr.getBoundingClientRect()
      const rowVis = tableRect.right >= clipLeft - 2
      const dotX = clipLeft - TRACK_OFFSET
      positionDot(rowBeforeDot, dotX, rowRect.top, rowVis, ox, oy)
      positionDot(rowAfterDot, dotX, rowRect.bottom, rowVis, ox, oy)
      if (hoveredDot === rowBeforeDot && rowVis) showGuide("row", tableRect, rowRect.top)
      if (hoveredDot === rowAfterDot && rowVis) showGuide("row", tableRect, rowRect.bottom)
    } else {
      rowBeforeDot.style.display = "none"
      rowAfterDot.style.display = "none"
    }

    if (showDots && activeHeaderCell) {
      const cellRect = activeHeaderCell.getBoundingClientRect()
      const dotY = cellRect.top - TRACK_OFFSET
      const leftVis = cellRect.left >= clipLeft - 2 && cellRect.left <= clipRight + 2
      const rightVis = cellRect.right >= clipLeft - 2 && cellRect.right <= clipRight + 2
      positionDot(colBeforeDot, cellRect.left, dotY, leftVis, ox, oy)
      positionDot(colAfterDot, cellRect.right, dotY, rightVis, ox, oy)
      if (hoveredDot === colBeforeDot && leftVis) showGuide("column", tableRect, cellRect.left)
      if (hoveredDot === colAfterDot && rightVis) showGuide("column", tableRect, cellRect.right)
    } else {
      colBeforeDot.style.display = "none"
      colAfterDot.style.display = "none"
    }

    lastRenderedTarget = target
  }

  function maybeCrossAxisMove(
    start: { ui: "pick-row" | "pick-col"; index: number; tableDom: HTMLTableElement },
    isRow: boolean,
    curX: number,
    curY: number,
    baseX: number,
    baseY: number,
  ): { fired: boolean; baseX: number; baseY: number } {
    const v = view
    if (!v) return { fired: false, baseX, baseY }
    const sel = v.state.selection
    if (!(sel instanceof CellSelection)) return { fired: false, baseX, baseY }
    const span = neighborSpanPx(start.tableDom, start.index, isRow)
    const threshold = Math.max(8, span / 2)
    const fromBase = isRow ? (curY - baseY) : (curX - baseX)
    if (Math.abs(fromBase) < threshold) return { fired: false, baseX, baseY }
    const dir = fromBase > 0 ? 1 : -1
    const wrapper = start.tableDom.parentElement
    const savedWrapperScrollLeft = wrapper ? wrapper.scrollLeft : 0
    const editorScroll = v ? findScrollContainer(v.dom) : null
    const savedEditorScrollTop = editorScroll ? editorScroll.scrollTop : 0
    const moved = dispatchMove(start.ui, dir)
    if (moved) {
      if (wrapper) wrapper.scrollLeft = savedWrapperScrollLeft
      if (editorScroll) editorScroll.scrollTop = savedEditorScrollTop
      if (activePick && activePick.ui === start.ui) {
        const lo = Math.min(activePick.from, activePick.to)
        const hi = Math.max(activePick.from, activePick.to)
        activePick = { ui: activePick.ui, from: lo + dir, to: hi + dir }
      }
      start.index += dir
      if (pointerDragging) realignHandlesAfterMove()
    }
    return { fired: moved, baseX: curX, baseY: curY }
  }

  function neighborSpanPx(table: HTMLTableElement | null, index: number, isRow: boolean): number {
    if (!table) return isRow ? 24 : 60
    if (isRow) {
      const rows = table.querySelectorAll("tr")
      const cur = rows[index]
      const next = rows[index + 1]
      if (cur && next) {
        const span = (next as HTMLTableRowElement).getBoundingClientRect().top - (cur as HTMLTableRowElement).getBoundingClientRect().top
        if (span > 0) return span
      }
      return Math.max(24, (cur?.getBoundingClientRect().height ?? 24))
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

  function dispatchPickSelection(v: EditorView, tableDom: HTMLTableElement, ui: "pick-row" | "pick-col", index: number) {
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
    v.dispatch(
      v.state.tr.setSelection(sel).setMeta("addToHistory", false),
    )
  }

  function setActivePick(ui: "pick-row" | "pick-col", index: number) {
    activePick = { ui, from: index, to: index }
  }

  function clearActivePick() {
    if (!activePick) return
    activePick = null
  }

  function dispatchPickSelectionRect(v: EditorView, tableDom: HTMLTableElement, ui: "pick-row" | "pick-col", from: number, to: number) {
    const meta = tableMetaFromDom(v, tableDom)
    if (!meta) return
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
    if (anchorPos < 0 || headPos < 0) return
    const sel = new CellSelection(v.state.doc.resolve(anchorPos), v.state.doc.resolve(headPos))
    v.dispatch(v.state.tr.setSelection(sel).setMeta("addToHistory", false))
    activePick = { ui, from: lo, to: hi }
    dragPickRange = null
  }

  function dispatchMove(ui: "pick-row" | "pick-col", direction: number): boolean {
    const v = view
    if (!v) return false
    const sel = v.state.selection
    if (!(sel instanceof CellSelection)) return false
    if (ui === "pick-row") return cmdMoveRow(direction)(v.state, v.dispatch, v)
    return cmdMoveColumn(direction)(v.state, v.dispatch, v)
  }

  function realignHandlesAfterMove() {
    const v = view
    if (!v || !dragStart) return
    const newTable = selectionInTableDom(v) ?? activeTable
    if (!newTable) return
    activeTable = newTable
    bindScrollListeners(newTable)
    observeActiveTable(newTable)
    focusedCell = selectionCellCoords(v)
    repositionDots(false)
    dragStart.tableDom = newTable
  }

  let pointerDragging = false
  function clearDragState() {
    if (dotsContainer) {
      dotsContainer.querySelectorAll(".velo-t-pick-handle.is-dragging").forEach((el) => el.classList.remove("is-dragging"))
    }
    dragPickRange = null
    dragStart = null
    dragMode = null
  }

  function activateTable(tableDom: HTMLTableElement) {
    ensureElements()
    hoveredDot = null
    hideGuide()
    const isNewTable = tableDom !== activeTable
    activeTable = tableDom
    if (isNewTable) lastRenderedTarget = null
    bindScrollListeners(tableDom)
    observeActiveTable(tableDom)
    repositionDots(false)
  }

  function onMouseMove(event: MouseEvent) {
    const v = view
    if (!v) return
    if (!v.editable) {
      hideAll()
      return
    }

    const cellDom = findCellDom(v, event.target as Node)
    if (!cellDom) {
      scheduleHoverLeave()
      return
    }

    const tableDom = findTableDom(cellDom)
    if (!tableDom) return
    const coords = findCellCoordsDom(tableDom, cellDom)
    if (!coords) return

    cancelHide()

    if (tableDom !== activeTable) {
      hoveredCell = coords
      focusedCell = selectionInTableDom(v) === tableDom ? selectionCellCoords(v) : null
      activePick = null
      activateTable(tableDom)
      return
    }

    if (hoveredCell?.row !== coords.row || hoveredCell?.col !== coords.col) {
      hoveredCell = coords
      repositionDots(true)
    }
  }

  function bindScrollListeners(table: HTMLTableElement) {
    if (wrapperScrollHandler && wrapperScrollEl) {
      wrapperScrollEl.removeEventListener("scroll", wrapperScrollHandler)
      window.removeEventListener("scroll", wrapperScrollHandler)
      wrapperScrollEl = null
      wrapperScrollHandler = null
    }
    const wrapper = findScrollContainer(table)
    if (wrapper instanceof HTMLElement) {
      wrapperScrollEl = wrapper
      wrapperScrollHandler = () => repositionDots(false)
      wrapper.addEventListener("scroll", wrapperScrollHandler, { passive: true })
    } else {
      wrapperScrollEl = null
      wrapperScrollHandler = () => repositionDots(false)
    }
    window.addEventListener("scroll", wrapperScrollHandler, { passive: true })
  }

  function destroy() {
    if (scrollHandler) {
      window.removeEventListener("scroll", scrollHandler, true)
      scrollHandler = null
    }
    if (wrapperScrollHandler && wrapperScrollEl) {
      wrapperScrollEl.removeEventListener("scroll", wrapperScrollHandler)
      window.removeEventListener("scroll", wrapperScrollHandler)
      wrapperScrollEl = null
      wrapperScrollHandler = null
    } else if (wrapperScrollHandler) {
      window.removeEventListener("scroll", wrapperScrollHandler)
      wrapperScrollHandler = null
    }
    if (resizeObserver) {
      resizeObserver.disconnect()
      resizeObserver = null
    }
    if (tableResizeObserver) {
      tableResizeObserver.disconnect()
      tableResizeObserver = null
      observedTable = null
    }
    if (tableLayoutHandler && view) {
      view.dom.removeEventListener("velo:table-layout-change", tableLayoutHandler)
      tableLayoutHandler = null
    }
    if (resizeHandler) {
      window.removeEventListener("resize", resizeHandler)
      resizeHandler = null
    }
    if (fontSizeHandler) {
      window.removeEventListener("velo:font-size-change", fontSizeHandler)
      fontSizeHandler = null
    }
    if (repositionRaf !== null) {
      cancelAnimationFrame(repositionRaf)
      repositionRaf = null
    }
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    clearExtraHandles()
    if (dotsContainer) { dotsContainer.remove(); dotsContainer = null }
    if (guideEl) { guideEl.remove(); guideEl = null }
    rowBeforeDot = null
    rowAfterDot = null
    colBeforeDot = null
    colAfterDot = null
    activeRowHandle = null
    activeColHandle = null
    activeTable = null
    hoveredCell = null
    focusedCell = null
    lastRenderedTarget = null
  }

  return new Plugin({
    key: tableInsertHandleKey,
    view(editorView: EditorView) {
      view = editorView
      scrollHandler = (e: Event) => {
        if (pointerDragging) return
        if (wrapperScrollEl && e.target === wrapperScrollEl) return
        hideAll()
      }
      window.addEventListener("scroll", scrollHandler, true)

      resizeHandler = () => repositionDots(false)
      window.addEventListener("resize", resizeHandler, { passive: true })

      fontSizeHandler = () => scheduleRepositionRaf()
      window.addEventListener("velo:font-size-change", fontSizeHandler)

      // AutoWidthTableView 在 rAF 锁定新列宽后派发此事件：实时对齐圆点与胶囊拾取条。
      tableLayoutHandler = (e: Event) => {
        if (activeTable && e.target === activeTable) {
          repositionDots(false)
        }
      }
      editorView.dom.addEventListener("velo:table-layout-change", tableLayoutHandler)

      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => repositionDots(false))
        resizeObserver.observe(editorView.dom)
        const editorScrollContainer = findScrollContainer(editorView.dom)
        if (editorScrollContainer && editorScrollContainer !== editorView.dom) {
          resizeObserver.observe(editorScrollContainer)
        }
      }

      return {
        update(v: EditorView, prevState: EditorState) {
          if (!v.editable) {
            hideAll()
            return
          }

          if (prevState.doc !== v.state.doc) {
            if (!pointerDragging) {
              if (selectionInTableNode(v)) {
                cancelHide()
                const tableDom = selectionInTableDom(v) ?? (activeTable?.isConnected ? activeTable : null)
                focusedCell = selectionCellCoords(v)
                hoveredCell = null
                if (!(v.state.selection instanceof CellSelection)) {
                  activePick = null
                }
                if (tableDom) {
                  activateTable(tableDom)
                  scheduleRepositionRaf()
                }
              } else {
                hideAll()
              }
            }
            return
          }

          if (prevState.selection !== v.state.selection) {
            if (!selectionInTableNode(v)) {
              focusedCell = null
              if (!hoveredCell) {
                hideAll()
              } else {
                repositionDots(false)
              }
              return
            }
            const tableDom = selectionInTableDom(v)
            focusedCell = selectionCellCoords(v)
            hoveredCell = null
            if (tableDom) {
              cancelHide()
              if (tableDom !== activeTable) {
                activePick = null
                activateTable(tableDom)
              } else {
                repositionDots(true)
              }
            }
          }
        },
        destroy() {
          destroy()
          view = null
        },
      }
    },
    props: {
      handleDOMEvents: {
        mousemove(_v, event) {
          onMouseMove(event as MouseEvent)
          return false
        },
        mousedown() {
          if (activePick) {
            clearActivePick()
            repositionDots(false)
          }
          return false
        },
        mouseleave() {
          scheduleHoverLeave()
          return false
        },
      },
    },
  })
}
