// 可横向滚动的块级容器识别与几何辅助（表格 .tableWrapper、代码块 / Front Matter <pre>）。

const BLOCK_SCROLL_SELECTOR = '.tableWrapper, pre'

/** 判断元素当前是否处于可横向溢出滚动状态。 */
export function isHorizontallyScrollable(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  if (el.clientWidth <= 0 || el.scrollWidth <= el.clientWidth + 1) return false
  if (el.tagName === 'PRE') {
    if (
      el.dataset.veloWrap === 'true'
      || el.classList.contains('velo-folded')
      || el.dataset.mermaidSource === 'hidden'
    ) {
      return false
    }
  }
  if (typeof getComputedStyle === 'undefined') return true
  const overflowX = getComputedStyle(el).overflowX
  return overflowX === 'auto' || overflowX === 'scroll'
}

/** 从事件目标向上在 viewDom 内查找最近的可横向滚动块级容器。 */
export function findHorizontalScrollBlock(
  viewDom: HTMLElement,
  target: EventTarget | null,
): HTMLElement | null {
  let cur: Node | null = target instanceof Node ? target : null
  if (cur && cur.nodeType !== Node.ELEMENT_NODE) {
    cur = cur.parentElement
  }
  while (cur instanceof HTMLElement && cur !== viewDom) {
    if (isHorizontallyScrollable(cur)) return cur
    cur = cur.parentElement
  }
  return null
}

/**
 * 计算代码块开启行号 gutter 时左侧需退让的像素值：
 * - trackLeftInset：浮动横向滚动条左端退让到行号分割线右缘（与 --velo-code-gutter-gap: 0.75em 对齐）
 * - dragLeftInset：拖选向左自动滚动的左触发线（行号区右侧即代码列起点）
 */
export function getCodeGutterInsets(el: HTMLElement): {
  trackLeftInset: number
  dragLeftInset: number
} {
  if (el.tagName !== 'PRE' || el.dataset.veloGutter !== 'true') {
    return { trackLeftInset: 0, dragLeftInset: 0 }
  }
  if (typeof getComputedStyle === 'undefined') {
    return { trackLeftInset: 0, dragLeftInset: 0 }
  }
  const cs = getComputedStyle(el)
  const paddingLeft = Number.parseFloat(cs.paddingLeft)
  if (!Number.isFinite(paddingLeft) || paddingLeft <= 0) {
    return { trackLeftInset: 0, dragLeftInset: 0 }
  }
  const fontSize = Number.parseFloat(cs.fontSize)
  const dividerGap = Number.isFinite(fontSize) && fontSize > 0 ? fontSize * 0.75 : 0
  return {
    trackLeftInset: Math.max(0, Math.round(paddingLeft - dividerGap)),
    dragLeftInset: Math.max(0, Math.round(paddingLeft)),
  }
}

/**
 * 收集当前与编辑器视口纵向相交且存在横向溢出的块级容器。
 * 先按 bounding rect 过滤视口外块，避免在大文档下对不可见 content-visibility 块触发 scrollWidth 测量。
 */
export function collectVisibleOverflowBlocks(
  viewDom: HTMLElement,
  vpTop: number,
  vpBottom: number,
): HTMLElement[] {
  const candidates = viewDom.querySelectorAll<HTMLElement>(BLOCK_SCROLL_SELECTOR)
  const matched: HTMLElement[] = []
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i]
    const rect = el.getBoundingClientRect()
    if (rect.height <= 0 || rect.width <= 0) continue
    if (rect.bottom <= vpTop || rect.top >= vpBottom) continue
    if (!isHorizontallyScrollable(el)) continue
    matched.push(el)
  }
  if (matched.length <= 1) return matched
  // 若出现嵌套（如 HTML 透传块内含 <pre>），仅保留最内层，避免双滚动条重叠。
  return matched.filter((el) => !matched.some((other) => other !== el && el.contains(other)))
}
