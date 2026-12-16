import { onScopeDispose, ref, watch, type Ref } from 'vue'

const EDGE_THRESHOLD_PX = 2

/**
 * 追踪滚动容器的上下可滚动状态，驱动边缘渐隐遮罩显隐。
 *
 * 仅读取 scrollTop / clientHeight / scrollHeight 并通过 rAF 合并，
 * 避免在滚动或尺寸变化时产生额外 layout flush。
 */
export function useScrollEdgeFade(
  scrollEl: Ref<HTMLElement | null>,
  contentEl?: Ref<HTMLElement | null>,
) {
  const canScrollUp = ref(false)
  const canScrollDown = ref(false)

  let rafId: number | null = null
  let ro: ResizeObserver | null = null
  let mo: MutationObserver | null = null
  let currentScrollEl: HTMLElement | null = null
  let currentContentEl: HTMLElement | null = null
  // 缓存尾部过滚留白（如编辑器 32vh padding-bottom），只在绑定/尺寸变化时读取，
  // 避免在每次 scroll 时调用 getComputedStyle。
  let trailingPaddingPx = 0
  let paddingDirty = true

  function refreshTrailingPadding() {
    const target = currentContentEl ?? currentScrollEl
    if (!target || typeof getComputedStyle === 'undefined') {
      trailingPaddingPx = 0
      return
    }
    const parsed = parseFloat(getComputedStyle(target).paddingBottom)
    trailingPaddingPx = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  }

  function update() {
    const el = currentScrollEl
    if (!el) {
      canScrollUp.value = false
      canScrollDown.value = false
      return
    }
    if (paddingDirty) {
      refreshTrailingPadding()
      paddingDirty = false
    }
    const { scrollTop, clientHeight, scrollHeight } = el
    const scrollable = scrollHeight > clientHeight + EDGE_THRESHOLD_PX
    canScrollUp.value = scrollable && scrollTop > EDGE_THRESHOLD_PX
    // 排除尾部 padding-bottom：仅当真实内容延伸到视口下方时才显示底部渐隐遮罩，
    // 避免文末过滚留白期间遮罩常亮并淡化正在输入的末行。
    const effectiveScrollHeight = Math.max(0, scrollHeight - trailingPaddingPx)
    canScrollDown.value = scrollable && scrollTop + clientHeight < effectiveScrollHeight - EDGE_THRESHOLD_PX
  }

  function schedule() {
    if (rafId !== null) return
    if (typeof requestAnimationFrame === 'undefined') {
      update()
      return
    }
    rafId = requestAnimationFrame(() => {
      rafId = null
      update()
    })
  }

  function scheduleResize() {
    paddingDirty = true
    schedule()
  }

  function cleanup() {
    if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    if (currentScrollEl) {
      currentScrollEl.removeEventListener('scroll', schedule)
      currentScrollEl = null
    }
    currentContentEl = null
    trailingPaddingPx = 0
    paddingDirty = true
    ro?.disconnect()
    ro = null
    mo?.disconnect()
    mo = null
  }

  watch(
    [scrollEl, () => contentEl?.value ?? null],
    ([el, content]) => {
      cleanup()
      if (!el) {
        update()
        return
      }
      currentScrollEl = el
      currentContentEl = content
      paddingDirty = true
      el.addEventListener('scroll', schedule, { passive: true })

      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(scheduleResize)
        ro.observe(el)
        if (content && content !== el) ro.observe(content)
      }

      if (typeof MutationObserver !== 'undefined') {
        mo = new MutationObserver(schedule)
        mo.observe(el, { childList: true, subtree: true })
      }

      update()
    },
    { immediate: true },
  )

  onScopeDispose(cleanup)

  return {
    canScrollUp,
    canScrollDown,
  }
}
