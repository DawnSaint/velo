// 统一浮动横向滚动条 + 视口吸底叠层（方案 A1）。
// 挂在编辑器外层滚动容器上（与 v-velo-scroll 同范式，不污染 ProseMirror DOM 子树），
// 块底在视口内时贴合块底边缘，块底滚出视口下方时平滑吸在编辑区视口底边，并自动避让右下状态胶囊。

import type { EditorView } from 'prosemirror-view'
import { findScrollAncestor } from '../../composables/scrollUtils'
import {
  collectVisibleOverflowBlocks,
  getCodeGutterInsets,
  isHorizontallyScrollable,
} from './scrollTargets'
import { HScrollEdgeFadeLayer, type EdgeFadeSyncItem } from './hScrollEdgeFade'

export const BAR_HEIGHT = 8
const THUMB_MIN_WIDTH = 44
export const TRACK_INSET_X = 8
export const BOTTOM_PIN_GAP = 8
export const TABLE_DOCK_GAP = 2
export const PRE_DOCK_INSET = 3
const MIN_VISIBLE_BLOCK_HEIGHT = 44
export const CAPSULE_GAP = 8
const MIN_TRACK_WIDTH = 56

export interface RectLike {
  top: number
  bottom: number
  left: number
  right: number
}

export interface BarGeometry {
  top: number
  left: number
  width: number
  thumbWidth: number
  thumbOffset: number
  pinned: boolean
}

export interface ComputeBarGeometryParams {
  blockRect: RectLike
  vpRect: RectLike
  isTable: boolean
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
  trackLeftInset: number
  capsuleRect: RectLike | null
}

/** 计算单个溢出块的浮动横向滚动条屏幕坐标与滑块几何；不可见或无溢出时返回 null。 */
export function computeBarGeometry(params: ComputeBarGeometryParams): BarGeometry | null {
  const {
    blockRect,
    vpRect,
    isTable,
    scrollLeft,
    scrollWidth,
    clientWidth,
    trackLeftInset,
    capsuleRect,
  } = params

  if (clientWidth <= 0 || scrollWidth <= clientWidth + 1) return null

  const blockHeight = blockRect.bottom - blockRect.top
  const visibleTop = Math.max(blockRect.top, vpRect.top)
  const visibleBottom = Math.min(blockRect.bottom, vpRect.bottom)
  const visibleHeight = visibleBottom - visibleTop
  if (blockHeight <= 0 || visibleHeight <= 0) return null

  const requiredVisible = blockHeight > MIN_VISIBLE_BLOCK_HEIGHT
    ? MIN_VISIBLE_BLOCK_HEIGHT
    : Math.max(12, blockHeight * 0.5)
  if (visibleHeight < requiredVisible) return null

  const pinnedTop = vpRect.bottom - BAR_HEIGHT - BOTTOM_PIN_GAP
  const dockedTop = isTable
    ? blockRect.bottom + TABLE_DOCK_GAP
    : blockRect.bottom - BAR_HEIGHT - PRE_DOCK_INSET
  const pinned = dockedTop > pinnedTop
  let top = pinned ? pinnedTop : dockedTop

  if (top < vpRect.top || top + BAR_HEIGHT > vpRect.bottom + 1) return null

  const rawLeft = Math.max(blockRect.left + trackLeftInset, vpRect.left) + TRACK_INSET_X
  let rawRight = Math.min(blockRect.right, vpRect.right) - TRACK_INSET_X

  // Island 模式右下角有悬浮 StatusCapsule：窄窗口下水平与纵向重叠时优先裁短轨道右端，
  // 极窄窗口剩余空间不足再整体微抬避让。
  if (
    capsuleRect
    && top + BAR_HEIGHT > capsuleRect.top - 4
    && top < capsuleRect.bottom + 4
    && rawRight > capsuleRect.left - CAPSULE_GAP
  ) {
    const trimmedRight = capsuleRect.left - CAPSULE_GAP
    if (trimmedRight - rawLeft >= MIN_TRACK_WIDTH) {
      rawRight = trimmedRight
    } else {
      top = Math.max(vpRect.top + 4, capsuleRect.top - BAR_HEIGHT - CAPSULE_GAP)
    }
  }

  const trackWidth = rawRight - rawLeft
  if (trackWidth < MIN_TRACK_WIDTH) return null

  const ratio = clientWidth / scrollWidth
  const thumbWidth = Math.min(
    trackWidth,
    Math.max(ratio * trackWidth, Math.min(THUMB_MIN_WIDTH, trackWidth)),
  )
  const maxScroll = Math.max(1, scrollWidth - clientWidth)
  const maxOffset = Math.max(0, trackWidth - thumbWidth)
  const thumbOffset = Math.min(maxOffset, Math.max(0, (scrollLeft / maxScroll) * maxOffset))

  return {
    top,
    left: rawLeft,
    width: trackWidth,
    thumbWidth,
    thumbOffset,
    pinned,
  }
}

