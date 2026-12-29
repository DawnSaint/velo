// 拖选边缘自动横滚 —— 统一覆盖 code_block、frontmatter 与宽表格。
//
// ProseMirror 的 MouseDown 对左键拖选调用 preventDefault 禁用了浏览器原生边缘滚屏，
// 且指针拖出居中版心右缘后 view.posAtCoords 直接返回 null 导致选区冻结。
// 本模块在左键拖选进入或越出横向溢出块的左右边缘热区时，以 rAF 持续推进 scrollLeft，
// 并将采样坐标钳制在可视内容区内同步推进 TextSelection / CellSelection。

import { TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { CellSelection, cellAround, tableEditingKey } from 'prosemirror-tables'
import { findScrollAncestor } from '../../composables/scrollUtils'
import { tableColumnResizePluginKey } from '../tableColumnResize'
import { findHorizontalScrollBlock, getCodeGutterInsets } from './scrollTargets'

const DRAG_THRESHOLD_PX = 8
const EDGE_ZONE_PX = 28
const VERTICAL_TOLERANCE_PX = 16
const MIN_SPEED_PX = 4
const MAX_SPEED_PX = 26
const MAX_DEPTH_PX = 140
const FRAME_MS = 1000 / 60

const activeDragViews = new WeakSet<EditorView>()

/** 供 useProseMirror.handleScrollToSelection 协调：本模块正在接管块内横向拖选滚屏。 */
export function isHorizontalDragScrolling(view: EditorView): boolean {
  return activeDragViews.has(view)
}

/** 根据指针与容器左右边界关系计算本帧应推进的 scrollLeft 增量（px）。 */
export function computeDragScrollDelta(
  clientX: number,
  leftEdge: number,
  rightEdge: number,
  scrollLeft: number,
  maxScroll: number,
  dtMs: number,
): number {
  if (maxScroll <= 0) return 0
  const frameScale = Math.min(3, Math.max(0.5, dtMs / FRAME_MS))

  if (clientX > rightEdge - EDGE_ZONE_PX && scrollLeft < maxScroll) {
    const depth = Math.max(0, clientX - (rightEdge - EDGE_ZONE_PX))
    const t = Math.min(1, depth / MAX_DEPTH_PX)
    return (MIN_SPEED_PX + (MAX_SPEED_PX - MIN_SPEED_PX) * t) * frameScale
  }

  if (clientX < leftEdge + EDGE_ZONE_PX && scrollLeft > 0) {
    const depth = Math.max(0, leftEdge + EDGE_ZONE_PX - clientX)
    const t = Math.min(1, depth / MAX_DEPTH_PX)
    return -(MIN_SPEED_PX + (MAX_SPEED_PX - MIN_SPEED_PX) * t) * frameScale
  }

  return 0
}

interface DragSession {
  block: HTMLElement
  kind: 'text' | 'table'
  startX: number
  startY: number
  lastX: number
  lastY: number
  dragging: boolean
  textAnchor: number | null
  textBounds: { start: number; end: number } | null
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function extendSelectionAtClampedCoords(
  view: EditorView,
  session: DragSession,
  rect: DOMRect,
  leftEdge: number,
): void {
  const scrollHost = findScrollAncestor(view.dom)
  const vpRect = scrollHost?.getBoundingClientRect()
  const topBound = vpRect ? Math.max(rect.top + 2, vpRect.top + 2) : rect.top + 2
  const bottomBound = vpRect ? Math.min(rect.bottom - 2, vpRect.bottom - 2) : rect.bottom - 2
  if (bottomBound < topBound) return

  const rightEdge = rect.right
  if (rightEdge - leftEdge <= 4) return

  const sampleX = clamp(session.lastX, leftEdge + 2, rightEdge - 2)
  const sampleY = clamp(session.lastY, topBound, bottomBound)

  let hit: { pos: number; inside: number } | null
  try {
    hit = view.posAtCoords({ left: sampleX, top: sampleY })
  } catch {
    return
  }
  if (!hit) return

  const { state } = view
  const { doc, selection } = state

  if (session.kind === 'text') {
    const anchor = session.textAnchor != null
      ? clamp(session.textAnchor, 0, doc.content.size)
      : selection.anchor
    let head = clamp(hit.pos, 0, doc.content.size)
    if (session.textBounds) {
      const start = clamp(session.textBounds.start, 0, doc.content.size)
      const end = clamp(session.textBounds.end, start, doc.content.size)
      head = clamp(head, start, end)
    }
    const nextSel = TextSelection.create(doc, anchor, head)
    if (!nextSel.eq(selection)) {
      view.dispatch(state.tr.setSelection(nextSel).setMeta('pointer', true))
    }
    return
  }

  // 宽表格：同行/同格内保持 TextSelection，跨单元格自动升级/推进 CellSelection。
  const $anchorCell = selection instanceof CellSelection
    ? selection.$anchorCell
    : cellAround(doc.resolve(selection.anchor))
  const $headCell = (hit.inside >= 0 ? cellAround(doc.resolve(hit.inside)) : null)
    ?? cellAround(doc.resolve(hit.pos))

  if (!$anchorCell || !$headCell) return
  if ($anchorCell.node(-1) !== $headCell.node(-1)) return

  const nextSel = $anchorCell.pos === $headCell.pos && !(selection instanceof CellSelection)
    ? TextSelection.create(doc, selection.anchor, clamp(hit.pos, $anchorCell.start(), $anchorCell.end()))
    : new CellSelection($anchorCell, $headCell)

  if (!nextSel.eq(selection)) {
    const tr = state.tr.setSelection(nextSel).setMeta('pointer', true)
    // 快速甩拖越出表格右缘时 tableEditing 可能尚未记录锚点格；同步写入锚点避免拖回表内时跳变。
    if (nextSel instanceof CellSelection && tableEditingKey.getState(state) == null) {
      tr.setMeta(tableEditingKey, $anchorCell.pos)
    }
    view.dispatch(tr)
  }
}

export function attachDragAutoScroll(view: EditorView): () => void {
  const doc = view.dom.ownerDocument
  const win = doc.defaultView ?? window

  let session: DragSession | null = null
  let rafId: number | null = null
  let lastTickTime = 0

  const stopRaf = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    activeDragViews.delete(view)
  }

  const endSession = () => {
    stopRaf()
    if (!session) return
    session = null
    doc.removeEventListener('mousemove', onMouseMove, true)
    doc.removeEventListener('mouseup', endSession)
    doc.removeEventListener('dragstart', endSession)
    doc.removeEventListener('dragend', endSession)
    win.removeEventListener('blur', endSession)
  }

  const captureTextAnchor = (s: DragSession) => {
    if (s.kind !== 'text' || s.textAnchor !== null) return
    const sel = view.state.selection
    if (!(sel instanceof TextSelection)) return
    const $anchor = sel.$anchor
    s.textAnchor = sel.anchor
    if ($anchor.parent.isTextblock) {
      s.textBounds = { start: $anchor.start(), end: $anchor.end() }
    }
  }

  const tick = (now: number) => {
    rafId = null
    if (!session || view.isDestroyed || !session.block.isConnected) {
      endSession()
      return
    }

    const { block } = session
    const rect = block.getBoundingClientRect()
    if (session.lastY < rect.top - VERTICAL_TOLERANCE_PX || session.lastY > rect.bottom + VERTICAL_TOLERANCE_PX) {
      stopRaf()
      return
    }

    const leftEdge = rect.left + getCodeGutterInsets(block).dragLeftInset
    const rightEdge = rect.right
    const maxScroll = Math.max(0, block.scrollWidth - block.clientWidth)
    const dt = lastTickTime > 0 ? now - lastTickTime : FRAME_MS
    lastTickTime = now

    const delta = computeDragScrollDelta(session.lastX, leftEdge, rightEdge, block.scrollLeft, maxScroll, dt)
    if (delta === 0) {
      stopRaf()
      return
    }

    const nextScroll = clamp(block.scrollLeft + delta, 0, maxScroll)
    if (nextScroll !== block.scrollLeft) {
      block.scrollLeft = nextScroll
    }

    captureTextAnchor(session)
    extendSelectionAtClampedCoords(view, session, rect, leftEdge)

    rafId = requestAnimationFrame(tick)
  }

  const ensureRaf = () => {
    if (rafId !== null) return
    activeDragViews.add(view)
    lastTickTime = performance.now()
    rafId = requestAnimationFrame(tick)
  }

  const onMouseMove = (event: MouseEvent) => {
    if (!session) return
    if (event.buttons === 0) {
      endSession()
      return
    }
    session.lastX = event.clientX
    session.lastY = event.clientY

    if (!session.dragging) {
      if (
        Math.abs(event.clientX - session.startX) <= DRAG_THRESHOLD_PX
        && Math.abs(event.clientY - session.startY) <= DRAG_THRESHOLD_PX
      ) {
        return
      }
      session.dragging = true
      captureTextAnchor(session)
    }

    const { block } = session
    if (!block.isConnected) {
      endSession()
      return
    }

    const rect = block.getBoundingClientRect()
    if (session.lastY < rect.top - VERTICAL_TOLERANCE_PX || session.lastY > rect.bottom + VERTICAL_TOLERANCE_PX) {
      stopRaf()
      return
    }

    const leftEdge = rect.left + getCodeGutterInsets(block).dragLeftInset
    const rightEdge = rect.right
    const maxScroll = Math.max(0, block.scrollWidth - block.clientWidth)
    const delta = computeDragScrollDelta(session.lastX, leftEdge, rightEdge, block.scrollLeft, maxScroll, FRAME_MS)

    if (delta !== 0) {
      ensureRaf()
      return
    }

    stopRaf()
    // 滚到底后指针仍停在块左右外侧且纵向移动时，PM 的 posAtCoords 会返 null；
    // 在此按钳制坐标补齐选区推进，保持与原生编辑器一致的跨行拖选体验。
    if (session.lastX > rightEdge || session.lastX < leftEdge) {
      extendSelectionAtClampedCoords(view, session, rect, leftEdge)
    }
  }

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    const resizeState = tableColumnResizePluginKey.getState(view.state)
    if (resizeState && (resizeState.dragging != null || resizeState.activeHandle > -1)) return

    const block = findHorizontalScrollBlock(view.dom, event.target)
    if (!block) return

    endSession()
    session = {
      block,
      kind: block.classList.contains('tableWrapper') ? 'table' : 'text',
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      dragging: false,
      textAnchor: null,
      textBounds: null,
    }

    doc.addEventListener('mousemove', onMouseMove, true)
    doc.addEventListener('mouseup', endSession)
    doc.addEventListener('dragstart', endSession)
    doc.addEventListener('dragend', endSession)
    win.addEventListener('blur', endSession)
  }

  view.dom.addEventListener('mousedown', onMouseDown, true)

  return () => {
    view.dom.removeEventListener('mousedown', onMouseDown, true)
    endSession()
  }
}
