// 宽块级内容左右边缘视觉提示叠层（配合 HScrollOverlay）：
// - 代码块 / Front Matter（<pre>）：同底色羽化渐隐（开启行号时左缘紧贴分割线右缘，不遮挡行号）；
// - 表格（.tableWrapper）：极淡内阴影 + 边界发丝线（兼容表头灰底、行 hover 与蓝色选中遮罩）。
// 叠层独立置于 z-index: 3，低于代码块悬浮胶囊（z:4）、编辑器上下渐隐 ScrollEdgeFade（z:5）
// 与浮动横向滚动条（z:9），保证纵横边界交汇时由 ScrollEdgeFade 统一柔和收口。

import type { RectLike } from './hScrollOverlay'

export const CODE_FADE_WIDTH = 24
export const TABLE_FADE_WIDTH = 14
export const PRE_CORNER_RADIUS = 8
const EDGE_EPSILON = 1

export interface EdgeStripGeometry {
  left: number
  width: number
  visible: boolean
  topRadius: number
  bottomRadius: number
}

export interface EdgeFadeGeometry {
  top: number
  height: number
  leftEdge: EdgeStripGeometry
  rightEdge: EdgeStripGeometry
}

export interface ComputeEdgeFadeGeometryParams {
  blockRect: RectLike
  vpRect: RectLike
  isTable: boolean
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
  leftInset: number
}

/** 计算单个横向溢出块的左右边缘渐变条几何与显隐状态；不可见或无溢出时返回 null。 */
export function computeEdgeFadeGeometry(params: ComputeEdgeFadeGeometryParams): EdgeFadeGeometry | null {
  const {
    blockRect,
    vpRect,
    isTable,
    scrollLeft,
    scrollWidth,
    clientWidth,
    leftInset,
  } = params

  if (clientWidth <= 0 || scrollWidth <= clientWidth + EDGE_EPSILON) return null

  const visibleTop = Math.max(blockRect.top, vpRect.top)
  const visibleBottom = Math.min(blockRect.bottom, vpRect.bottom)
  const height = visibleBottom - visibleTop
  if (height <= 0) return null

  const visibleLeft = Math.max(blockRect.left + leftInset, vpRect.left)
  const visibleRight = Math.min(blockRect.right, vpRect.right)
  const visibleWidth = visibleRight - visibleLeft
  if (visibleWidth <= 2) return null

  const baseWidth = isTable ? TABLE_FADE_WIDTH : CODE_FADE_WIDTH
  const width = Math.min(baseWidth, Math.max(1, Math.floor(visibleWidth * 0.25)))

  const showLeft = scrollLeft > EDGE_EPSILON
  const showRight = scrollLeft + clientWidth < scrollWidth - EDGE_EPSILON

  const topUnclipped = blockRect.top >= vpRect.top - 0.5
  const bottomUnclipped = blockRect.bottom <= vpRect.bottom + 0.5
  const leftOuterUnclipped = !isTable && leftInset === 0 && blockRect.left >= vpRect.left - 0.5
  const rightOuterUnclipped = !isTable && blockRect.right <= vpRect.right + 0.5

  return {
    top: visibleTop,
    height,
    leftEdge: {
      left: visibleLeft,
      width,
      visible: showLeft,
      topRadius: leftOuterUnclipped && topUnclipped ? PRE_CORNER_RADIUS : 0,
      bottomRadius: leftOuterUnclipped && bottomUnclipped ? PRE_CORNER_RADIUS : 0,
    },
    rightEdge: {
      left: visibleRight - width,
      width,
      visible: showRight,
      topRadius: rightOuterUnclipped && topUnclipped ? PRE_CORNER_RADIUS : 0,
      bottomRadius: rightOuterUnclipped && bottomUnclipped ? PRE_CORNER_RADIUS : 0,
    },
  }
}

export interface EdgeFadeSyncItem {
  block: HTMLElement
  blockRect: RectLike
  isTable: boolean
  leftInset: number
  dimmed: boolean
}

interface EdgeRecord {
  block: HTMLElement
  leftEl: HTMLDivElement
  rightEl: HTMLDivElement
}

