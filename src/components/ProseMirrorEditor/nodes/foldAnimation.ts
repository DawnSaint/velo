// 编辑器内折叠 / 展开过渡动效（WAAPI + 外部惰性幕布）。
//
// 设计约束:
// - **保持 ProseMirror 折叠状态同步**: 所有 dispatch 都在点击当帧同步完成，
//   绝不延迟 collapsedSet / velo-folded，不干扰光标、编辑、选区与测试断言。
// - **零 PM DOM 属性突变**: 对 ProseMirror 管理的节点只走 WAAPI 关键帧
//   （含 overflow / visibility / clipPath / marginBottom / paddingBottom / height），
//   绝不直接改写其 `element.style`，避免触发 DOMObserver 的 attributes 突变重绘。
// - **外部幕布脱离 view.dom**: heading / list_item / mermaid 折叠时的内容快照
//   挂在 `view.dom.parentElement`（.velo-editor-mount，仍在 .velo-editor 内以复用
//   排版样式，但在 .ProseMirror 之外不进入 DOMObserver 子树）。
// - **尊重减少动画偏好**: `prefers-reduced-motion: reduce` 或非浏览器测试环境下
//   自动降级为无动画同步切换。

import type { EditorView } from 'prosemirror-view'

export const FOLD_ANIM_DURATION_MS = 200
export const FOLD_ANIM_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function maxFoldAnimHeight(): number {
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800
  return Math.max(vh * 0.75, 480)
}

function supportsWaapi(el: Node | null | undefined): el is HTMLElement {
  return el instanceof HTMLElement && typeof el.animate === 'function'
}

/** 单容器块级折叠/展开（code_block / frontmatter 共用）。
 *  - 展开态在关键帧内附带 `overflow: hidden` 做竖向裁切，零 DOM style 突变；
 *  - 折叠态不加 `overflow: hidden`，避免裁切位于 `left: -28px` 的左侧 gutter 折叠按钮。 */
export function animateBlockFold(
  target: HTMLElement | null,
  beforeHeight: number,
  nextCollapsed: boolean,
): Animation | null {
  if (prefersReducedMotion() || !supportsWaapi(target)) return null
  const afterHeight = target.getBoundingClientRect().height
  if (beforeHeight <= 0 || afterHeight <= 0 || Math.abs(beforeHeight - afterHeight) < 2) {
    return null
  }
  const cap = maxFoldAnimHeight()
  const fromH = nextCollapsed ? Math.min(beforeHeight, cap) : beforeHeight
  const toH = nextCollapsed ? afterHeight : Math.min(afterHeight, cap)
  if (Math.abs(fromH - toH) < 2) return null

  const keyframes: Keyframe[] = nextCollapsed
    ? [{ height: `${fromH}px` }, { height: `${toH}px` }]
    : [
        { height: `${fromH}px`, overflow: 'hidden' },
        { height: `${toH}px`, overflow: 'hidden' },
      ]

  return target.animate(keyframes, {
    duration: FOLD_ANIM_DURATION_MS,
    easing: FOLD_ANIM_EASING,
  })
}

// ============================================================
//  View 级活跃动画注册表（支持快速连点 / 编辑中断 / 销毁清理）
// ============================================================

const activeCleanups = new WeakMap<EditorView, Set<() => void>>()

function registerCleanup(view: EditorView, cleanup: () => void): () => void {
  let set = activeCleanups.get(view)
  if (!set) {
    set = new Set()
    activeCleanups.set(view, set)
  }
  let done = false
  const run = () => {
    if (done) return
    done = true
    set?.delete(run)
    cleanup()
  }
  set.add(run)
  return run
}

/** 取消指定 EditorView 上所有进行中的区段折叠/展开动画并移除幕布。 */
export function cancelFoldAnimations(view: EditorView): void {
  const set = activeCleanups.get(view)
  if (!set || set.size === 0) return
  for (const run of Array.from(set)) {
    run()
  }
}

// ============================================================
//  惰性外部幕布工具
// ============================================================

function stripIds(root: Element): void {
  if (root.hasAttribute('id')) root.removeAttribute('id')
  root.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'))
}

function getMountHost(view: EditorView): HTMLElement | null {
  const parent = view.dom.parentElement
  if (!(parent instanceof HTMLElement) || !parent.isConnected) return null
  if (typeof getComputedStyle === 'function' && getComputedStyle(parent).position === 'static') {
    return null
  }
  return parent
}

/** 为一组同级可见元素构造位于 `mountHost` 内的惰性快照幕布。
 *  只克隆落入 `[clipTop, clipTop + maxHeight)` 的可见元素，避免长章节整章克隆。 */
