import type { Directive } from 'vue'

/**
 * 工作区浮动滚动条 —— 原生滚动条隐藏(width:0 不占布局空间),由 JS 创建
 * position:fixed 的 .velo-scroll-thumb 浮在内容右侧。
 *
 * 两个设计目标(纯 CSS ::-webkit-scrollbar 做不到):
 * 1. 不占布局空间 —— 原生自定义滚动条是 classic 模式(占宽度),整行高亮
 *    无法紧贴右侧 border;浮动 thumb 悬浮在内容之上,内容占满容器宽度。
 * 2. 可靠淡入淡出 —— thumb 默认 opacity:0,mouseenter 容器时 JS 给 thumb
 *    加 .velo-scroll-thumb-visible → opacity transition 淡入;mouseleave
 *    淡出。自己的 DOM transition 100% 可靠(webkit scrollbar 伪元素 transition
 *    不稳定,且 transparent thumb 时容器 :hover 不驱动重绘)。
 *
 * thumb 作为滚动容器的子元素(命令式 appendChild),position:fixed 使其
 * 不随内容滚动、不被 overflow 裁剪(前提:容器及祖先无 transform,已确认
 * 工作区滚动容器链路无 transform)。暗色模式:.velo-scroll-thumb 是容器
 * 的 DOM 后代,自然命中 .dark 祖先选择器。
 *
 * Vue 模板用 v-velo-scroll 指令;命令式 DOM(CM6 scrollDOM)用
 * attachVeloScroll / detachVeloScroll。
 */

const THUMB_WIDTH = 6
const THUMB_GAP = 2
// thumb 最小高度:超长文档下 ratio * clientHeight 会趋近 0,设下限保证可抓性。
// 40px 对齐 VS Code overlay scrollbar 下限 —— 编辑器大视口里视觉够长,
// 文件树等小容器里也不会突兀(内容通常不会短到触发下限)。
const THUMB_MIN_HEIGHT = 64

// 会改变元素视口坐标的 CSS transition 属性(用于追踪祖先位移动画,如 Zen 侧栏 -left-3 ↔ left-3)
const POSITION_TRANSITION_PROPS = new Set([
  'left', 'right', 'top', 'bottom', 'transform',
  'margin-left', 'margin-right', 'margin-top', 'margin-bottom',
  'padding-left', 'padding-right', 'padding-top', 'padding-bottom',
])

interface ScrollState {
  thumb: HTMLDivElement
  drag: { startY: number; startScrollTop: number; trackHeight: number } | null
  hovered: boolean
  keepVisible: boolean
  syncVisible: () => void
  onScroll: () => void
  onEnter: () => void
  onLeave: () => void
  onThumbDown: (e: MouseEvent) => void
  onDragMove: (e: MouseEvent) => void
  onDragEnd: () => void
  onWinResize: () => void
  onTransitionRun: (e: TransitionEvent) => void
  onTransitionEnd: (e: TransitionEvent) => void
  ro: ResizeObserver | null
  mo: MutationObserver | null
  cancelRaf: () => void
}

const states = new WeakMap<HTMLElement, ScrollState>()

