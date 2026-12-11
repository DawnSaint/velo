import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachVeloScroll, detachVeloScroll, vVeloScroll } from '../veloScroll'

function makeTransitionEvent(type: 'transitionrun' | 'transitionend' | 'transitioncancel', propertyName: string): Event {
  const ev = new Event(type, { bubbles: true })
  Object.defineProperty(ev, 'propertyName', { value: propertyName })
  return ev
}

function setupScrollableDom(initialRight: number) {
  const aside = document.createElement('aside')
  const el = document.createElement('div')
  aside.appendChild(el)
  document.body.appendChild(aside)

  let rectRight = initialRight
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1000 })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 400 })
  Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 0 })
  el.getBoundingClientRect = () => ({
    top: 100,
    left: rectRight - 260,
    right: rectRight,
    bottom: 500,
    width: 260,
    height: 400,
    x: rectRight - 260,
    y: 100,
    toJSON: () => ({}),
  })

  return {
    aside,
    el,
    setRight(nextRight: number) {
      rectRight = nextRight
    },
  }
}

describe('veloScroll', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('recomputes thumb position on mouseenter after container moves without resizing', () => {
    const { el, setRight } = setupScrollableDom(248)
    attachVeloScroll(el)
    vi.advanceTimersToNextFrame()

    const thumb = el.querySelector<HTMLDivElement>('.velo-scroll-thumb')!
    expect(thumb).not.toBeNull()
    expect(thumb.style.left).toBe('240px')

    // 模拟 Zen 模式侧栏从 -left-3 移到 left-3(右移 24px,宽高不变)
    setRight(272)
    el.dispatchEvent(new MouseEvent('mouseenter'))

    expect(thumb.style.left).toBe('264px')

    detachVeloScroll(el)
  })

  it('tracks visible thumb across ancestor position CSS transition and settles on transitionend', () => {
    const { aside, el, setRight } = setupScrollableDom(248)
    attachVeloScroll(el)
    vi.advanceTimersToNextFrame()

    const thumb = el.querySelector<HTMLDivElement>('.velo-scroll-thumb')!

    // 侧栏开始 left transition,鼠标在过渡中途进入
    aside.dispatchEvent(makeTransitionEvent('transitionrun', 'left'))
    setRight(256)
    el.dispatchEvent(new MouseEvent('mouseenter'))
    expect(thumb.style.left).toBe('248px')

    // 过渡推进到终点,逐帧与 transitionend 均应将 thumb 同步到最新右缘
    setRight(272)
    vi.advanceTimersToNextFrame()
    expect(thumb.style.left).toBe('264px')

    aside.dispatchEvent(makeTransitionEvent('transitionend', 'left'))
    vi.advanceTimersToNextFrame()
    expect(thumb.style.left).toBe('264px')

    detachVeloScroll(el)
  })

  it('ignores non-position transitions and cleans up listeners on detach', () => {
    const { aside, el, setRight } = setupScrollableDom(248)
    attachVeloScroll(el)
    vi.advanceTimersToNextFrame()

    const thumb = el.querySelector<HTMLDivElement>('.velo-scroll-thumb')!
    setRight(272)
    aside.dispatchEvent(makeTransitionEvent('transitionend', 'opacity'))
    vi.advanceTimersToNextFrame()
    expect(thumb.style.left).toBe('240px')

    detachVeloScroll(el)
    expect(el.querySelector('.velo-scroll-thumb')).toBeNull()
    expect(() => aside.dispatchEvent(makeTransitionEvent('transitionend', 'left'))).not.toThrow()
  })

  it('insets thumb vertically inside rounded borders so it never clips over curved corners', () => {
    const { el } = setupScrollableDom(248)
    el.style.borderTopRightRadius = '12px'
    el.style.borderBottomRightRadius = '12px'
    el.style.border = '1px solid #ccc'
    attachVeloScroll(el)
    vi.advanceTimersToNextFrame()

    const thumb = el.querySelector<HTMLDivElement>('.velo-scroll-thumb')!
    // borderTop(1) + ceil(12 * 0.65 = 8) = 9px inset from rect.top(100)
    expect(thumb.style.top).toBe('109px')
    // borderRight(1) + THUMB_WIDTH(6) + THUMB_GAP(2) = 9px inset from rect.right(248)
    expect(thumb.style.left).toBe('239px')

    // 滚到底部时底部也留出同样 9px 退让（rect.bottom = 500 → thumb bottom = 491）
    el.scrollTop = 600
    el.dispatchEvent(new Event('scroll'))
    vi.advanceTimersToNextFrame()
    const top = Number.parseFloat(thumb.style.top)
    const height = Number.parseFloat(thumb.style.height)
    expect(Math.round(top + height)).toBe(491)

    detachVeloScroll(el)
  })

  it('keeps .velo-scroll class on directive unmount so leaving transitions do not flash native scrollbars', () => {
    const { el } = setupScrollableDom(248)
    const mounted = typeof vVeloScroll === 'object' ? vVeloScroll.mounted : undefined
    const unmounted = typeof vVeloScroll === 'object' ? vVeloScroll.unmounted : undefined

    mounted?.(el, { value: undefined } as never, null as never, null as never)
    expect(el.classList.contains('velo-scroll')).toBe(true)
    expect(el.querySelector('.velo-scroll-thumb')).not.toBeNull()

    unmounted?.(el, { value: undefined } as never, null as never, null as never)
    expect(el.querySelector('.velo-scroll-thumb')).toBeNull()
    expect(el.classList.contains('velo-scroll')).toBe(true)
  })
})
