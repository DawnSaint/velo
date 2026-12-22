// 表格行列插入圆点与胶囊拾取条插件入口。
// 按职责拆分为 ./tableHandle/{tableHandleDom,tableHandlePosition}，此处装配状态机与 ProseMirror Plugin。

import { Plugin, PluginKey, TextSelection } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import type { EditorState } from "prosemirror-state"
import { CellSelection } from "prosemirror-tables"
import { cmdMoveRow, cmdMoveColumn } from "../editor/shortcuts/commands/tableCommands"
import {
  type CellCoords,
  type DragStartInfo,
  type PickRange,
  HIDE_DELAY,
  PLUS_SVG,
  TRACK_OFFSET,
  dispatchPickSelection,
  dispatchPickSelectionRect,
  findCellCoordsDom,
  findCellDom,
  findScrollContainer,
  findTableDom,
  hitRowColIndexAtPoint,
  neighborSpanPx,
  selectionCellCoords,
  selectionInTableDom,
  selectionInTableNode,
} from "./tableHandle/tableHandleDom"
import {
  positionColHandle,
  positionDot,
  positionRowHandle,
  updateGuideEl,
} from "./tableHandle/tableHandlePosition"

export interface TableInsertHandleOptions {
  onInsert: (cellPos: number, type: "row" | "column", dir: "before" | "after") => void
}

const tableInsertHandleKey = new PluginKey("tableInsertHandle")

