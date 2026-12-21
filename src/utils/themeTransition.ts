import { nextTick } from 'vue'

const THEME_SWITCHING_CLASS = 'theme-switching'

interface ViewTransitionLike {
  ready?: Promise<unknown>
  updateCallbackDone?: Promise<unknown>
  finished: Promise<unknown>
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (cb: () => void | Promise<void>) => ViewTransitionLike
}

// 递增序列号：快速连点切主题时，早先被跳过或滞后的回调不得误删当前轮次的锁类。
let transitionSeq = 0
let activeTransitionDepth = 0

/** 当前是否处于主题切换事务内（供 App.vue darkMode watcher 判断是否已加锁）。 */
export function isThemeTransitionActive(): boolean {
  return activeTransitionDepth > 0
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 强制同步样式计算，让整棵 DOM 树在 `transition: none` 生效期内提交新主题目标色值。 */
function flushComputedStyles(root: HTMLElement): void {
  void getComputedStyle(root).opacity
  void root.offsetHeight
}

function scheduleRelease(root: HTMLElement, seq: number): void {
  const release = () => {
    if (seq === transitionSeq) {
      root.classList.remove(THEME_SWITCHING_CLASS)
    }
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(release))
  }
  else {
    release()
  }
}

/**
 * 方案 A（零闪烁瞬切锁）：
 * 切主题瞬间挂 `html.theme-switching` 禁用全局 CSS transition，待 Vue DOM patch 与
 * 浏览器样式重算完成后在下一绘制帧释放锁类，保留平时所有控件的 hover / 点击过渡。
 */
export function suppressThemeTransitions(applyChange: () => void): void {
  if (typeof document === 'undefined') {
    applyChange()
    return
  }
  const root = document.documentElement
  const seq = ++transitionSeq
  activeTransitionDepth++
  root.classList.add(THEME_SWITCHING_CLASS)
  try {
    applyChange()
  }
  finally {
    activeTransitionDepth--
  }
  void nextTick().then(() => {
    flushComputedStyles(root)
    scheduleRelease(root, seq)
  })
}

/**
 * 方案 A + View Transitions API 渐进增强：
 * - 支持 `document.startViewTransition` 且用户未开启减少动效时：先截旧主题快照，
 *   回调内加 `theme-switching` 锁应用变更并等待 Vue patch + 样式 flush 后截新主题快照，
 *   由浏览器对前后整页快照执行统一 cross-fade。
 * - 不支持 View Transitions 或开启减少动效时：自动降级为方案 A 零闪烁瞬切。
 */
export function runThemeTransition(applyChange: () => void): void {
  if (typeof document === 'undefined') {
    applyChange()
    return
  }
  const doc = document as DocumentWithViewTransition
  if (typeof doc.startViewTransition !== 'function' || prefersReducedMotion()) {
    suppressThemeTransitions(applyChange)
    return
  }

  const root = doc.documentElement
  const seq = ++transitionSeq
  let transition: ViewTransitionLike
  try {
    transition = doc.startViewTransition(async () => {
      activeTransitionDepth++
      root.classList.add(THEME_SWITCHING_CLASS)
      try {
        applyChange()
        await nextTick()
        flushComputedStyles(root)
      }
      finally {
        activeTransitionDepth--
      }
    })
  }
  catch {
    suppressThemeTransitions(applyChange)
    return
  }

  // 快速连切时浏览器会以 AbortError 跳过前一次 transition，静默吞掉防控制台未捕获拒绝。
  transition.ready?.catch(() => {})
  transition.updateCallbackDone?.catch(() => {})
  void transition.finished.catch(() => {}).finally(() => {
    if (seq === transitionSeq) {
      root.classList.remove(THEME_SWITCHING_CLASS)
    }
  })
}