function applyEdgeStripStyle(el: HTMLDivElement, top: number, height: number, strip: EdgeStripGeometry, side: 'left' | 'right'): void {
  el.dataset.visible = String(strip.visible)
  el.style.top = `${top}px`
  el.style.left = `${strip.left}px`
  el.style.width = `${strip.width}px`
  el.style.height = `${height}px`
  if (side === 'left') {
    el.style.borderTopLeftRadius = strip.topRadius > 0 ? `${strip.topRadius}px` : '0px'
    el.style.borderBottomLeftRadius = strip.bottomRadius > 0 ? `${strip.bottomRadius}px` : '0px'
  } else {
    el.style.borderTopRightRadius = strip.topRadius > 0 ? `${strip.topRadius}px` : '0px'
    el.style.borderBottomRightRadius = strip.bottomRadius > 0 ? `${strip.bottomRadius}px` : '0px'
  }
}

export class HScrollEdgeFadeLayer {
  private readonly doc: Document
  private readonly layerEl: HTMLDivElement
  private readonly records = new Map<HTMLElement, EdgeRecord>()

  constructor(doc: Document, scrollHost: HTMLElement) {
    this.doc = doc
    this.layerEl = doc.createElement('div')
    this.layerEl.className = 'velo-hscroll-fade-layer'
    this.layerEl.setAttribute('aria-hidden', 'true')
    scrollHost.appendChild(this.layerEl)
  }

  sync(items: readonly EdgeFadeSyncItem[], vpRect: RectLike): void {
    const activeSet = new Set<HTMLElement>()
    for (let i = 0; i < items.length; i++) {
      activeSet.add(items[i].block)
    }

    for (const [block, record] of this.records) {
      if (!activeSet.has(block)) {
        this.removeRecord(record)
        this.records.delete(block)
      }
    }

    for (let i = 0; i < items.length; i++) {
      const { block, blockRect, isTable, leftInset, dimmed } = items[i]
      const geom = computeEdgeFadeGeometry({
        blockRect,
        vpRect,
        isTable,
        scrollLeft: block.scrollLeft,
        scrollWidth: block.scrollWidth,
        clientWidth: block.clientWidth,
        leftInset,
      })

      const existing = this.records.get(block)
      if (!geom) {
        if (existing) {
          this.removeRecord(existing)
          this.records.delete(block)
        }
        continue
      }

      const record = existing ?? this.createRecord(block, isTable)
      const dimmedStr = String(dimmed)
      record.leftEl.dataset.dimmed = dimmedStr
      record.rightEl.dataset.dimmed = dimmedStr
      applyEdgeStripStyle(record.leftEl, geom.top, geom.height, geom.leftEdge, 'left')
      applyEdgeStripStyle(record.rightEl, geom.top, geom.height, geom.rightEdge, 'right')
    }
  }

  /** 横向滚动热路径：仅刷新左右显隐，零额外布局读取。 */
  updateVisibilityOnly(block: HTMLElement): boolean {
    const record = this.records.get(block)
    if (!record) return false
    const maxScroll = block.scrollWidth - block.clientWidth
    if (maxScroll <= EDGE_EPSILON) return false
    record.leftEl.dataset.visible = String(block.scrollLeft > EDGE_EPSILON)
    record.rightEl.dataset.visible = String(block.scrollLeft + block.clientWidth < block.scrollWidth - EDGE_EPSILON)
    return true
  }

  clear(): void {
    for (const record of this.records.values()) {
      this.removeRecord(record)
    }
    this.records.clear()
  }

  destroy(): void {
    this.clear()
    this.layerEl.remove()
  }

  private createRecord(block: HTMLElement, isTable: boolean): EdgeRecord {
    const kind = isTable ? 'table' : 'code'
    const leftEl = this.doc.createElement('div')
    leftEl.className = 'velo-hscroll-edge'
    leftEl.dataset.kind = kind
    leftEl.dataset.side = 'left'
    leftEl.dataset.visible = 'false'
    leftEl.dataset.dimmed = 'false'

    const rightEl = this.doc.createElement('div')
    rightEl.className = 'velo-hscroll-edge'
    rightEl.dataset.kind = kind
    rightEl.dataset.side = 'right'
    rightEl.dataset.visible = 'false'
    rightEl.dataset.dimmed = 'false'

    this.layerEl.appendChild(leftEl)
    this.layerEl.appendChild(rightEl)

    const record: EdgeRecord = { block, leftEl, rightEl }
    this.records.set(block, record)
    return record
  }

  private removeRecord(record: EdgeRecord): void {
    record.leftEl.remove()
    record.rightEl.remove()
  }
}
