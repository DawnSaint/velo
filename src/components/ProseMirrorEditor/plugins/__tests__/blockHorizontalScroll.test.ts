import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { CellSelection, tableEditing } from 'prosemirror-tables'
import { schema } from '../../editor/schema'
import { fromMarkdown } from '../../editor/markdownIO'
import { blockHorizontalScrollPlugin } from '../blockHorizontalScroll'
import {
  BAR_HEIGHT,
  BOTTOM_PIN_GAP,
  CAPSULE_GAP,
  PRE_DOCK_INSET,
  TABLE_DOCK_GAP,
  TRACK_INSET_X,
  computeBarGeometry,
} from '../blockHorizontalScroll/hScrollOverlay'
import {
  CODE_FADE_WIDTH,
  PRE_CORNER_RADIUS,
  TABLE_FADE_WIDTH,
  computeEdgeFadeGeometry,
} from '../blockHorizontalScroll/hScrollEdgeFade'
import { computeDragScrollDelta } from '../blockHorizontalScroll/dragAutoScroll'
import { createTableColumnResizePlugin } from '../tableColumnResize'
import { frontmatterNodeViewPlugin } from '../../nodes/FrontmatterNodeView'

function makeRect(top: number, left: number, width: number, height: number): DOMRect {
  return {
    top,
    left,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function setScrollMetrics(
  el: HTMLElement,
  opts: {
    scrollLeft?: number
    scrollWidth: number
    clientWidth: number
    rect: DOMRect
  },
): { getScrollLeft: () => number; setRect: (r: DOMRect) => void } {
  let scrollLeft = opts.scrollLeft ?? 0
  let rect = opts.rect
  Object.defineProperty(el, 'scrollLeft', {
    configurable: true,
    get: () => scrollLeft,
    set: (v: number) => {
      const max = Math.max(0, opts.scrollWidth - opts.clientWidth)
      scrollLeft = Math.min(max, Math.max(0, v))
    },
  })
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: opts.scrollWidth })
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: opts.clientWidth })
  el.getBoundingClientRect = () => rect
  return {
    getScrollLeft: () => scrollLeft,
    setRect: (next: DOMRect) => { rect = next },
  }
}

function mountEditorView(
  markdown: string,
  extraPlugins = [] as ReturnType<typeof tableEditing>[],
  opts?: { editable?: boolean },
) {
  const styleEl = document.createElement('style')
  styleEl.textContent = 'pre, .tableWrapper { overflow-x: auto; } pre[data-velo-wrap="true"] { overflow-x: hidden; }'
  document.head.appendChild(styleEl)

  const scrollHost = document.createElement('div')
  scrollHost.style.overflow = 'auto'
  scrollHost.style.width = '1000px'
  scrollHost.style.height = '600px'
  scrollHost.getBoundingClientRect = () => makeRect(0, 0, 1000, 600)

  const mountEl = document.createElement('div')
  scrollHost.appendChild(mountEl)
  document.body.appendChild(scrollHost)

  const doc = fromMarkdown(markdown, schema)
  const state = EditorState.create({
    schema,
    doc,
    plugins: [...extraPlugins, blockHorizontalScrollPlugin],
  })
  const view = new EditorView(mountEl, {
    state,
    editable: () => opts?.editable ?? true,
    handleScrollToSelection: () => true,
  })
  view.dom.getBoundingClientRect = () => makeRect(0, 140, 720, 2000)

  return {
    scrollHost,
    view,
    cleanup() {
      view.destroy()
      scrollHost.remove()
      styleEl.remove()
    },
  }
}

