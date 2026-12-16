const MAX_TOP_MARGIN = 64
const MAX_BOTTOM_MARGIN = 240
const TOP_RATIO = 0.12
const BOTTOM_RATIO = 0.28

export interface EditorScrollMargins {
  top: number
  bottom: number
}

/**
 * 计算编辑器自动滚屏时的上下舒适区边距（px）。
 *
 * 顶部避让 ScrollEdgeFade（32px）与标题贴边，底部留出约 28% 视口高度（上限 240px），
 * 使连续键入/回车时光标稳定停在视口偏中下位置，不沉底也不遮挡输入法候选框；
 * 上下合计恒 ≤ 40% 视口高，保证至少 60% 区域为不触发滚屏的静止舒适区。
 */
export function computeEditorScrollMargins(viewportHeight: number): EditorScrollMargins {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return { top: 0, bottom: 0 }
  }
  return {
    top: Math.min(MAX_TOP_MARGIN, Math.floor(viewportHeight * TOP_RATIO)),
    bottom: Math.min(MAX_BOTTOM_MARGIN, Math.floor(viewportHeight * BOTTOM_RATIO)),
  }
}
