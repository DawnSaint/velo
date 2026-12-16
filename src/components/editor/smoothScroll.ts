/**
 * 编辑器光标自动追随专用短缓动平滑滚动器（默认 140ms cubic ease-out）。
 *
 * 与 CSS `scroll-behavior: smooth` 的区别：
 * - 仅用于光标追随（舒适区滚屏 / 打字机模式），不影响切标签恢复、切文件归零等程序化跳转；
 * - 支持无缝重定向（连续回车 / 长按方向键时动态刷新目标而不重启排队）；
 * - 用户滚轮 / 触控 / 拖拽滚动条立即中断，不抢滚动权；
 * - 跨度超过 1 屏（如查找/大纲远距离跳转）或开启减少动态效果时直接瞬跳。
 */

export const DEFAULT_SMOOTH_SCROLL_MS = 140

interface SmoothScrollState {
  rafId: number | null
  startTime: number
  duration: number
  startTop: number
  targetTop: number
  cleanupListeners: () => void
}

const activeAnimations = new WeakMap<HTMLElement, SmoothScrollState>()

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function easeOutCubic(t: number): number {
  const inv = 1 - t
  return 1 - inv * inv * inv
}

export function cancelSmoothScroll(scroller: HTMLElement): void {
  const state = activeAnimations.get(scroller)
  if (!state) return
  if (state.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(state.rafId)
  }
  state.cleanupListeners()
  activeAnimations.delete(scroller)
}

export function smoothScrollTo(
  scroller: HTMLElement,
  targetTop: number,
  durationMs = DEFAULT_SMOOTH_SCROLL_MS,
): void {
  const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const clampedTarget = Math.max(0, Math.min(maxTop, targetTop))
  const currentTop = scroller.scrollTop
  const delta = clampedTarget - currentTop

  if (Math.abs(delta) <= 0.5) {
    cancelSmoothScroll(scroller)
    return
  }

  // 远距离跳转（> 1 屏）、极短距离、系统减少动画或无 rAF 环境直接瞬跳
  const isLargeJump = scroller.clientHeight > 0 && Math.abs(delta) > scroller.clientHeight
  if (
    isLargeJump
    || Math.abs(delta) <= 1
    || durationMs <= 0
    || prefersReducedMotion()
    || typeof requestAnimationFrame === 'undefined'
  ) {
    cancelSmoothScroll(scroller)
    scroller.scrollTop = clampedTarget
    return
  }

  const existing = activeAnimations.get(scroller)
  if (existing) {
    existing.startTop = currentTop
    existing.targetTop = clampedTarget
    existing.startTime = now()
    existing.duration = durationMs
    return
  }

  const onUserInterrupt = () => cancelSmoothScroll(scroller)
  scroller.addEventListener('wheel', onUserInterrupt, { passive: true })
  scroller.addEventListener('touchstart', onUserInterrupt, { passive: true })
  scroller.addEventListener('pointerdown', onUserInterrupt, { passive: true })

  const state: SmoothScrollState = {
    rafId: null,
    startTime: now(),
    duration: durationMs,
    startTop: currentTop,
    targetTop: clampedTarget,
    cleanupListeners() {
      scroller.removeEventListener('wheel', onUserInterrupt)
      scroller.removeEventListener('touchstart', onUserInterrupt)
      scroller.removeEventListener('pointerdown', onUserInterrupt)
    },
  }
  activeAnimations.set(scroller, state)

  const step = () => {
    const cur = activeAnimations.get(scroller)
    if (cur !== state) return
    const elapsed = now() - state.startTime
    const t = Math.min(1, Math.max(0, elapsed / state.duration))
    const nextTop = state.startTop + (state.targetTop - state.startTop) * easeOutCubic(t)
    scroller.scrollTop = nextTop
    if (t >= 1) {
      cancelSmoothScroll(scroller)
      return
    }
    state.rafId = requestAnimationFrame(step)
  }

  state.rafId = requestAnimationFrame(step)
}

export function smoothScrollBy(
  scroller: HTMLElement,
  deltaY: number,
  durationMs = DEFAULT_SMOOTH_SCROLL_MS,
): void {
  smoothScrollTo(scroller, scroller.scrollTop + deltaY, durationMs)
}