describe('computeBarGeometry', () => {
  const vpRect = { top: 0, bottom: 600, left: 0, right: 1000 }

  it('块底在视口内时贴合块底渲染（未吸底）', () => {
    const preGeom = computeBarGeometry({
      blockRect: { top: 100, bottom: 320, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 0,
      scrollWidth: 1440,
      clientWidth: 720,
      trackLeftInset: 0,
      capsuleRect: null,
    })
    expect(preGeom).not.toBeNull()
    expect(preGeom!.pinned).toBe(false)
    expect(preGeom!.top).toBe(320 - BAR_HEIGHT - PRE_DOCK_INSET)
    expect(preGeom!.left).toBe(140 + TRACK_INSET_X)
    expect(preGeom!.width).toBe(720 - TRACK_INSET_X * 2)
    expect(preGeom!.thumbOffset).toBe(0)

    const preEndGeom = computeBarGeometry({
      blockRect: { top: 100, bottom: 320, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 720,
      scrollWidth: 1440,
      clientWidth: 720,
      trackLeftInset: 0,
      capsuleRect: null,
    })
    expect(preEndGeom).not.toBeNull()
    expect(preEndGeom!.thumbOffset + preEndGeom!.thumbWidth).toBe(preEndGeom!.width)

    const tableGeom = computeBarGeometry({
      blockRect: { top: 100, bottom: 320, left: 140, right: 860 },
      vpRect,
      isTable: true,
      scrollLeft: 360,
      scrollWidth: 1440,
      clientWidth: 720,
      trackLeftInset: 0,
      capsuleRect: null,
    })
    expect(tableGeom).not.toBeNull()
    expect(tableGeom!.pinned).toBe(false)
    expect(tableGeom!.top).toBe(320 + TABLE_DOCK_GAP)
    expect(tableGeom!.thumbOffset).toBeGreaterThan(0)
  })

  it('长块底部滚出视口下方时吸在视口底边，且避让右下角状态胶囊', () => {
    const geom = computeBarGeometry({
      blockRect: { top: 80, bottom: 1800, left: 140, right: 940 },
      vpRect,
      isTable: true,
      scrollLeft: 0,
      scrollWidth: 2000,
      clientWidth: 800,
      trackLeftInset: 0,
      capsuleRect: { top: 560, bottom: 590, left: 820, right: 986 },
    })
    expect(geom).not.toBeNull()
    expect(geom!.pinned).toBe(true)
    expect(geom!.top).toBe(600 - BAR_HEIGHT - BOTTOM_PIN_GAP)
    expect(geom!.left + geom!.width).toBe(820 - CAPSULE_GAP)
  })

  it('代码块开启行号时轨道左端退让到分割线右侧', () => {
    const geom = computeBarGeometry({
      blockRect: { top: 50, bottom: 1200, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 0,
      scrollWidth: 1400,
      clientWidth: 720,
      trackLeftInset: 52,
      capsuleRect: null,
    })
    expect(geom).not.toBeNull()
    expect(geom!.left).toBe(140 + 52 + TRACK_INSET_X)
  })

  it('无横向溢出或仅露出一小条顶部时返回 null', () => {
    expect(computeBarGeometry({
      blockRect: { top: 100, bottom: 400, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 0,
      scrollWidth: 720,
      clientWidth: 720,
      trackLeftInset: 0,
      capsuleRect: null,
    })).toBeNull()

    expect(computeBarGeometry({
      blockRect: { top: 580, bottom: 1200, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 0,
      scrollWidth: 1500,
      clientWidth: 720,
      trackLeftInset: 0,
      capsuleRect: null,
    })).toBeNull()
  })
})

describe('blockHorizontalScrollPlugin', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('为长且宽的代码块渲染视口吸底浮动滚动条，拖拽滑块与点击轨道均同步更新 scrollLeft', () => {
    const md = '```ts\n' + 'const veryLongVariableName = "abcdefghij".repeat(20);\n'.repeat(30) + '```'
    const { scrollHost, view, cleanup } = mountEditorView(md)
    try {
      const pre = view.dom.querySelector('pre') as HTMLElement
      expect(pre).not.toBeNull()
      const metrics = setScrollMetrics(pre, {
        scrollWidth: 1440,
        clientWidth: 720,
        rect: makeRect(40, 140, 720, 1200),
      })

      vi.advanceTimersToNextFrame()

      const bar = scrollHost.querySelector<HTMLDivElement>('.velo-hscroll-bar')!
      const thumb = scrollHost.querySelector<HTMLDivElement>('.velo-hscroll-thumb')!
      expect(bar).not.toBeNull()
      expect(bar.dataset.pinned).toBe('true')
      expect(bar.style.top).toBe(`${600 - BAR_HEIGHT - BOTTOM_PIN_GAP}px`)

      // 拖拽滑块向右移动 100px → scrollLeft 同步右移
      const barLeft = Number.parseFloat(bar.style.left)
      const barWidth = Number.parseFloat(bar.style.width)
      bar.getBoundingClientRect = () => makeRect(582, barLeft, barWidth, BAR_HEIGHT)

      thumb.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: barLeft + 20, bubbles: true }))
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: barLeft + 120, bubbles: true }))
      expect(metrics.getScrollLeft()).toBeGreaterThan(150)
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: barLeft + 120, bubbles: true }))

      // 点击轨道右侧空白区域 → 跳转到右侧
      bar.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: barLeft + barWidth - 10, bubbles: true }))
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: barLeft + barWidth - 10, bubbles: true }))
      expect(metrics.getScrollLeft()).toBeCloseTo(720, 0)

      // 滚到底部使块底进入视口 → 退出吸底态并贴合块底
      metrics.setRect(makeRect(-700, 140, 720, 1100))
      scrollHost.dispatchEvent(new Event('scroll'))
      expect(bar.dataset.pinned).toBe('false')
      expect(bar.style.top).toBe(`${400 - BAR_HEIGHT - PRE_DOCK_INSET}px`)

      // 开启自动换行后不再溢出 → 浮动滚动条自动移除
      pre.dataset.veloWrap = 'true'
      scrollHost.dispatchEvent(new Event('scroll'))
      expect(scrollHost.querySelector('.velo-hscroll-bar')).toBeNull()
    }
    finally {
      cleanup()
    }
  })

  it('Shift + 滚轮在溢出块内原地横向滚动并阻止竖向穿透，未按 Shift 或按 Ctrl 时不拦截', () => {
    const md = '```ts\nconst longLine = "0123456789".repeat(30)\n```'
    const { view, cleanup } = mountEditorView(md)
    try {
      const pre = view.dom.querySelector('pre') as HTMLElement
      const code = pre.querySelector('code') as HTMLElement
      const metrics = setScrollMetrics(pre, {
        scrollWidth: 1600,
        clientWidth: 720,
        rect: makeRect(40, 140, 720, 200),
      })

      // Shift + 垂直滚轮（deltaY）→ 右滚且 preventDefault
      const ev1 = new WheelEvent('wheel', { deltaY: 120, shiftKey: true, bubbles: true, cancelable: true })
      code.dispatchEvent(ev1)
      expect(ev1.defaultPrevented).toBe(true)
      expect(metrics.getScrollLeft()).toBe(120)

      // 驱动提前映射成 deltaX 的场景同样生效
      const ev2 = new WheelEvent('wheel', { deltaX: 80, deltaY: 0, shiftKey: true, bubbles: true, cancelable: true })
      code.dispatchEvent(ev2)
      expect(ev2.defaultPrevented).toBe(true)
      expect(metrics.getScrollLeft()).toBe(200)

      // 未按 Shift → 不拦截
      const ev3 = new WheelEvent('wheel', { deltaY: 100, shiftKey: false, bubbles: true, cancelable: true })
      code.dispatchEvent(ev3)
      expect(ev3.defaultPrevented).toBe(false)
      expect(metrics.getScrollLeft()).toBe(200)

      // Ctrl + Shift + 滚轮（缩放组合）→ 不拦截
      const ev4 = new WheelEvent('wheel', { deltaY: 100, shiftKey: true, ctrlKey: true, bubbles: true, cancelable: true })
      code.dispatchEvent(ev4)
      expect(ev4.defaultPrevented).toBe(false)
      expect(metrics.getScrollLeft()).toBe(200)
    }
    finally {
      cleanup()
    }
  })

  it('code_block 内左键拖选越过右缘时持续自动右滚并扩展选区，松手后停止', () => {
    const longLine = 'const item = "abcdefghijklmnopqrstuvwxyz0123456789".repeat(4)'
    const md = '```ts\n' + longLine + '\n```'
    const { view, cleanup } = mountEditorView(md)
    try {
      const pre = view.dom.querySelector('pre') as HTMLElement
      const code = pre.querySelector('code') as HTMLElement
      const metrics = setScrollMetrics(pre, {
        scrollWidth: 1500,
        clientWidth: 720,
        rect: makeRect(60, 140, 720, 120),
      })

      // 模拟 posAtCoords 随 scrollLeft 推进返回更靠右的字符位置
      vi.spyOn(view, 'posAtCoords').mockImplementation((coords) => {
        if (coords.left > 860 || coords.left < 140) return null
        const contentOffset = Math.round((coords.left - 140 + metrics.getScrollLeft()) / 8)
        const maxPos = view.state.doc.content.size - 1
        return { pos: Math.min(maxPos, Math.max(1, 1 + contentOffset)), inside: 0, affinity: 0 as const }
      })

      // 按下（clientX = 200 → 锚点 pos = 9）并向右拖出 <pre> 右边界（clientX = 920 > 860）
      code.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 90, bubbles: true }))
      const anchorPos = view.state.selection.anchor
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 920, clientY: 90, bubbles: true }))

      vi.advanceTimersByTime(100)
      const scrolledAfter100ms = metrics.getScrollLeft()
      expect(scrolledAfter100ms).toBeGreaterThan(60)
      expect(view.state.selection.anchor).toBe(anchorPos)
      expect(view.state.selection.head).toBeGreaterThan(anchorPos)

      // 继续按住再推进几帧，scrollLeft 与选区持续向右延伸
      const prevHead = view.state.selection.head
      vi.advanceTimersByTime(100)
      expect(metrics.getScrollLeft()).toBeGreaterThan(scrolledAfter100ms)
      expect(view.state.selection.head).toBeGreaterThanOrEqual(prevHead)

      // 松手后停止自动滚动
      const finalScroll = metrics.getScrollLeft()
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 920, clientY: 90, bubbles: true }))
      vi.advanceTimersByTime(100)
      expect(metrics.getScrollLeft()).toBe(finalScroll)
    }
    finally {
      cleanup()
    }
  })

  it('只读模式下 code_block 拖选越过右缘同样支持自动横滚与选区扩展', () => {
    const md = '```ts\n' + 'const readOnlyCode = "0123456789".repeat(15)\n' + '```'
    const { view, cleanup } = mountEditorView(md, [], { editable: false })
    try {
      const pre = view.dom.querySelector('pre') as HTMLElement
      const metrics = setScrollMetrics(pre, {
        scrollWidth: 1400,
        clientWidth: 720,
        rect: makeRect(60, 140, 720, 100),
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)))
      vi.spyOn(view, 'posAtCoords').mockImplementation(() => ({
        pos: Math.min(view.state.doc.content.size - 1, 10 + Math.floor(metrics.getScrollLeft() / 5)),
        inside: 0,
        affinity: 0 as const,
      }))

      pre.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 90, bubbles: true }))
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 910, clientY: 90, bubbles: true }))
      vi.advanceTimersByTime(80)

      expect(metrics.getScrollLeft()).toBeGreaterThan(15)
      expect(view.state.selection.head).toBeGreaterThan(4)
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 910, clientY: 90, bubbles: true }))
    }
    finally {
      cleanup()
    }
  })

  it('宽表格跨列拖选越过右缘时自动横滚并升级为 CellSelection', () => {
    const md = [
      '| C1 | C2 | C3 | C4 |',
      '| --- | --- | --- | --- |',
      '| A1 | A2 | A3 | A4 |',
    ].join('\n')
    const { view, cleanup } = mountEditorView(md, [
      createTableColumnResizePlugin(),
      tableEditing(),
    ])
    try {
      const wrapper = view.dom.querySelector('.tableWrapper') as HTMLElement
      expect(wrapper).not.toBeNull()
      const metrics = setScrollMetrics(wrapper, {
        scrollWidth: 1600,
        clientWidth: 720,
        rect: makeRect(60, 140, 720, 180),
      })

      // 收集第 2 行各单元格内部位置（每个单元格 400px 宽）
      const rowCells = Array.from(wrapper.querySelectorAll('tr')[1].querySelectorAll('td'))
      const cellPositions = rowCells.map((td) => view.posAtDOM(td, 0))
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cellPositions[0] + 1)))

      vi.spyOn(view, 'posAtCoords').mockImplementation((coords) => {
        if (coords.left > 860 || coords.left < 140) return null
        const virtualX = coords.left - 140 + metrics.getScrollLeft()
        const colIdx = Math.min(cellPositions.length - 1, Math.max(0, Math.floor(virtualX / 400)))
        return { pos: cellPositions[colIdx] + 1, inside: cellPositions[colIdx], affinity: 0 as const }
      })

      rowCells[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 180, clientY: 150, bubbles: true }))
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 930, clientY: 150, bubbles: true }))
      vi.advanceTimersByTime(120)

      expect(metrics.getScrollLeft()).toBeGreaterThan(60)
      expect(view.state.selection).toBeInstanceOf(CellSelection)
      const cellSel = view.state.selection as CellSelection
      expect(cellSel.$headCell.pos).toBeGreaterThan(cellSel.$anchorCell.pos)

      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 930, clientY: 150, bubbles: true }))
    }
    finally {
      cleanup()
    }
  })

  it('Front Matter 内超长行支持吸底滚动条、Shift+滚轮与拖选自动横滚', () => {
    const md = '---\ndescription: ' + 'long-yaml-value-'.repeat(20) + '\n---\n\n正文'
    const { scrollHost, view, cleanup } = mountEditorView(md, [frontmatterNodeViewPlugin])
    try {
      const pre = view.dom.querySelector('.velo-frontmatter pre') as HTMLElement
      expect(pre).not.toBeNull()
      const metrics = setScrollMetrics(pre, {
        scrollWidth: 1500,
        clientWidth: 720,
        rect: makeRect(40, 140, 720, 1200),
      })

      vi.advanceTimersToNextFrame()
      const bar = scrollHost.querySelector<HTMLDivElement>('.velo-hscroll-bar')
      expect(bar).not.toBeNull()
      expect(bar!.dataset.pinned).toBe('true')

      // Shift + 滚轮横滚
      const wheelEv = new WheelEvent('wheel', { deltaY: 100, shiftKey: true, bubbles: true, cancelable: true })
      pre.dispatchEvent(wheelEv)
      expect(wheelEv.defaultPrevented).toBe(true)
      expect(metrics.getScrollLeft()).toBe(100)

      // 拖选越过右缘自动继续向右滚动并扩展选区
      vi.spyOn(view, 'posAtCoords').mockImplementation((coords) => {
        if (coords.left > 860 || coords.left < 140) return null
        const offset = Math.round((coords.left - 140 + metrics.getScrollLeft()) / 8)
        return { pos: Math.min(view.state.doc.firstChild!.content.size, Math.max(1, 1 + offset)), inside: 0, affinity: 0 as const }
      })

      pre.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 200, clientY: 90, bubbles: true }))
      const anchorPos = view.state.selection.anchor
      document.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 920, clientY: 90, bubbles: true }))
      vi.advanceTimersByTime(100)

      expect(metrics.getScrollLeft()).toBeGreaterThan(150)
      expect(view.state.selection.anchor).toBe(anchorPos)
      expect(view.state.selection.head).toBeGreaterThan(anchorPos)
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 920, clientY: 90, bubbles: true }))
    }
    finally {
      cleanup()
    }
  })

  it('开启行号 gutter 时向左拖入行号区即触发向左自动滚动', () => {
    const leftEdgeWithGutter = 140 + 64
    expect(computeDragScrollDelta(180, leftEdgeWithGutter, 860, 200, 700, 16.67)).toBeLessThan(0)
    // 未滚动到底（scrollLeft = 0）时向左不产生负增量
    expect(computeDragScrollDelta(180, leftEdgeWithGutter, 860, 0, 700, 16.67)).toBe(0)
    // 在容器中部安全区不滚动
    expect(computeDragScrollDelta(500, leftEdgeWithGutter, 860, 200, 700, 16.67)).toBe(0)
  })

  it('溢出代码块与表格同步渲染左右边缘渐隐/内阴影并随横滚更新显隐', () => {
    const md = [
      '```ts',
      'const longLine = "0123456789".repeat(25)',
      '```',
      '',
      '| C1 | C2 | C3 |',
      '| --- | --- | --- |',
      '| A1 | A2 | A3 |',
    ].join('\n')
    const { scrollHost, view, cleanup } = mountEditorView(md, [
      createTableColumnResizePlugin(),
      tableEditing(),
    ])
    try {
      const pre = view.dom.querySelector('pre') as HTMLElement
      const wrapper = view.dom.querySelector('.tableWrapper') as HTMLElement
      const preMetrics = setScrollMetrics(pre, {
        scrollWidth: 1440,
        clientWidth: 720,
        rect: makeRect(40, 140, 720, 180),
      })
      setScrollMetrics(wrapper, {
        scrollLeft: 200,
        scrollWidth: 1440,
        clientWidth: 720,
        rect: makeRect(260, 140, 720, 200),
      })

      vi.advanceTimersToNextFrame()

      const fadeLayer = scrollHost.querySelector('.velo-hscroll-fade-layer')
      expect(fadeLayer).not.toBeNull()

      const codeLeft = fadeLayer!.querySelector<HTMLDivElement>('.velo-hscroll-edge[data-kind="code"][data-side="left"]')!
      const codeRight = fadeLayer!.querySelector<HTMLDivElement>('.velo-hscroll-edge[data-kind="code"][data-side="right"]')!
      expect(codeLeft.dataset.visible).toBe('false')
      expect(codeRight.dataset.visible).toBe('true')
      expect(codeLeft.style.borderTopLeftRadius).toBe(`${PRE_CORNER_RADIUS}px`)

      const tableLeft = fadeLayer!.querySelector<HTMLDivElement>('.velo-hscroll-edge[data-kind="table"][data-side="left"]')!
      const tableRight = fadeLayer!.querySelector<HTMLDivElement>('.velo-hscroll-edge[data-kind="table"][data-side="right"]')!
      expect(tableLeft.dataset.visible).toBe('true')
      expect(tableRight.dataset.visible).toBe('true')
      expect(tableLeft.style.width).toBe(`${TABLE_FADE_WIDTH}px`)

      // 代码块滚到中段 → 左右渐隐同时显现；滚到最右端 → 右侧渐隐淡出
      pre.scrollLeft = 360
      pre.dispatchEvent(new Event('scroll', { bubbles: false }))
      expect(preMetrics.getScrollLeft()).toBe(360)
      expect(codeLeft.dataset.visible).toBe('true')
      expect(codeRight.dataset.visible).toBe('true')

      pre.scrollLeft = 720
      pre.dispatchEvent(new Event('scroll', { bubbles: false }))
      expect(codeLeft.dataset.visible).toBe('true')
      expect(codeRight.dataset.visible).toBe('false')

      // 代码块开启换行后不再溢出 → 对应边缘渐隐移除，表格内阴影仍保留
      pre.dataset.veloWrap = 'true'
      scrollHost.dispatchEvent(new Event('scroll'))
      expect(fadeLayer!.querySelector('.velo-hscroll-edge[data-kind="code"]')).toBeNull()
      expect(fadeLayer!.querySelectorAll('.velo-hscroll-edge[data-kind="table"]')).toHaveLength(2)
    }
    finally {
      cleanup()
    }
  })
})