function buildCurtain(
  elements: HTMLElement[],
  mountHost: HTMLElement,
  clipTop: number,
  maxHeight: number,
): HTMLDivElement | null {
  const mountRect = mountHost.getBoundingClientRect()
  const curtain = document.createElement('div')
  curtain.className = 'velo-fold-curtain'
  curtain.setAttribute('aria-hidden', 'true')
  curtain.style.top = `${clipTop - mountRect.top}px`

  let count = 0
  for (const el of elements) {
    const rect = el.getBoundingClientRect()
    if (rect.height <= 0 || rect.width <= 0) continue
    if (rect.top >= clipTop + maxHeight) break

    const slot = document.createElement('div')
    slot.className = 'velo-fold-curtain-slot'
    slot.style.top = `${rect.top - clipTop}px`
    slot.style.left = `${rect.left - mountRect.left}px`
    slot.style.width = `${rect.width}px`
    slot.style.height = `${rect.height}px`

    const clone = el.cloneNode(true) as HTMLElement
    stripIds(clone)
    clone.style.margin = '0'
    slot.appendChild(clone)

    // 折叠态代码块卡片样式依赖 `:has(+ pre.velo-folded)`，需连同占位 pre 一起克隆
    if (
      el.classList.contains('velo-code-header-widget')
      && el.nextElementSibling instanceof HTMLElement
      && el.nextElementSibling.tagName === 'PRE'
      && el.nextElementSibling.classList.contains('velo-folded')
    ) {
      const dummyPre = document.createElement('pre')
      dummyPre.className = 'velo-folded'
      slot.appendChild(dummyPre)
    }

    curtain.appendChild(slot)
    count++
  }

  return count > 0 ? curtain : null
}

function collectHeadingSiblings(
  triggerEl: HTMLElement,
  stopSentinel: HTMLElement | null,
): HTMLElement[] {
  const out: HTMLElement[] = []
  let cur = triggerEl.nextElementSibling
  while (cur && cur !== stopSentinel) {
    if (cur instanceof HTMLElement) out.push(cur)
    cur = cur.nextElementSibling
  }
  return out
}

function getListItemContentRoot(liEl: HTMLElement): HTMLElement {
  const taskContent = liEl.querySelector(':scope > .task-content')
  return taskContent instanceof HTMLElement ? taskContent : liEl
}

function collectListItemChildren(liEl: HTMLElement): {
  firstPara: HTMLElement | null
  children: HTMLElement[]
} {
  const root = getListItemContentRoot(liEl)
  const firstPara = root.firstElementChild instanceof HTMLElement ? root.firstElementChild : null
  const children: HTMLElement[] = []
  let cur = firstPara ? firstPara.nextElementSibling : null
  while (cur) {
    if (cur instanceof HTMLElement) children.push(cur)
    cur = cur.nextElementSibling
  }
  return { firstPara, children }
}

function filterVisible(elements: HTMLElement[]): HTMLElement[] {
  return elements.filter((el) => {
    if (el.classList.contains('velo-folded')) return false
    const r = el.getBoundingClientRect()
    return r.height > 0 && r.width > 0
  })
}

function parsePx(val: string | null | undefined): number {
  const n = Number.parseFloat(val || '0')
  return Number.isFinite(n) ? n : 0
}

// ============================================================
//  Heading / List Item 折叠与展开动效
// ============================================================

/** 同步执行 heading / list_item 折叠切换，并在支持 WAAPI 且未开启减少动画时播放过渡。 */
export function runSectionFoldAnimation(
  view: EditorView,
  nodeType: 'heading' | 'list_item',
  triggerPos: number,
  range: [number, number],
  nextCollapsed: boolean,
  dispatchToggle: () => void,
): void {
  cancelFoldAnimations(view)

  if (prefersReducedMotion()) {
    dispatchToggle()
    return
  }

  const triggerDom = view.nodeDOM(triggerPos)
  if (!supportsWaapi(triggerDom)) {
    dispatchToggle()
    return
  }

  if (nodeType === 'list_item') {
    runListItemFoldAnimation(view, triggerDom, nextCollapsed, dispatchToggle)
  } else {
    runHeadingFoldAnimation(view, triggerDom, range, nextCollapsed, dispatchToggle)
  }
}

