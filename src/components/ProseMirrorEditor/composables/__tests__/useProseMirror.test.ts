import { describe, expect, it, vi } from 'vitest'
import { defineComponent, effectScope, h, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { NodeSelection, TextSelection } from 'prosemirror-state'
import { findScrollAncestor } from '../scrollUtils'
import { useProseMirror } from '../useProseMirror'
import { schema } from '../../editor/schema'
import { fromMarkdown } from '../../editor/markdownIO'
import { typewriterModePlugin, typewriterModeKey, setTypewriterModeEnabled } from '../../plugins/typewriterMode'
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

describe('useProseMirror comfort-zone scroll', () => {
  function stubBox(el: Element, height: number, width = 800) {
    Object.defineProperty(el, 'clientHeight', { value: height, configurable: true })
    Object.defineProperty(el, 'clientWidth', { value: width, configurable: true })
    Object.defineProperty(el, 'offsetHeight', { value: height, configurable: true })
    Object.defineProperty(el, 'offsetWidth', { value: width, configurable: true })
    el.getBoundingClientRect = () => ({
      top: 0,
      bottom: height,
      left: 0,
      right: width,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
  }

  function mountEditor(opts?: { initialScrollTop?: number; initialMd?: string; plugins?: typeof typewriterModePlugin[] }) {
    let api!: ReturnType<typeof useProseMirror>
    const Harness = defineComponent({
      setup() {
        api = useProseMirror({
          schema,
          initialDoc: fromMarkdown(opts?.initialMd ?? '第一段内容\n\n第二段内容', schema),
          plugins: opts?.plugins ?? [],
        })
        return () => h('div', {
          class: 'scroll-host',
          style: 'overflow: auto; position: fixed; height: 800px; width: 800px;',
        }, [
          h('div', { ref: api.containerRef }),
        ])
      },
    })

    const wrapper = mount(Harness, { attachTo: document.body })
    const scroller = wrapper.element as HTMLElement
    let scrollTop = opts?.initialScrollTop ?? 100
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v },
      configurable: true,
    })
    Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true })
    stubBox(scroller, 800)

    const view = api.getView()!
    const lockNonScrollable = (el: Element) => {
      stubBox(el, 3000)
      Object.defineProperty(el, 'scrollTop', { get: () => 0, set: () => {}, configurable: true })
      Object.defineProperty(el, 'scrollLeft', { get: () => 0, set: () => {}, configurable: true })
    }
    lockNonScrollable(api.containerRef.value!)
    lockNonScrollable(view.dom)
    view.dom.querySelectorAll('p').forEach(lockNonScrollable)
    view.focus()

    return {
      wrapper,
      scroller,
      view,
      getScrollTop: () => scrollTop,
      cleanup() {
        cancelSmoothScroll(scroller)
        wrapper.unmount()
      },
    }
  }

  it('鼠标点选（meta.pointer）落在底部 28% 或顶部 12% 可见区时不触发舒适区滚屏', () => {
    vi.useFakeTimers()
    const { view, getScrollTop, cleanup } = mountEditor({ initialScrollTop: 100 })
    try {
      // 不覆盖 PM 默认 scrollThreshold/scrollMargin，避免鼠标回退路径把页面推走
      expect(view.props.scrollThreshold).toBeUndefined()
      expect(view.props.scrollMargin).toBeUndefined()

      // 模拟点击底部 28%（800 - 224 = 576 以下，仍在 [0, 800] 视口内）
      vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 700, bottom: 720, left: 20, right: 20 })
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, 3))
          .setMeta('pointer', true)
          .scrollIntoView(),
      )
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(100)

      // 模拟点击顶部 12%（64px 以内，仍在视口内）
      vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 16, bottom: 36, left: 20, right: 20 })
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, 2))
          .setMeta('pointer', true)
          .scrollIntoView(),
      )
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(100)

      // 鼠标拖选（mousedown + mousemove > 8px）越过真实视口底边 → 放行给 PM 默认最小滚屏（+40 + 5 = 45）
      view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 700, bubbles: true }))
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 200, clientY: 820, bubbles: true }))
      vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 820, bottom: 840, left: 200, right: 200 })
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, 4))
          .setMeta('pointer', true)
          .scrollIntoView(),
      )
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(145)
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 200, clientY: 820, bubbles: true }))
    }
    finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('点击超长图片本体或其上边缘（底边超出视口）时不触发自动下移跳转', () => {
    vi.useFakeTimers()
    const { view, getScrollTop, cleanup } = mountEditor({
      initialScrollTop: 100,
      initialMd: '上方说明段落\n\n![tall](https://example.com/tall.png)',
    })
    try {
      // 找到 image 节点位置并模拟超长图片（top: 250 在视口内，bottom: 1150 超出 800px 视口）
      let imagePos = -1
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'image') {
          imagePos = pos
          return false
        }
        return true
      })
      expect(imagePos).toBeGreaterThan(0)
      const imgDom = view.nodeDOM(imagePos) as HTMLElement
      expect(imgDom).toBeInstanceOf(HTMLElement)
      imgDom.getBoundingClientRect = () => ({
        top: 250,
        bottom: 1150,
        left: 0,
        right: 800,
        width: 800,
        height: 900,
        x: 0,
        y: 250,
        toJSON: () => ({}),
      })

      // 场景 1：单纯点击图片上边缘产生 TextSelection（coordsAtPos 矩形被高图撑到底边 1150 > 800）→ 不下滚
      view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 252, bubbles: true }))
      vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 250, bottom: 1150, left: 200, right: 200 })
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, imagePos))
          .setMeta('pointer', true)
          .scrollIntoView(),
      )
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(100)
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 200, clientY: 252, bubbles: true }))

      // 场景 2：单纯点击超长图片产生 NodeSelection（rect.bottom = 1150 > 800）→ 不下滚
      view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 300, bubbles: true }))
      view.dispatch(
        view.state.tr
          .setSelection(NodeSelection.create(view.state.doc, imagePos))
          .setMeta('pointer', true)
          .scrollIntoView(),
      )
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(100)
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 200, clientY: 300, bubbles: true }))
    }
    finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('从图片下方往上拖选触碰顶边在视口外的长图时，只要指针未贴近视口边缘不触发跳滚', () => {
    vi.useFakeTimers()
    const { view, getScrollTop, cleanup } = mountEditor({
      initialScrollTop: 500,
      initialMd: '![tall](https://example.com/tall.png)\n\n图片下方正文内容',
    })
    try {
      let imagePos = -1
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'image') {
          imagePos = pos
          return false
        }
        return true
      })
      expect(imagePos).toBeGreaterThan(0)
      const belowTextPos = view.state.doc.content.size - 2

      // 模拟从下方(y=600)往上拖选至图片底端(y=480)，指针仍在视口中部；
      // 选区 head 跨到图片顶部(imagePos)，coordsAtPos 返回顶边在视口外的 rect.top = -400
      view.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 600, bubbles: true }))
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 200, clientY: 480, bubbles: true }))
      vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: -400, bottom: 500, left: 0, right: 800 })
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, belowTextPos, imagePos))
          .setMeta('pointer', true)
          .scrollIntoView(),
      )
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(500)

      // 当指针真正拖到视口顶边(y=10 <= 24)时，才放行给 PM 边缘滚屏把上方内容拉入视口
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 200, clientY: 10, bubbles: true }))
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, belowTextPos - 1, imagePos))
          .setMeta('pointer', true)
          .scrollIntoView(),
      )
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(95)
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 200, clientY: 10, bubbles: true }))
    }
    finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('在同段超长图片前方连续键入时优先取前侧文本坐标并拦截 PM 回退，避免上下抖动', () => {
    vi.useFakeTimers()
    const { view, getScrollTop, cleanup } = mountEditor({
      initialScrollTop: 100,
      initialMd: '前文![tall](https://example.com/tall.png)',
    })
    try {
      let imagePos = -1
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'image') {
          imagePos = pos
          return false
        }
        return true
      })
      expect(imagePos).toBeGreaterThan(1)

      // 模拟真实 Blink：side=1 量到后侧 900px 超长图片（底边越出视口），side=-1 量到前侧文本行（舒适区内）
      vi.spyOn(view, 'coordsAtPos').mockImplementation((_pos, side = 1) => (
        side < 0
          ? { top: 180, bottom: 204, left: 60, right: 60 }
          : { top: 228, bottom: 1128, left: 0, right: 800 }
      ))

      // 将光标移到图片前方后连续插入字符（带 scrollIntoView）→ 既不走舒适区下滚，也不回退给 PM coordsAtPos(head, 1) 瞬跳
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, imagePos)))
      view.dispatch(view.state.tr.insertText('1').scrollIntoView())
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(100)

      view.dispatch(view.state.tr.insertText('2').scrollIntoView())
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(100)
    }
    finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('键盘/非 pointer 选区进入底部 28% 或顶部 12% 时平滑滚回舒适区，已在舒适区内时不滚动', () => {
    vi.useFakeTimers()
    const { view, getScrollTop, cleanup } = mountEditor({ initialScrollTop: 100 })
    try {
      // 底部 28%（bottom margin = 224，边界 576）：光标底部 720 → 需下滚 144px 至 244
      const coordsSpy = vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 700, bottom: 720, left: 20, right: 20 })
      view.dispatch(view.state.tr.insertText('a').scrollIntoView())
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(244)

      // 顶部 12%（top margin = 64）：光标顶部 20 → 需上滚 -44px 至 200
      coordsSpy.mockReturnValue({ top: 20, bottom: 40, left: 20, right: 20 })
      view.dispatch(view.state.tr.insertText('b').scrollIntoView())
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(200)

      // 已在舒适区内（64..576）→ 不触发纵向滚动
      coordsSpy.mockReturnValue({ top: 300, bottom: 320, left: 20, right: 20 })
      view.dispatch(view.state.tr.insertText('c').scrollIntoView())
      vi.advanceTimersByTime(200)
      expect(getScrollTop()).toBe(200)
    }
    finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('键盘纵向触发舒适区滚动时，同时让光标所在横向溢出代码块跟随滚入视口', () => {
    vi.useFakeTimers()
    const { view, getScrollTop, cleanup } = mountEditor({
      initialScrollTop: 100,
      initialMd: '```ts\nconst veryLongLine = "0123456789".repeat(20)\n```',
    })
    try {
      const pre = view.dom.querySelector('pre') as HTMLElement
      expect(pre).not.toBeNull()
      let preScrollLeft = 0
      pre.style.overflowX = 'auto'
      Object.defineProperty(pre, 'scrollLeft', {
        get: () => preScrollLeft,
        set: (v: number) => { preScrollLeft = v },
        configurable: true,
      })
      Object.defineProperty(pre, 'scrollWidth', { value: 1600, configurable: true })
      Object.defineProperty(pre, 'clientWidth', { value: 720, configurable: true })
      pre.getBoundingClientRect = () => ({
        top: 680,
        bottom: 760,
        left: 40,
        right: 760,
        width: 720,
        height: 80,
        x: 40,
        y: 680,
        toJSON: () => ({}),
      })

      // 光标同时落在底部舒适区外（bottom=720 > 576）且在 pre 右缘之外（right=880 > 752）
      vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 700, bottom: 720, left: 880, right: 880 })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 10)).scrollIntoView())
      vi.advanceTimersByTime(200)

      expect(getScrollTop()).toBe(244)
      expect(preScrollLeft).toBeGreaterThan(100)
    }
    finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('打字机模式开启时跳过舒适区滚屏，交由打字机插件处理', () => {
    vi.useFakeTimers()
    setTypewriterModeEnabled(true)
    const { view, getScrollTop, cleanup } = mountEditor({
      initialScrollTop: 100,
      plugins: [typewriterModePlugin],
    })
    try {
      expect(typewriterModeKey.getState(view.state)?.enabled).toBe(true)
      vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 700, bottom: 720, left: 20, right: 20 })
      const handleScroll = view.props.handleScrollToSelection
      expect(typeof handleScroll).toBe('function')
      expect(handleScroll!.call(view, view)).toBe(false)
      expect(getScrollTop()).toBe(100)
    }
    finally {
      setTypewriterModeEnabled(false)
      cleanup()
      vi.useRealTimers()
    }
  })
})
