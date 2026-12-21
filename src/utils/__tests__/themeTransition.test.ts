import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import {
  isThemeTransitionActive,
  runThemeTransition,
  suppressThemeTransitions,
} from '../themeTransition'

interface Deferred<T = void> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mockReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? reduced : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
}

describe('themeTransition', () => {
  const originalStartViewTransitionDesc = Object.getOwnPropertyDescriptor(document, 'startViewTransition')
  const originalRaf = window.requestAnimationFrame
  const originalMatchMedia = window.matchMedia
  let rafQueue: FrameRequestCallback[] = []

  function setStartViewTransition(fn: unknown): void {
    if (fn === undefined) {
      Object.defineProperty(document, 'startViewTransition', {
        configurable: true,
        writable: true,
        value: undefined,
      })
    }
    else {
      Object.defineProperty(document, 'startViewTransition', {
        configurable: true,
        writable: true,
        value: fn,
      })
    }
  }

  beforeEach(() => {
    document.documentElement.className = ''
    rafQueue = []
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    mockReducedMotion(false)
    setStartViewTransition(undefined)
  })

  afterEach(() => {
    document.documentElement.className = ''
    window.requestAnimationFrame = originalRaf
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    })
    if (originalStartViewTransitionDesc) {
      Object.defineProperty(document, 'startViewTransition', originalStartViewTransitionDesc)
    }
    else {
      Reflect.deleteProperty(document, 'startViewTransition')
    }
  })

  function stepRaf(): void {
    const callbacks = rafQueue.splice(0, rafQueue.length)
    for (const cb of callbacks) cb(performance.now())
  }

  it('无 startViewTransition 时降级为方案 A：加锁 → nextTick + 两帧 rAF 后释放', async () => {
    let applied = false
    let activeDuringApply = false
    runThemeTransition(() => {
      applied = true
      activeDuringApply = isThemeTransitionActive()
      document.documentElement.classList.add('dark')
    })

    expect(applied).toBe(true)
    expect(activeDuringApply).toBe(true)
    expect(isThemeTransitionActive()).toBe(false)
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)

    await flushMicrotasks()
    // 第 1 帧 rAF 前尚未解锁
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)
    stepRaf()
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)
    // 第 2 帧 rAF 完成后释放
    stepRaf()
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)
  })

  it('支持 startViewTransition 时：先截旧快照，回调内加锁更新，finished 后释放', async () => {
    const finished = createDeferred()
    let capturedCallback: (() => void | Promise<void>) | null = null
    const startViewTransition = vi.fn((cb: () => void | Promise<void>) => {
      capturedCallback = cb
      return {
        ready: Promise.resolve(),
        updateCallbackDone: Promise.resolve(),
        finished: finished.promise,
      }
    })
    setStartViewTransition(startViewTransition)

    let applied = false
    runThemeTransition(() => {
      applied = true
      expect(document.documentElement.classList.contains('theme-switching')).toBe(true)
      expect(isThemeTransitionActive()).toBe(true)
    })

    // startViewTransition 调用瞬间尚未执行回调（旧快照捕获取得完整旧主题）
    expect(startViewTransition).toHaveBeenCalledTimes(1)
    expect(applied).toBe(false)
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)

    await capturedCallback!()
    expect(applied).toBe(true)
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)

    finished.resolve()
    await flushMicrotasks()
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)
  })

  it('开启 prefers-reduced-motion 时跳过 View Transition，直接走方案 A 零闪烁瞬切', async () => {
    mockReducedMotion(true)
    const startViewTransition = vi.fn()
    setStartViewTransition(startViewTransition)

    let applied = false
    runThemeTransition(() => {
      applied = true
    })

    expect(startViewTransition).not.toHaveBeenCalled()
    expect(applied).toBe(true)
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)

    await flushMicrotasks()
    stepRaf()
    stepRaf()
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)
  })

  it('快速连切时，前一次被中止的 transition 不得误删当前轮次的 theme-switching 锁类', async () => {
    const firstReady = createDeferred()
    const firstFinished = createDeferred()
    const secondFinished = createDeferred()
    const transitions = [
      { ready: firstReady.promise, finished: firstFinished.promise },
      { ready: Promise.resolve(), finished: secondFinished.promise },
    ]
    const callbacks: Array<() => void | Promise<void>> = []
    setStartViewTransition(vi.fn(
      (cb: () => void | Promise<void>) => {
        callbacks.push(cb)
        return transitions.shift()!
      },
    ))

    runThemeTransition(() => {})
    await callbacks[0]()
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)

    // 紧接着发起第二次切换，模拟浏览器跳过第一次（AbortError）
    runThemeTransition(() => {})
    await callbacks[1]()
    firstReady.reject(new DOMException('Skipped', 'AbortError'))
    firstFinished.reject(new DOMException('Skipped', 'AbortError'))
    await flushMicrotasks()

    // 第二次尚未结束，锁类必须保持
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)

    secondFinished.resolve()
    await flushMicrotasks()
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)
  })

  it('suppressThemeTransitions 可单独作为兜底瞬切锁工作', async () => {
    let applied = false
    suppressThemeTransitions(() => {
      applied = true
    })
    expect(applied).toBe(true)
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)
    await flushMicrotasks()
    stepRaf()
    stepRaf()
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)
  })
})