function parsePx(raw: string): number {
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 根据容器右侧圆角半径计算滚动条纵向退让（避免滑块顶出弧形边框） */
function verticalInsetForRadius(radius: number): number {
  if (radius <= 0) return 0
  return Math.max(4, Math.ceil(radius * 0.65))
}

function parseBorderWidth(widthRaw: string, styleRaw: string): number {
  if (!styleRaw || styleRaw === 'none' || styleRaw === 'hidden') return 0
  return parsePx(widthRaw)
}

function getTrackInsets(el: HTMLElement): { top: number; bottom: number; right: number } {
  if (typeof getComputedStyle === 'undefined') {
    return { top: 0, bottom: 0, right: 0 }
  }
  const style = getComputedStyle(el)
  const borderTop = parseBorderWidth(style.borderTopWidth, style.borderTopStyle)
  const borderBottom = parseBorderWidth(style.borderBottomWidth, style.borderBottomStyle)
  const borderRight = parseBorderWidth(style.borderRightWidth, style.borderRightStyle)
  const topRadius = parsePx(style.borderTopRightRadius)
  const bottomRadius = parsePx(style.borderBottomRightRadius)
  return {
    top: borderTop + verticalInsetForRadius(topRadius),
    bottom: borderBottom + verticalInsetForRadius(bottomRadius),
    right: borderRight,
  }
}

function updateThumb(el: HTMLElement, thumb: HTMLDivElement): void {
  const { scrollTop, scrollHeight, clientHeight } = el
  // 内容不足:隐藏 thumb(display 而非 opacity,避免占位/可交互)
  if (scrollHeight <= clientHeight + 1) {
    thumb.style.display = 'none'
    return
  }
  thumb.style.display = ''

  // position:fixed 相对 viewport,需读容器的视口坐标算 thumb 屏幕位置
  const rect = el.getBoundingClientRect()
  const insets = getTrackInsets(el)
  const trackSpace = Math.max(0, rect.height - insets.top - insets.bottom)

  const ratio = clientHeight / scrollHeight
  const thumbH = Math.min(trackSpace, Math.max(ratio * trackSpace, Math.min(THUMB_MIN_HEIGHT, trackSpace)))
  const maxScroll = scrollHeight - clientHeight
  const topRatio = maxScroll > 0 ? scrollTop / maxScroll : 0
  const maxTop = Math.max(0, trackSpace - thumbH)

  thumb.style.height = `${thumbH}px`
  thumb.style.top = `${rect.top + insets.top + topRatio * maxTop}px`
  thumb.style.left = `${rect.right - insets.right - THUMB_WIDTH - THUMB_GAP}px`
}

function attachVeloScroll(el: HTMLElement): void {
  el.classList.add('velo-scroll')

  const thumb = document.createElement('div')
  thumb.className = 'velo-scroll-thumb'
  el.appendChild(thumb)

  let rafId: number | null = null
  const schedule = () => {
    if (rafId !== null) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      updateThumb(el, thumb)
    })
  }

  const syncVisible = () => {
    const s = states.get(el)
    if (!s) return
    if (s.hovered || s.keepVisible || s.drag) {
      // 容器可能仅发生位移而宽高不变(如 Zen 侧栏滑入 / Island↔Zen 切换),
      // ResizeObserver 不会触发,淡入前先同步重算一次坐标避免首帧偏位
      updateThumb(el, thumb)
      thumb.classList.add('velo-scroll-thumb-visible')
    }
    else {
      thumb.classList.remove('velo-scroll-thumb-visible')
    }
  }

  const onScroll = () => schedule()
  const onEnter = () => {
    const s = states.get(el)
    if (s) s.hovered = true
    syncVisible()
  }
  const onLeave = () => {
    const s = states.get(el)
    if (s) s.hovered = false
    syncVisible()
  }

  const onDragMove = (e: MouseEvent) => {
    const s = states.get(el)
    if (!s?.drag) return
    const { startY, startScrollTop, trackHeight } = s.drag
    const delta = e.clientY - startY
    const scrollRatio = trackHeight > 0 ? delta / trackHeight : 0
    el.scrollTop = startScrollTop + scrollRatio * (el.scrollHeight - el.clientHeight)
  }

  const onDragEnd = () => {
    const s = states.get(el)
    if (s) s.drag = null
    thumb.classList.remove('velo-scroll-thumb-dragging')
    document.removeEventListener('mousemove', onDragMove)
    document.removeEventListener('mouseup', onDragEnd)
  }

  const onThumbDown = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const { scrollHeight, clientHeight } = el
    const rect = el.getBoundingClientRect()
    const insets = getTrackInsets(el)
    const trackSpace = Math.max(0, rect.height - insets.top - insets.bottom)
    const ratio = clientHeight / scrollHeight
    const thumbH = Math.min(trackSpace, Math.max(ratio * trackSpace, Math.min(THUMB_MIN_HEIGHT, trackSpace)))
    const trackHeight = Math.max(0, trackSpace - thumbH)
    const s = states.get(el)
    if (s) s.drag = { startY: e.clientY, startScrollTop: el.scrollTop, trackHeight }
    thumb.classList.add('velo-scroll-thumb-dragging')
    document.addEventListener('mousemove', onDragMove)
    document.addEventListener('mouseup', onDragEnd)
  }

  const onWinResize = () => schedule()

  // 祖先发生位移类 CSS transition(如 Zen 侧栏 -left-3 ↔ left-3)时,
  // 鼠标可能在过渡中途移入容器:过渡期间逐帧同步可见 thumb,结束时兜底重算
  let transitionRafId: number | null = null
  let transitionEndDeadline = 0
  const stopTransitionSync = () => {
    if (transitionRafId !== null) {
      cancelAnimationFrame(transitionRafId)
      transitionRafId = null
    }
  }
  const tickTransitionSync = () => {
    transitionRafId = null
    if (thumb.classList.contains('velo-scroll-thumb-visible')) {
      updateThumb(el, thumb)
    }
    if (performance.now() < transitionEndDeadline) {
      transitionRafId = requestAnimationFrame(tickTransitionSync)
    }
  }
  const isAncestorPositionTransition = (e: TransitionEvent) =>
    POSITION_TRANSITION_PROPS.has(e.propertyName)
    && e.target instanceof Node
    && e.target.contains(el)

  const onTransitionRun = (e: TransitionEvent) => {
    if (!isAncestorPositionTransition(e)) return
    transitionEndDeadline = performance.now() + 1000
    if (transitionRafId === null) {
      transitionRafId = requestAnimationFrame(tickTransitionSync)
    }
  }
  const onTransitionEnd = (e: TransitionEvent) => {
    if (!isAncestorPositionTransition(e)) return
    stopTransitionSync()
    schedule()
  }

  // ResizeObserver:容器尺寸变(窗口 resize / splitter 拖动)→ 重算 thumb
  const ro = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => schedule())
    : null
  ro?.observe(el)

  // MutationObserver:内容 DOM 增删(文件树展开/搜索结果)→ scrollHeight 变 → 重算
  const mo = typeof MutationObserver !== 'undefined'
    ? new MutationObserver(() => schedule())
    : null
  mo?.observe(el, { childList: true, subtree: true })

  el.addEventListener('scroll', onScroll, { passive: true })
  el.addEventListener('mouseenter', onEnter)
  el.addEventListener('mouseleave', onLeave)
  thumb.addEventListener('mousedown', onThumbDown)
  window.addEventListener('resize', onWinResize)
  document.addEventListener('transitionrun', onTransitionRun)
  document.addEventListener('transitionend', onTransitionEnd)
  document.addEventListener('transitioncancel', onTransitionEnd)

  const state: ScrollState = {
    thumb,
    drag: null,
    hovered: false,
    keepVisible: false,
    syncVisible,
    onScroll,
    onEnter,
    onLeave,
    onThumbDown,
    onDragMove,
    onDragEnd,
    onWinResize,
    onTransitionRun,
    onTransitionEnd,
    ro,
    mo,
    cancelRaf: () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      stopTransitionSync()
    },
  }
  states.set(el, state)

  schedule()
}