function runListItemFoldAnimation(
  view: EditorView,
  liEl: HTMLElement,
  nextCollapsed: boolean,
  dispatchToggle: () => void,
): void {
  const cap = maxFoldAnimHeight()
  const timing: KeyframeAnimationOptions = {
    duration: FOLD_ANIM_DURATION_MS,
    easing: FOLD_ANIM_EASING,
  }

  if (nextCollapsed) {
    const { firstPara, children } = collectListItemChildren(liEl)
    const visible = filterVisible(children)
    const liBottomBefore = liEl.getBoundingClientRect().bottom
    const mountHost = getMountHost(view)
    const clipTop = firstPara ? firstPara.getBoundingClientRect().bottom : liEl.getBoundingClientRect().top
    const curtain = mountHost && visible.length > 0
      ? buildCurtain(visible, mountHost, clipTop, cap)
      : null

    dispatchToggle()

    const liBottomAfter = liEl.getBoundingClientRect().bottom
    const deltaH = liBottomBefore - liBottomAfter
    const animH = Math.min(deltaH, cap)
    if (animH < 2) {
      curtain?.remove()
      return
    }

    const basePb = parsePx(getComputedStyle(liEl).paddingBottom)
    const anims: Animation[] = [
      liEl.animate(
        [
          { paddingBottom: `${basePb + animH}px` },
          { paddingBottom: `${basePb}px` },
        ],
        timing,
      ),
    ]

    if (curtain && mountHost) {
      const mountRect = mountHost.getBoundingClientRect()
      const afterClipTop = firstPara ? firstPara.getBoundingClientRect().bottom : liEl.getBoundingClientRect().top
      curtain.style.top = `${afterClipTop - mountRect.top}px`
      mountHost.appendChild(curtain)
      anims.push(
        curtain.animate(
          [
            { height: `${animH}px`, opacity: 1 },
            { height: '0px', opacity: 0 },
          ],
          timing,
        ),
      )
    }

    const finish = registerCleanup(view, () => {
      for (const a of anims) a.cancel()
      curtain?.remove()
    })
    anims[0].onfinish = finish
    anims[0].oncancel = finish
    return
  }

  // Expand list_item: li 作为单容器从单行高度平滑展开，clip-path 仅裁切底边（保留左 gutter 与 ::marker）
  const beforeH = liEl.getBoundingClientRect().height
  dispatchToggle()

  const afterH = liEl.getBoundingClientRect().height
  const deltaH = afterH - beforeH
  const animH = Math.min(deltaH, cap)
  if (beforeH <= 0 || animH < 2) return

  const { children } = collectListItemChildren(liEl)
  const visible = filterVisible(children)

  const anims: Animation[] = [
    liEl.animate(
      [
        { height: `${beforeH}px`, clipPath: 'inset(-100px -200px 0px -200px)' },
        { height: `${beforeH + animH}px`, clipPath: 'inset(-100px -200px 0px -200px)' },
      ],
      timing,
    ),
  ]
  for (const child of visible) {
    if (supportsWaapi(child)) {
      anims.push(child.animate([{ opacity: 0 }, { opacity: 1 }], timing))
    }
  }

  const finish = registerCleanup(view, () => {
    for (const a of anims) a.cancel()
  })
  anims[0].onfinish = finish
  anims[0].oncancel = finish
}