export function createTableInsertHandlePlugin(opts: TableInsertHandleOptions): Plugin {
  let view: EditorView | null = null
  let dotsContainer: HTMLDivElement | null = null
  let guideEl: HTMLDivElement | null = null

  let rowBeforeDot: HTMLDivElement | null = null
  let rowAfterDot: HTMLDivElement | null = null
  let colBeforeDot: HTMLDivElement | null = null
  let colAfterDot: HTMLDivElement | null = null
  let activeRowHandle: HTMLDivElement | null = null
  let activeColHandle: HTMLDivElement | null = null
  let extraHandles: HTMLDivElement[] = []

  let activeTable: HTMLTableElement | null = null
  let hoveredDot: HTMLDivElement | null = null
  let hoveredCell: CellCoords | null = null
  let focusedCell: CellCoords | null = null
  let lastRenderedTarget: CellCoords | null = null
  let activePick: PickRange | null = null
  let dragPickRange: PickRange | null = null
  let dragStart: DragStartInfo | null = null
  let dragMode: "select" | "move" | null = null
  let moveBaseX = 0
  let moveBaseY = 0
  let pointerDragging = false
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

  function showGuide(type: "row" | "column", tableRect: DOMRect, pos: number) {
    if (!guideEl) return
    const { ox, oy } = getHostOffset()
    const { clipLeft, clipRight } = getWrapperClipX()
    updateGuideEl(guideEl, type, tableRect, pos, ox, oy, clipLeft, clipRight)
  }

  function hideGuide() {
    if (guideEl) guideEl.style.display = "none"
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
      const anchorCell: Element | null = type === "row"
        ? (activeTable.querySelectorAll("tr")[target.row]?.querySelector("th, td") ?? null)
        : (activeTable.querySelector("tr")?.querySelectorAll("th, td")[target.col] ?? null)
      if (!anchorCell) return
      const cellPos = v.posAtDOM(anchorCell, 0)
      if (!v.hasFocus()) v.focus()
      v.dispatch(
        v.state.tr.setSelection(TextSelection.create(v.state.doc, cellPos + 1))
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
    let capturedRange: PickRange | null = null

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

    el.addEventListener("pointermove", (e: PointerEvent) => {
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
    })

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
          activePick = { ui: start.ui, from: start.index, to: start.index }
          dispatchPickSelection(view, start.tableDom, start.ui, start.index)
        } else if (hadRange && capturedRange) {
          const picked = dispatchPickSelectionRect(view, start.tableDom, capturedRange.ui, capturedRange.from, capturedRange.to)
          if (picked) {
            activePick = picked
            dragPickRange = null
          }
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

    const target: CellCoords | null = rawTarget && rowCount > 0 && colCount > 0
      ? {
          row: Math.max(0, Math.min(rawTarget.row, rowCount - 1)),
          col: Math.max(0, Math.min(rawTarget.col, colCount - 1)),
        }
      : null

    const shouldSlide = animate
      && !pointerDragging
      && target !== null
      && lastRenderedTarget !== null
      && (target.row !== lastRenderedTarget.row || target.col !== lastRenderedTarget.col)
    dotsContainer.classList.toggle("velo-t-sliding", shouldSlide)

    const { ox, oy } = getHostOffset()
    const { clipLeft, clipRight } = getWrapperClipX()
    const tableRect = activeTable.getBoundingClientRect()

    const activeTr = target ? (rows[target.row] as HTMLTableRowElement | undefined) : undefined
    if (target && activeTr) {
      positionRowHandle(activeRowHandle, target.row, activeTr, clipLeft, tableRect, ox, oy, activePick, dragPickRange)
    } else {
      activeRowHandle.style.display = "none"
    }

    const activeHeaderCell = target && headerCells
      ? (headerCells[target.col] as HTMLTableCellElement | undefined)
      : undefined
    if (target && activeHeaderCell) {
      positionColHandle(activeColHandle, target.col, activeHeaderCell, clipLeft, clipRight, ox, oy, activePick, dragPickRange)
    } else {
      activeColHandle.style.display = "none"
    }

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
      positionRowHandle(el, r, tr, clipLeft, tableRect, ox, oy, activePick, dragPickRange)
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
      positionColHandle(el, c, cell, clipLeft, clipRight, ox, oy, activePick, dragPickRange)
    }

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
    if (scrollHandler) { window.removeEventListener("scroll", scrollHandler, true); scrollHandler = null }
    if (wrapperScrollHandler && wrapperScrollEl) {
      wrapperScrollEl.removeEventListener("scroll", wrapperScrollHandler)
      window.removeEventListener("scroll", wrapperScrollHandler)
      wrapperScrollEl = null
      wrapperScrollHandler = null
    } else if (wrapperScrollHandler) {
      window.removeEventListener("scroll", wrapperScrollHandler)
      wrapperScrollHandler = null
    }
    if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null }
    if (tableResizeObserver) { tableResizeObserver.disconnect(); tableResizeObserver = null; observedTable = null }
    if (tableLayoutHandler && view) {
      view.dom.removeEventListener("velo:table-layout-change", tableLayoutHandler)
      tableLayoutHandler = null
    }
    if (resizeHandler) { window.removeEventListener("resize", resizeHandler); resizeHandler = null }
    if (fontSizeHandler) { window.removeEventListener("velo:font-size-change", fontSizeHandler); fontSizeHandler = null }
    if (repositionRaf !== null) { cancelAnimationFrame(repositionRaf); repositionRaf = null }
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
    clearExtraHandles()
    if (dotsContainer) { dotsContainer.remove(); dotsContainer = null }
    if (guideEl) { guideEl.remove(); guideEl = null }
    rowBeforeDot = null; rowAfterDot = null; colBeforeDot = null; colAfterDot = null
    activeRowHandle = null; activeColHandle = null
    activeTable = null; hoveredCell = null; focusedCell = null; lastRenderedTarget = null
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
      tableLayoutHandler = (e: Event) => {
        if (activeTable && e.target === activeTable) repositionDots(false)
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
          if (!v.editable) { hideAll(); return }
          if (prevState.doc !== v.state.doc) {
            if (!pointerDragging) {
              if (selectionInTableNode(v)) {
                cancelHide()
                const tableDom = selectionInTableDom(v) ?? (activeTable?.isConnected ? activeTable : null)
                focusedCell = selectionCellCoords(v)
                hoveredCell = null
                if (!(v.state.selection instanceof CellSelection)) activePick = null
                if (tableDom) { activateTable(tableDom); scheduleRepositionRaf() }
              } else {
                hideAll()
              }
            }
            return
          }
          if (prevState.selection !== v.state.selection) {
            if (!selectionInTableNode(v)) {
              focusedCell = null
              if (!hoveredCell) hideAll()
              else repositionDots(false)
              return
            }
            const tableDom = selectionInTableDom(v)
            focusedCell = selectionCellCoords(v)
            hoveredCell = null
            if (tableDom) {
              cancelHide()
              if (tableDom !== activeTable) { activePick = null; activateTable(tableDom) }
              else repositionDots(true)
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
        mousemove(_v, event) { onMouseMove(event as MouseEvent); return false },
        mousedown() {
          if (activePick) { activePick = null; repositionDots(false) }
          return false
        },
        mouseleave() { scheduleHoverLeave(); return false },
      },
    },
  })
}
