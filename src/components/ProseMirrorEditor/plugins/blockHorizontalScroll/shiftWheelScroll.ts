// 方案 B：Shift + 滚轮在可横向滚动的块级容器（表格 / 代码块 / Front Matter）内原地横向滚动。
// 不干扰触控板原生双指横向滑动（无 shiftKey）及 Ctrl/Cmd + 滚轮缩放。

import { findHorizontalScrollBlock } from './scrollTargets'

const LINE_HEIGHT_PX = 24

function normalizeWheelDelta(raw: number, deltaMode: number, pageWidth: number): number {
  if (deltaMode === 1) return raw * LINE_HEIGHT_PX
  if (deltaMode === 2) return raw * Math.max(pageWidth, 100)
  return raw
}

export function attachShiftWheelScroll(viewDom: HTMLElement): () => void {
  const onWheel = (e: WheelEvent) => {
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
    const block = findHorizontalScrollBlock(viewDom, e.target)
    if (!block) return

    const dx = normalizeWheelDelta(e.deltaX, e.deltaMode, block.clientWidth)
    const dy = normalizeWheelDelta(e.deltaY, e.deltaMode, block.clientWidth)
    // Windows / macOS 部分驱动会在按住 Shift 时提前把 deltaY 映射进 deltaX，取幅值主轴避免双倍或漏滚。
    const delta = Math.abs(dy) >= Math.abs(dx) ? dy : dx
    if (delta === 0) return

    e.preventDefault()
    const maxScroll = Math.max(0, block.scrollWidth - block.clientWidth)
    block.scrollLeft = Math.min(maxScroll, Math.max(0, block.scrollLeft + delta))
  }

  viewDom.addEventListener('wheel', onWheel, { passive: false })
  return () => {
    viewDom.removeEventListener('wheel', onWheel)
  }
}