interface BarRecord {
  block: HTMLElement
  barEl: HTMLDivElement
  thumbEl: HTMLDivElement
  trackWidth: number
  thumbWidth: number
  onBarMouseDown: (e: MouseEvent) => void
  onBarClick: (e: MouseEvent) => void
}

interface DragState {
  record: BarRecord
  startX: number
  startScrollLeft: number
  maxOffset: number
}

export class HScrollOverlay {
  private readonly view: EditorView
  private readonly scrollHost: HTMLElement
  private readonly edgeFade: HScrollEdgeFadeLayer
  private readonly layerEl: HTMLDivElement
  private readonly bars = new Map<HTMLElement, BarRecord>()
  private drag: DragState | null = null
  private syncRaf: number | null = null
  private ro: ResizeObserver | null = null
  private destroyed = false

  private readonly onHostScroll: () => void
  private readonly onInnerScroll: (e: Event) => void
  private readonly onSchedule: () => void
  private readonly onDragMove: (e: MouseEvent) => void
  private readonly onDragEnd: () => void

  constructor(view: EditorView) {
    this.view = view
    const doc = view.dom.ownerDocument
    const win = doc.defaultView ?? window
    this.scrollHost = findScrollAncestor(view.dom) ?? (view.dom.parentElement as HTMLElement) ?? doc.body

    this.edgeFade = new HScrollEdgeFadeLayer(doc, this.scrollHost)
    this.layerEl = doc.createElement('div')
    this.layerEl.className = 'velo-hscroll-layer'
    this.layerEl.setAttribute('aria-hidden', 'true')
    this.scrollHost.appendChild(this.layerEl)

    this.onHostScroll = () => this.sync()
    this.onInnerScroll = (e: Event) => {
      const target = e.target
      if (target instanceof HTMLElement && target !== this.view.dom) {
        const record = this.bars.get(target)
        const edgeUpdated = this.edgeFade.updateVisibilityOnly(target)
        if (record) {
          this.updateThumbOffsetOnly(record)
          return
        }
        if (edgeUpdated) return
        this.scheduleSync()
      }
    }
    this.onSchedule = () => this.scheduleSync()
    this.onDragMove = (e: MouseEvent) => this.handleDragMove(e)
    this.onDragEnd = () => this.endDrag()

    this.scrollHost.addEventListener('scroll', this.onHostScroll, { passive: true })
    view.dom.addEventListener('scroll', this.onInnerScroll, { passive: true, capture: true })
    view.dom.addEventListener('velo:table-layout-change', this.onSchedule)
    win.addEventListener('resize', this.onSchedule, { passive: true })
    win.addEventListener('velo:font-size-change', this.onSchedule)

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(this.onSchedule)
      this.ro.observe(this.scrollHost)
      this.ro.observe(view.dom)
    }

