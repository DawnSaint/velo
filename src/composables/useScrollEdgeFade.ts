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

  function update() {
    const el = currentScrollEl
    if (!el) {
      canScrollUp.value = false
      canScrollDown.value = false
      return
    }
    const { scrollTop, clientHeight, scrollHeight } = el
    const scrollable = scrollHeight > clientHeight + EDGE_THRESHOLD_PX
    canScrollUp.value = scrollable && scrollTop > EDGE_THRESHOLD_PX
    canScrollDown.value = scrollable && scrollTop + clientHeight < scrollHeight - EDGE_THRESHOLD_PX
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

  function cleanup() {
    if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    if (currentScrollEl) {
      currentScrollEl.removeEventListener('scroll', schedule)
      currentScrollEl = null
    }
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
      el.addEventListener('scroll', schedule, { passive: true })

      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(schedule)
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