function runHeadingFoldAnimation(
  view: EditorView,
  headingEl: HTMLElement,
  range: [number, number],
  nextCollapsed: boolean,
  dispatchToggle: () => void,
): void {
  const cap = maxFoldAnimHeight()
  const timing: KeyframeAnimationOptions = {
    duration: FOLD_ANIM_DURATION_MS,
    easing: FOLD_ANIM_EASING,
  }
  const doc = view.state.doc
  const sentinelRaw = range[1] < doc.content.size ? view.nodeDOM(range[1]) : null
  const stopSentinel = sentinelRaw instanceof HTMLElement ? sentinelRaw : null

  if (nextCollapsed) {
    const siblings = collectHeadingSiblings(headingEl, stopSentinel)
    const visible = filterVisible(siblings)
    const clipTop = headingEl.getBoundingClientRect().bottom
    const lastVisibleBottom = visible.length > 0
      ? visible[visible.length - 1].getBoundingClientRect().bottom
      : clipTop
    const afterTopBefore = stopSentinel
      ? stopSentinel.getBoundingClientRect().top
      : lastVisibleBottom
    const mountHost = getMountHost(view)
    const curtain = mountHost && visible.length > 0
      ? buildCurtain(visible, mountHost, clipTop, cap)
      : null

    dispatchToggle()

    const clipTopAfter = headingEl.getBoundingClientRect().bottom
    const deltaH = stopSentinel
      ? afterTopBefore - stopSentinel.getBoundingClientRect().top
      : afterTopBefore - clipTopAfter
    const animH = Math.min(deltaH, cap)
    if (animH < 2) {
      curtain?.remove()
      return
    }

    const baseMb = parsePx(getComputedStyle(headingEl).marginBottom)
    const nextMt = stopSentinel ? parsePx(getComputedStyle(stopSentinel).marginTop) : 0
    const collapsedGap = Math.max(baseMb, nextMt)

    const anims: Animation[] = [
      headingEl.animate(
        [
          { marginBottom: `${collapsedGap + animH}px` },
          { marginBottom: `${collapsedGap}px` },
        ],
        timing,
      ),
    ]

    if (curtain && mountHost) {
      const mountRect = mountHost.getBoundingClientRect()
      curtain.style.top = `${clipTopAfter - mountRect.top}px`
      mountHost.appendChild(curtain)
      anims.push(
        curtain.animate(
          [
            { height: `${animH}px`, opacity: 1 },
            { height: '0px', opacity: 0 },
          ],
          timing,
        ),
      )
    }

    const finish = registerCleanup(view, () => {
      for (const a of anims) a.cancel()
      curtain?.remove()
    })
    anims[0].onfinish = finish
    anims[0].oncancel = finish
    return
  }

  // Expand heading
  const expandCap = Math.max(cap, typeof window !== 'undefined' ? window.innerHeight : 800)
  const afterTopBefore = stopSentinel
    ? stopSentinel.getBoundingClientRect().top
    : headingEl.getBoundingClientRect().bottom

  dispatchToggle()

  const siblings = collectHeadingSiblings(headingEl, stopSentinel)
  const visible = filterVisible(siblings)
  if (visible.length === 0) return

  const clipTopAfter = headingEl.getBoundingClientRect().bottom
  const lastVisible = visible[visible.length - 1]
  const deltaH = stopSentinel
    ? stopSentinel.getBoundingClientRect().top - afterTopBefore
    : lastVisible.getBoundingClientRect().bottom - clipTopAfter
  const animH = Math.min(deltaH, expandCap)
  if (animH < 2) return

  const mountHost = getMountHost(view)
  const curtain = mountHost ? buildCurtain(visible, mountHost, clipTopAfter, animH) : null
  if (!curtain || !mountHost) {
    // 降级（无定位挂载父级时）：直接对新展开项做轻淡入
    const anims: Animation[] = []
    for (const el of visible) {
      if (supportsWaapi(el)) {
        anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], timing))
      }
    }
    if (anims.length > 0) {
      const finish = registerCleanup(view, () => {
        for (const a of anims) a.cancel()
      })
      anims[0].onfinish = finish
      anims[0].oncancel = finish
    }
    return
  }

  mountHost.appendChild(curtain)
  const anims: Animation[] = [
    curtain.animate(
      [
        { height: '0px', opacity: 0 },
        { height: `${animH}px`, opacity: 1 },
      ],
      timing,
    ),
  ]

  // 动画期间由 WAAPI 隐去真实块（零 DOM 属性突变），避免与下移中的后续标题重叠
  for (const el of visible) {
    if (supportsWaapi(el)) {
      anims.push(el.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], timing))
    }
  }

  if (stopSentinel && supportsWaapi(stopSentinel)) {
    const lastBaseMb = parsePx(getComputedStyle(lastVisible).marginBottom)
    const nextBaseMt = parsePx(getComputedStyle(stopSentinel).marginTop)
    const collapsedGap = Math.max(lastBaseMb, nextBaseMt)
    // 将 lastVisible.marginBottom 在动画期归零，使 stopSentinel.marginTop 跨正负区呈严格 1:1 线性
    if (supportsWaapi(lastVisible)) {
      anims.push(lastVisible.animate([{ marginBottom: '0px' }, { marginBottom: '0px' }], timing))
    }
    anims.push(
      stopSentinel.animate(
        [
          { marginTop: `${collapsedGap - animH}px` },
          { marginTop: `${collapsedGap}px` },
        ],
        timing,
      ),
    )
  }

  const finish = registerCleanup(view, () => {
    for (const a of anims) a.cancel()
    curtain.remove()
  })
  anims[0].onfinish = finish
  anims[0].oncancel = finish
}

// ============================================================
//  Mermaid 源码展开 / 收起动效
// ============================================================

/** 查找位于 mermaid <pre> 之前的 .mermaid-node widget 元素（图表在上、源码在下）。 */
function findMermaidWidgetBefore(preEl: HTMLElement | null): HTMLElement | null {
  if (!preEl) return null
  const prev = preEl.previousElementSibling
  return prev instanceof HTMLElement && prev.classList.contains('mermaid-node') ? prev : null
}