    this.scheduleSync()
  }

  scheduleSync(): void {
    if (this.destroyed || this.syncRaf !== null) return
    this.syncRaf = requestAnimationFrame(() => {
      this.syncRaf = null
      this.sync()
    })
  }

  private getCapsuleRect(): RectLike | null {
    const doc = this.view.dom.ownerDocument
    const el = doc.querySelector<HTMLElement>('[data-status-capsule]:not([data-testid="zen-status-bar"])')
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return rect
  }

  private isBlockDimmed(block: HTMLElement): boolean {
    const editorRoot = this.view.dom.closest('.velo-editor')
    if (!editorRoot || !editorRoot.classList.contains('focus-mode')) return false
    let top: HTMLElement | null = block
    while (top && top.parentElement && top.parentElement !== this.view.dom) {
      top = top.parentElement
    }
    return !!top && !top.classList.contains('velo-focus-active')
  }

  sync(): void {
    if (this.destroyed || this.view.isDestroyed) return
    const vpRect = this.scrollHost.getBoundingClientRect()
    if (vpRect.width <= 0 || vpRect.height <= 0) {
      this.clearAllBars()
      this.edgeFade.clear()
      return
    }

    const visibleBlocks = collectVisibleOverflowBlocks(this.view.dom, vpRect.top, vpRect.bottom)
    const activeSet = new Set<HTMLElement>(visibleBlocks)
    if (this.drag && this.drag.record.block.isConnected && isHorizontallyScrollable(this.drag.record.block)) {
      activeSet.add(this.drag.record.block)
    }

    // 清理离开视口或不再溢出的块对应的浮条
    for (const [block, record] of this.bars) {
      if (!activeSet.has(block)) {
        this.removeBarRecord(record)
        this.bars.delete(block)
      }
    }

    if (activeSet.size === 0) {
      this.edgeFade.clear()
      return
    }

    // 先集中完成全部几何测量，再统一写边缘渐隐与滚动条样式，避免读写交错触发同步重排
    const capsuleRect = this.getCapsuleRect()
    const snapshots: Array<EdgeFadeSyncItem & {
      scrollLeft: number
      scrollWidth: number
      clientWidth: number
    }> = []
    for (const block of activeSet) {
      snapshots.push({
        block,
        blockRect: block.getBoundingClientRect(),
        isTable: block.classList.contains('tableWrapper'),
        leftInset: getCodeGutterInsets(block).trackLeftInset,
        dimmed: this.isBlockDimmed(block),
        scrollLeft: block.scrollLeft,
        scrollWidth: block.scrollWidth,
        clientWidth: block.clientWidth,
      })
    }

    this.edgeFade.sync(snapshots, vpRect)

    for (const item of snapshots) {
      const { block, blockRect, isTable, leftInset, scrollLeft, scrollWidth, clientWidth } = item
      const geom = computeBarGeometry({
        blockRect,
        vpRect,
        isTable,
        scrollLeft,
        scrollWidth,
        clientWidth,
        trackLeftInset: leftInset,
        capsuleRect,
      })

      const existing = this.bars.get(block)
      if (!geom) {
        if (existing && this.drag?.record !== existing) {
          this.removeBarRecord(existing)
          this.bars.delete(block)
        }
        continue
      }

      const record = existing ?? this.createBarRecord(block)
      record.trackWidth = geom.width
      record.thumbWidth = geom.thumbWidth
      record.barEl.dataset.pinned = String(geom.pinned)
      record.barEl.style.top = `${geom.top}px`
      record.barEl.style.left = `${geom.left}px`
      record.barEl.style.width = `${geom.width}px`
      record.thumbEl.style.width = `${geom.thumbWidth}px`
      record.thumbEl.style.transform = `translateX(${geom.thumbOffset}px)`
    }
  }

  private updateThumbOffsetOnly(record: BarRecord): void {
    const { block, thumbEl, trackWidth, thumbWidth } = record
    const maxScroll = block.scrollWidth - block.clientWidth
    if (maxScroll <= 1) {
      this.scheduleSync()
      return
    }
    const maxOffset = Math.max(0, trackWidth - thumbWidth)
    const offset = Math.min(maxOffset, Math.max(0, (block.scrollLeft / maxScroll) * maxOffset))
    thumbEl.style.transform = `translateX(${offset}px)`
  }

  private createBarRecord(block: HTMLElement): BarRecord {
    const doc = this.view.dom.ownerDocument
    const barEl = doc.createElement('div')
    barEl.className = 'velo-hscroll-bar'
    barEl.dataset.pinned = 'false'

    const thumbEl = doc.createElement('div')
    thumbEl.className = 'velo-hscroll-thumb'
    barEl.appendChild(thumbEl)

    const record: BarRecord = {
      block,
      barEl,
      thumbEl,
      trackWidth: 0,
      thumbWidth: 0,
      onBarMouseDown: (e: MouseEvent) => this.handleBarMouseDown(e, record),
      onBarClick: (e: MouseEvent) => {
        e.stopPropagation()
      },
    }

    barEl.addEventListener('mousedown', record.onBarMouseDown)
    barEl.addEventListener('click', record.onBarClick)
    this.layerEl.appendChild(barEl)
    this.bars.set(block, record)
    return record
  }

  private removeBarRecord(record: BarRecord): void {
    if (this.drag?.record === record) {
      this.endDrag()
    }
    record.barEl.removeEventListener('mousedown', record.onBarMouseDown)
    record.barEl.removeEventListener('click', record.onBarClick)
    record.barEl.remove()
  }

  private clearAllBars(): void {
    for (const record of this.bars.values()) {
      this.removeBarRecord(record)
    }
    this.bars.clear()
  }

  private handleBarMouseDown(e: MouseEvent, record: BarRecord): void {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()

    const { block, barEl, thumbEl, trackWidth, thumbWidth } = record
    const maxScroll = Math.max(0, block.scrollWidth - block.clientWidth)
    const maxOffset = Math.max(0, trackWidth - thumbWidth)
    if (maxScroll <= 0 || maxOffset <= 0) return

    // 点击轨道空白区先将滑块中心跳至点击位置，再顺势进入拖拽态
    if (e.target !== thumbEl) {
      const barRect = barEl.getBoundingClientRect()
      const targetOffset = Math.min(
        maxOffset,
        Math.max(0, e.clientX - barRect.left - thumbWidth / 2),
      )
      block.scrollLeft = (targetOffset / maxOffset) * maxScroll
      this.updateThumbOffsetOnly(record)
      this.edgeFade.updateVisibilityOnly(block)
    }

    this.endDrag()
    this.drag = {
      record,
      startX: e.clientX,
      startScrollLeft: block.scrollLeft,
      maxOffset,
    }
    barEl.classList.add('is-dragging')

    const doc = this.view.dom.ownerDocument
    const win = doc.defaultView ?? window
    doc.addEventListener('mousemove', this.onDragMove)
    doc.addEventListener('mouseup', this.onDragEnd)
    win.addEventListener('blur', this.onDragEnd)
  }

  private handleDragMove(e: MouseEvent): void {
    if (!this.drag) return
    if (e.buttons === 0) {
      this.endDrag()
      return
    }
    const { record, startX, startScrollLeft, maxOffset } = this.drag
    const { block } = record
    const maxScroll = Math.max(0, block.scrollWidth - block.clientWidth)
    if (maxScroll <= 0 || maxOffset <= 0) return
    const deltaX = e.clientX - startX
    const nextScrollLeft = startScrollLeft + (deltaX / maxOffset) * maxScroll
    block.scrollLeft = Math.min(maxScroll, Math.max(0, nextScrollLeft))
    this.updateThumbOffsetOnly(record)
    this.edgeFade.updateVisibilityOnly(block)
  }

  private endDrag(): void {
    if (!this.drag) return
    const { record } = this.drag
    this.drag = null
    record.barEl.classList.remove('is-dragging')
    const doc = this.view.dom.ownerDocument
    const win = doc.defaultView ?? window
    doc.removeEventListener('mousemove', this.onDragMove)
    doc.removeEventListener('mouseup', this.onDragEnd)
    win.removeEventListener('blur', this.onDragEnd)
    this.scheduleSync()
  }

  destroy(): void {
    this.destroyed = true
    this.endDrag()
    if (this.syncRaf !== null) {
      cancelAnimationFrame(this.syncRaf)
      this.syncRaf = null
    }
    const win = this.view.dom.ownerDocument.defaultView ?? window
    this.scrollHost.removeEventListener('scroll', this.onHostScroll)
    this.view.dom.removeEventListener('scroll', this.onInnerScroll, true)
    this.view.dom.removeEventListener('velo:table-layout-change', this.onSchedule)
    win.removeEventListener('resize', this.onSchedule)
    win.removeEventListener('velo:font-size-change', this.onSchedule)
    this.ro?.disconnect()
    this.ro = null
    this.clearAllBars()
    this.edgeFade.destroy()
    this.layerEl.remove()
  }
}