describe('computeEdgeFadeGeometry', () => {
  const vpRect = { top: 0, bottom: 600, left: 0, right: 1000 }

  it('按 scrollLeft 精确计算显隐与代码块外角圆角，并在视口裁切边界处清零圆角', () => {
    const startGeom = computeEdgeFadeGeometry({
      blockRect: { top: 100, bottom: 300, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 0,
      scrollWidth: 1440,
      clientWidth: 720,
      leftInset: 0,
    })
    expect(startGeom).not.toBeNull()
    expect(startGeom!.top).toBe(100)
    expect(startGeom!.height).toBe(200)
    expect(startGeom!.leftEdge).toEqual({
      left: 140,
      width: CODE_FADE_WIDTH,
      visible: false,
      topRadius: PRE_CORNER_RADIUS,
      bottomRadius: PRE_CORNER_RADIUS,
    })
    expect(startGeom!.rightEdge).toEqual({
      left: 860 - CODE_FADE_WIDTH,
      width: CODE_FADE_WIDTH,
      visible: true,
      topRadius: PRE_CORNER_RADIUS,
      bottomRadius: PRE_CORNER_RADIUS,
    })

    // 块上下跨出视口时纵向严格裁切在视口范围内且上下圆角清零，便于 ScrollEdgeFade 统一收口
    const clippedGeom = computeEdgeFadeGeometry({
      blockRect: { top: -80, bottom: 900, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 300,
      scrollWidth: 1440,
      clientWidth: 720,
      leftInset: 0,
    })
    expect(clippedGeom!.top).toBe(0)
    expect(clippedGeom!.height).toBe(600)
    expect(clippedGeom!.leftEdge.visible).toBe(true)
    expect(clippedGeom!.rightEdge.visible).toBe(true)
    expect(clippedGeom!.leftEdge.topRadius).toBe(0)
    expect(clippedGeom!.leftEdge.bottomRadius).toBe(0)
    expect(clippedGeom!.rightEdge.topRadius).toBe(0)
    expect(clippedGeom!.rightEdge.bottomRadius).toBe(0)
  })

  it('代码块开启行号时左侧渐隐紧贴分割线右缘且不带圆角，表格使用内阴影宽度与直角', () => {
    const gutterGeom = computeEdgeFadeGeometry({
      blockRect: { top: 80, bottom: 320, left: 140, right: 860 },
      vpRect,
      isTable: false,
      scrollLeft: 120,
      scrollWidth: 1440,
      clientWidth: 720,
      leftInset: 52,
    })
    expect(gutterGeom!.leftEdge.left).toBe(140 + 52)
    expect(gutterGeom!.leftEdge.topRadius).toBe(0)
    expect(gutterGeom!.leftEdge.bottomRadius).toBe(0)
    expect(gutterGeom!.rightEdge.topRadius).toBe(PRE_CORNER_RADIUS)

    const tableGeom = computeEdgeFadeGeometry({
      blockRect: { top: 80, bottom: 320, left: 140, right: 860 },
      vpRect,
      isTable: true,
      scrollLeft: 720,
      scrollWidth: 1440,
      clientWidth: 720,
      leftInset: 0,
    })
    expect(tableGeom!.leftEdge.width).toBe(TABLE_FADE_WIDTH)
    expect(tableGeom!.leftEdge.visible).toBe(true)
    expect(tableGeom!.rightEdge.visible).toBe(false)
    expect(tableGeom!.leftEdge.topRadius).toBe(0)
    expect(tableGeom!.rightEdge.topRadius).toBe(0)
  })
})
