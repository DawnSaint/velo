import { describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { findScrollAncestor } from '../scrollUtils'
import { computeEditorScrollMargins } from '@/components/editor/scrollMargins'
import { smoothScrollTo, cancelSmoothScroll } from '@/components/editor/smoothScroll'
import { useScrollEdgeFade } from '@/composables/useScrollEdgeFade'

function makeChain(html: string): HTMLElement {
  document.body.innerHTML = html
  // 选取最内层 div 作为 start(通常代表 view.dom)
  const inner = document.body.querySelector('[data-test="start"]') as HTMLElement
  expect(inner).not.toBeNull()
  return inner
}

describe('findScrollAncestor', () => {
  it('找到自身就是滚动容器的祖先(场景 0:view.dom 自带 overflow:auto)', () => {
    const start = makeChain(`
      <div id="root">
        <div data-test="start" style="overflow: auto; height: 100px">view.dom</div>
      </div>
    `)
    expect(findScrollAncestor(start)?.id).toBe('')
    expect(findScrollAncestor(start)).toBe(start)
  })

  it('向上 walk 找到最近的 overflow:auto 祖先(场景 1:wrapper 是真实滚动容器)', () => {
    const start = makeChain(`
      <div style="overflow: auto; height: 200px" id="scroll-wrap">
        <div class="velo-editor">
          <div class="velo-editor-mount" id="container">
            <div data-test="start" class="ProseMirror">view.dom</div>
          </div>
        </div>
      </div>
    `)
    expect(findScrollAncestor(start)?.id).toBe('scroll-wrap')
  })

  it('overflowY:auto / overflowY:scroll 同样识别', () => {
    const y = makeChain(`
      <div id="ay" style="overflow-y: auto">x</div>
      <div data-test="start" id="start">view.dom</div>
    `)
    // 把 start 挪到 ay 下面
    ;(y.parentElement as HTMLElement).id = 'tmp'
    document.getElementById('ay')!.appendChild(y)

    const s = makeChain(`
      <div id="sy" style="overflow-y: scroll; height: 100px">x</div>
      <div data-test="start" id="viewdom">view.dom</div>
    `)
    document.getElementById('sy')!.appendChild(s)

    expect(findScrollAncestor(y)?.id).toBe('ay')
    expect(findScrollAncestor(s)?.id).toBe('sy')
  })

  it('祖先链上没有 overflow:auto/scroll 时返回 null', () => {
    const start = makeChain(`
      <div>
        <div>
          <div data-test="start">view.dom</div>
        </div>
      </div>
    `)
    expect(findScrollAncestor(start)).toBeNull()
  })

  it('不会因为中间某层有 overflow:hidden 而错过上层 overflow:auto', () => {
    const start = makeChain(`
      <div id="scroll" style="overflow: auto; height: 200px">
        <div id="hidden" style="overflow: hidden">
          <div data-test="start">view.dom</div>
        </div>
      </div>
    `)
    expect(findScrollAncestor(start)?.id).toBe('scroll')
  })
})

describe('computeEditorScrollMargins', () => {
  it('非法或零视口高度返回 0 边距', () => {
    expect(computeEditorScrollMargins(0)).toEqual({ top: 0, bottom: 0 })
    expect(computeEditorScrollMargins(-100)).toEqual({ top: 0, bottom: 0 })
    expect(computeEditorScrollMargins(Number.NaN)).toEqual({ top: 0, bottom: 0 })
  })

  it('常规与高视口按比例计算并命中上下限', () => {
    expect(computeEditorScrollMargins(800)).toEqual({ top: 64, bottom: 224 })
    expect(computeEditorScrollMargins(1200)).toEqual({ top: 64, bottom: 240 })
  })

  it('极矮视口下保持上下边距之和不超过 40%，不发生滚动振荡', () => {
    const small = computeEditorScrollMargins(200)
    expect(small).toEqual({ top: 24, bottom: 56 })
    expect(small.top + small.bottom).toBeLessThanOrEqual(200 * 0.4)
  })
})

describe('useScrollEdgeFade', () => {
  function setScrollMetrics(el: HTMLElement, metrics: { scrollTop: number; clientHeight: number; scrollHeight: number }) {
    Object.defineProperty(el, 'scrollTop', { value: metrics.scrollTop, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: metrics.clientHeight, configurable: true })
    Object.defineProperty(el, 'scrollHeight', { value: metrics.scrollHeight, configurable: true })
  }

  it('底部仅剩过滚 padding-bottom 时不显示底部渐隐遮罩', () => {
    vi.useFakeTimers()
    const scroller = document.createElement('div')
    const content = document.createElement('div')
    content.style.paddingBottom = '360px'
    scroller.appendChild(content)
    document.body.appendChild(scroller)

    try {
      // 真实内容 700px + 360px 底部留白 = 1060px，视口 800px，所有正文都在视口内
      setScrollMetrics(scroller, { scrollTop: 0, clientHeight: 800, scrollHeight: 1060 })

      const scope = effectScope()
      const scrollRef = ref<HTMLElement | null>(scroller)
      const contentRef = ref<HTMLElement | null>(content)
      const fade = scope.run(() => useScrollEdgeFade(scrollRef, contentRef))!

      expect(fade.canScrollUp.value).toBe(false)
      expect(fade.canScrollDown.value).toBe(false)

      // 长文档：真实内容 2000px + 360px 留白 = 2360px，顶部时下方有正文 → 显示底部遮罩
      setScrollMetrics(scroller, { scrollTop: 0, clientHeight: 800, scrollHeight: 2360 })
      scroller.dispatchEvent(new Event('scroll'))
      vi.advanceTimersToNextFrame()
      expect(fade.canScrollDown.value).toBe(true)

      // 滚到最后一行正文刚好进入视口（scrollTop=1200, 1200+800=2000）→ 隐藏底部遮罩
      setScrollMetrics(scroller, { scrollTop: 1200, clientHeight: 800, scrollHeight: 2360 })
      scroller.dispatchEvent(new Event('scroll'))
      vi.advanceTimersToNextFrame()
      expect(fade.canScrollUp.value).toBe(true)
      expect(fade.canScrollDown.value).toBe(false)

      scope.stop()
    }
    finally {
      scroller.remove()
      vi.useRealTimers()
    }
  })
})

describe('smoothScroll', () => {
  function makeScroller(opts: { scrollTop: number; clientHeight: number; scrollHeight: number }) {
    const el = document.createElement('div')
    let top = opts.scrollTop
    Object.defineProperty(el, 'scrollTop', {
      get: () => top,
      set: (v: number) => { top = v },
      configurable: true,
    })
    Object.defineProperty(el, 'clientHeight', { value: opts.clientHeight, configurable: true })
    Object.defineProperty(el, 'scrollHeight', { value: opts.scrollHeight, configurable: true })
    return el
  }

  it('在 140ms 内平滑推进到目标位置，且支持滚轮即时中断', () => {
    vi.useFakeTimers()
    try {
      const scroller = makeScroller({ scrollTop: 0, clientHeight: 800, scrollHeight: 3000 })
      smoothScrollTo(scroller, 200, 140)
      vi.advanceTimersByTime(70)
      const mid = scroller.scrollTop
      expect(mid).toBeGreaterThan(0)
      expect(mid).toBeLessThan(200)

      // 用户滚轮介入 → 立刻停止后续推进
      scroller.dispatchEvent(new Event('wheel'))
      vi.advanceTimersByTime(200)
      expect(scroller.scrollTop).toBe(mid)

      // 新一次完整滚动落到精确目标
      smoothScrollTo(scroller, 300, 140)
      vi.advanceTimersByTime(200)
      expect(scroller.scrollTop).toBe(300)
      cancelSmoothScroll(scroller)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('跨度超过 1 屏时直接瞬跳', () => {
    vi.useFakeTimers()
    try {
      const scroller = makeScroller({ scrollTop: 0, clientHeight: 600, scrollHeight: 4000 })
      smoothScrollTo(scroller, 1200, 140)
      expect(scroller.scrollTop).toBe(1200)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