function detachVeloScroll(el: HTMLElement, options?: { keepHiddenClass?: boolean }): void {
  const s = states.get(el)
  if (!s) return
  el.removeEventListener('scroll', s.onScroll)
  el.removeEventListener('mouseenter', s.onEnter)
  el.removeEventListener('mouseleave', s.onLeave)
  s.thumb.removeEventListener('mousedown', s.onThumbDown)
  document.removeEventListener('mousemove', s.onDragMove)
  document.removeEventListener('mouseup', s.onDragEnd)
  window.removeEventListener('resize', s.onWinResize)
  document.removeEventListener('transitionrun', s.onTransitionRun)
  document.removeEventListener('transitionend', s.onTransitionEnd)
  document.removeEventListener('transitioncancel', s.onTransitionEnd)
  s.ro?.disconnect()
  s.mo?.disconnect()
  s.cancelRaf()
  s.thumb.remove()
  if (!options?.keepHiddenClass) {
    el.classList.remove('velo-scroll')
  }
  states.delete(el)
}

function setVeloScrollKeepVisible(el: HTMLElement, keep: boolean): void {
  const s = states.get(el)
  if (!s || s.keepVisible === keep) return
  s.keepVisible = keep
  s.syncVisible()
}

export const vVeloScroll: Directive<HTMLElement, boolean | undefined> = {
  mounted: (el, binding) => {
    attachVeloScroll(el)
    if (binding.value) setVeloScrollKeepVisible(el, true)
  },
  updated: (el, binding) => {
    if (binding.value !== binding.oldValue) {
      setVeloScrollKeepVisible(el, Boolean(binding.value))
    }
  },
  // Vue 3 在父级 <Transition> 退场动画开始时就会先 unmount 子节点，此时 DOM 仍在页面上淡出；
  // 保留 .velo-scroll 防止原生滚动条在退场瞬间闪出并把内容向左挤偏，节点随退场结束整体移除。
  unmounted: (el) => detachVeloScroll(el, { keepHiddenClass: true }),
}

export { attachVeloScroll, detachVeloScroll }