/** 同步执行 Mermaid 源码展开/收起（图表在上、源码在下），播放与代码块一致的竖向过渡动效。
 *  图表与悬浮胶囊在上方保持零位移锚定，源码块在图表下方平滑展开 / 收回。 */
export function runMermaidSourceAnimation(
  view: EditorView,
  blockPos: number,
  nextVisible: boolean,
  dispatchToggle: () => void,
): void {
  cancelFoldAnimations(view)

  if (prefersReducedMotion()) {
    dispatchToggle()
    return
  }

  const preDom = view.nodeDOM(blockPos)
  if (!supportsWaapi(preDom)) {
    dispatchToggle()
    return
  }

  const cap = maxFoldAnimHeight()
  const timing: KeyframeAnimationOptions = {
    duration: FOLD_ANIM_DURATION_MS,
    easing: FOLD_ANIM_EASING,
  }

  if (nextVisible) {
    dispatchToggle()
    const livePre = view.nodeDOM(blockPos)
    if (!supportsWaapi(livePre)) return
    const afterH = livePre.getBoundingClientRect().height
    const animH = Math.min(afterH, cap)
    if (animH < 2) return

    const preStyle = getComputedStyle(livePre)
    const basePt = parsePx(preStyle.paddingTop)
    const basePb = parsePx(preStyle.paddingBottom)
    const baseMt = parsePx(preStyle.marginTop)
    const baseMb = parsePx(preStyle.marginBottom)

    const anim = livePre.animate(
      [
        {
          height: '0px',
          paddingTop: '0px',
          paddingBottom: '0px',
          marginTop: '0px',
          marginBottom: '0px',
          opacity: 0,
          overflow: 'hidden',
        },
        {
          height: `${animH}px`,
          paddingTop: `${basePt}px`,
          paddingBottom: `${basePb}px`,
          marginTop: `${baseMt}px`,
          marginBottom: `${baseMb}px`,
          opacity: 1,
          overflow: 'hidden',
        },
      ],
      timing,
    )

    const finish = registerCleanup(view, () => {
      anim.cancel()
    })
    anim.onfinish = finish
    anim.oncancel = finish
    return
  }

  // 收起 Mermaid 源码：上方图表不动，抓取下方 <pre> 幕布并在图表下沿向上收拢，
  // 同时通过 live .mermaid-node 的 marginBottom 让后续正文 1:1 顺滑上移。
  const preRect = preDom.getBoundingClientRect()
  const nextAfterPre = preDom.nextElementSibling instanceof HTMLElement
    ? preDom.nextElementSibling
    : null
  const afterTopBefore = nextAfterPre ? nextAfterPre.getBoundingClientRect().top : preRect.bottom
  const mountHost = getMountHost(view)
  const curtain = mountHost && preRect.height >= 2
    ? buildCurtain([preDom], mountHost, preRect.top, cap)
    : null

  dispatchToggle()

  const livePre = view.nodeDOM(blockPos)
  const liveMermaid = supportsWaapi(livePre) ? findMermaidWidgetBefore(livePre) : null
  if (!liveMermaid || !supportsWaapi(liveMermaid)) {
    curtain?.remove()
    return
  }

  const deltaH = nextAfterPre && nextAfterPre.isConnected
    ? afterTopBefore - nextAfterPre.getBoundingClientRect().top
    : preRect.bottom - liveMermaid.getBoundingClientRect().bottom
  const animH = Math.min(deltaH, cap)
  if (animH < 2) {
    curtain?.remove()
    return
  }

  const baseMb = parsePx(getComputedStyle(liveMermaid).marginBottom)
  const nextMt = nextAfterPre && nextAfterPre.isConnected
    ? parsePx(getComputedStyle(nextAfterPre).marginTop)
    : 0
  const collapsedGap = Math.max(baseMb, nextMt)

  const anims: Animation[] = [
    liveMermaid.animate(
      [
        { marginBottom: `${collapsedGap + animH}px` },
        { marginBottom: `${collapsedGap}px` },
      ],
      timing,
    ),
  ]

  if (curtain && mountHost) {
    const mountRect = mountHost.getBoundingClientRect()
    curtain.style.top = `${preRect.top - mountRect.top}px`
    mountHost.appendChild(curtain)
    anims.push(
      curtain.animate(
        [
          { height: `${animH}px`, opacity: 1 },
          { height: '0px', opacity: 0 },
        ],
        timing,
      ),
    )
  }

  const finish = registerCleanup(view, () => {
    for (const a of anims) a.cancel()
    curtain?.remove()
  })
  anims[0].onfinish = finish
  anims[0].oncancel = finish
}
