import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createPinia, setActivePinia } from 'pinia'

import { EditorState, TextSelection } from 'prosemirror-state'

import { EditorView } from 'prosemirror-view'

import { schema } from '../editor/schema'

import { fromMarkdown } from '../editor/markdownIO'

import { foldDecoration, foldKey } from '../nodes/FoldDecoration'

// ============================================================
//  Helpers
// ============================================================

function makeView(initialMd: string, plugins: any[] = [foldDecoration]): EditorView {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const state = EditorState.create({
    schema,
    doc: fromMarkdown(initialMd, schema),
    plugins,
  })
  return new EditorView(container, { state })
}

/** 查 doc 里第一个 textContent 包含 needle 的 heading,返回
 *  { node, pos, contentStart }。contentStart 是 heading 的 content 起点
 *  (open token 之后),也是 fold store / setMeta 用的统一折叠点坐标。 */
function findHeadingByText(view: EditorView, needle: string): { node: any, pos: number, contentStart: number } | null {
  let out: { node: any, pos: number, contentStart: number } | null = null
  view.state.doc.descendants((node, p) => {
    if (!out && node.type.name === 'heading' && node.textContent.includes(needle)) {
      out = { node, pos: p, contentStart: p + 1 }
      return false
    }
    return true
  })
  return out
}

/** 查 doc 里第一个 list_item(其首段文本包含 needle)。 */
function findListItemByText(view: EditorView, needle: string): { node: any, pos: number, contentStart: number } | null {
  let out: { node: any, pos: number, contentStart: number } | null = null
  view.state.doc.descendants((node, p) => {
    if (
      !out
      && node.type.name === 'list_item'
      && node.firstChild?.textContent?.includes(needle)
    ) {
      out = { node, pos: p, contentStart: p + 1 }
      return false
    }
    return true
  })
  return out
}

/** 查 doc 里第一个 fold_placeholder 节点(真实 inline atom 节点,非 widget)。 */
function findFoldPlaceholder(view: EditorView): { node: any, pos: number } | null {
  let out: { node: any, pos: number } | null = null
  view.state.doc.descendants((node, p) => {
    if (!out && node.type.name === 'fold_placeholder') {
      out = { node, pos: p }
      return false
    }
    return true
  })
  return out
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  document.querySelectorAll('.ProseMirror').forEach((el) => {
    el.parentElement?.remove()
  })
})

describe('折叠选区复制与剪切 (Ctrl+C / Ctrl+X)', () => {
  function fireClipboard(view: EditorView, type: 'copy' | 'cut') {
    const store = new Map<string, string>()
    const clipboardData = {
      clearData: () => store.clear(),
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) ?? '',
    }
    const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    view.dom.dispatchEvent(event)
    return {
      html: store.get('text/html') ?? '',
      text: store.get('text/plain') ?? '',
      defaultPrevented: event.defaultPrevented,
    }
  }

  it('选中 heading + `...` → Ctrl+C 复制标题与折叠内容且不含 fold_placeholder', () => {
    const md = ['## 9. LaTeX', '', 'body1', '', '### sub', '', 'body2', '', '## 10. Next'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, '9. LaTeX')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, h.contentStart, ph.pos + 1)))

    const { html, text, defaultPrevented } = fireClipboard(view, 'copy')
    expect(defaultPrevented).toBe(true)
    expect(text).toContain('9. LaTeX')
    expect(text).toContain('body1')
    expect(text).toContain('sub')
    expect(text).toContain('body2')
    expect(text).not.toContain('10. Next')
    expect(text).not.toContain('...')
    expect(html).toContain('<h2')
    expect(html).not.toContain('fold-placeholder')

    // 复制不修改文档与折叠态
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(1)
    expect(view.state.doc.textContent).toContain('9. LaTeX')
    expect(view.state.doc.textContent).toContain('body1')
    view.destroy()
  })

  it('选中 heading + `...` → Ctrl+X 剪切整段(标题+折叠内容)并清除折叠点', () => {
    const md = ['## 9. LaTeX', '', 'body1', '', 'body2', '', '## 10. Next', '', 'tail'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, '9. LaTeX')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, h.contentStart, ph.pos + 1)))

    const { html, text, defaultPrevented } = fireClipboard(view, 'cut')
    expect(defaultPrevented).toBe(true)
    expect(text).toContain('9. LaTeX')
    expect(text).toContain('body1')
    expect(text).toContain('body2')
    expect(text).not.toContain('10. Next')
    expect(html).not.toContain('fold-placeholder')

    // 标题与折叠内容已从文档移除,下一同级标题完好
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    expect(findFoldPlaceholder(view)).toBeNull()
    expect(view.state.doc.textContent).not.toContain('9. LaTeX')
    expect(view.state.doc.textContent).not.toContain('body1')
    expect(view.state.doc.textContent).not.toContain('body2')
    expect(view.state.doc.textContent).toContain('10. Next')
    expect(view.state.doc.textContent).toContain('tail')
    view.destroy()
  })

  it('仅选中 `...` → Ctrl+X 只剪切折叠内容,保留标题且剪贴板无空标题壳', () => {
    const md = ['## 9. LaTeX', '', 'body1', '', 'body2', '', '## 10. Next'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, '9. LaTeX')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, ph.pos, ph.pos + 1)))

    const { html, text } = fireClipboard(view, 'cut')
    expect(text).toContain('body1')
    expect(text).toContain('body2')
    expect(text).not.toContain('9. LaTeX')
    expect(html).not.toContain('<h2')
    expect(html).not.toContain('fold-placeholder')

    // 标题保留,折叠内容与占位符被删除
    expect(view.state.doc.textContent).toContain('9. LaTeX')
    expect(view.state.doc.textContent).not.toContain('body1')
    expect(view.state.doc.textContent).not.toContain('body2')
    expect(view.state.doc.textContent).toContain('10. Next')
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    view.destroy()
  })

  it('list_item:选中首段 + `...` → Ctrl+X 剪切整项含嵌套子列表', () => {
    const md = ['- top', '  - nested1', '  - nested2', '- sibling'].join('\n')
    const view = makeView(md)
    const li = findListItemByText(view, 'top')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: li.contentStart }))

    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, li.contentStart + 1, ph.pos + 1)))

    const { html, text } = fireClipboard(view, 'cut')
    expect(text).toContain('top')
    expect(text).toContain('nested1')
    expect(text).toContain('nested2')
    expect(text).not.toContain('sibling')
    expect(html).not.toContain('fold-placeholder')

    expect(view.state.doc.textContent).not.toContain('top')
    expect(view.state.doc.textContent).not.toContain('nested1')
    expect(view.state.doc.textContent).toContain('sibling')
    expect(foldKey.getState(view.state)!.collapsedSet.size).toBe(0)
    view.destroy()
  })

  it('嵌套折叠子标题:Ctrl+C 递归剥除内外层所有 fold_placeholder', () => {
    const md = ['# H1', '', '## H2', '', 'inner'].join('\n')
    const view = makeView(md)
    const h2 = findHeadingByText(view, 'H2')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h2.contentStart }))
    const h1 = findHeadingByText(view, 'H1')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h1.contentStart }))

    const ph1 = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, h1.contentStart, ph1.pos + 1)))

    const { html, text } = fireClipboard(view, 'copy')
    expect(text).toContain('H1')
    expect(text).toContain('H2')
    expect(text).toContain('inner')
    expect(html).not.toContain('fold-placeholder')
    view.destroy()
  })

  it('仅选中标题文字(不覆盖 `...`)→ Ctrl+C 只复制选中文字,不扩展折叠内容', () => {
    const md = ['## 9. LaTeX', '', 'body1'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, '9. LaTeX')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))

    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, h.contentStart, ph.pos)))

    const { text } = fireClipboard(view, 'copy')
    expect(text).toBe('9. LaTeX')
    expect(text).not.toContain('body1')
    view.destroy()
  })

  it('只读模式下:Ctrl+C 仍复制折叠区段,Ctrl+X 不修改文档', () => {
    const md = ['## 9. LaTeX', '', 'body1'].join('\n')
    const view = makeView(md)
    const h = findHeadingByText(view, '9. LaTeX')!
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: h.contentStart }))
    const ph = findFoldPlaceholder(view)!
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, h.contentStart, ph.pos + 1)))

    view.setProps({ editable: () => false })
    const copied = fireClipboard(view, 'copy')
    expect(copied.text).toContain('9. LaTeX')
    expect(copied.text).toContain('body1')

    fireClipboard(view, 'cut')
    expect(view.state.doc.textContent).toContain('9. LaTeX')
    expect(view.state.doc.textContent).toContain('body1')
    view.destroy()
  })
})

describe('折叠 / 展开过渡动效 (heading / list_item)', () => {
  function mockAnim() {
    const anim = {
      cancel: vi.fn(),
      onfinish: null as (() => void) | null,
      oncancel: null as (() => void) | null,
    }
    return anim
  }

  it('点击 heading toggle 时触发 WAAPI 动效并在结束后清理幕布，同时保持折叠状态同步', () => {
    const container = document.createElement('div')
    container.style.position = 'relative'
    document.body.appendChild(container)
    const state = EditorState.create({
      schema,
      doc: fromMarkdown('# Section 1\n\nParagraph body\n\n# Section 2\n', schema),
      plugins: [foldDecoration],
    })
    const view = new EditorView(container, { state })

    const h1 = view.dom.querySelector('h1') as HTMLElement
    const p = view.dom.querySelector('p') as HTMLElement
    const h2 = view.dom.querySelectorAll('h1')[1] as HTMLElement
    const toggle = h1.querySelector('.velo-fold-toggle') as HTMLButtonElement

    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, width: 600, height: 400, bottom: 400, right: 600 } as DOMRect)
    vi.spyOn(h1, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, width: 600, height: 40, bottom: 40, right: 600 } as DOMRect)

    const h1Anim = mockAnim()
    const curtainAnim = mockAnim()
    const origAnimate = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement) {
      if (this === h1) return h1Anim as unknown as Animation
      return curtainAnim as unknown as Animation
    })

    try {
      vi.spyOn(p, 'getBoundingClientRect').mockImplementation(() => (
        p.classList.contains('velo-folded')
          ? { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 } as DOMRect
          : { top: 48, left: 0, width: 600, height: 100, bottom: 148, right: 600 } as DOMRect
      ))
      vi.spyOn(h2, 'getBoundingClientRect').mockImplementation(() => (
        p.classList.contains('velo-folded')
          ? { top: 56, left: 0, width: 600, height: 40, bottom: 96, right: 600 } as DOMRect
          : { top: 164, left: 0, width: 600, height: 40, bottom: 204, right: 600 } as DOMRect
      ))

      toggle.click()
      expect(p.classList.contains('velo-folded')).toBe(true)
      expect(container.querySelector('.velo-fold-curtain')).not.toBeNull()

      // 动画结束后幕布自动清理
      h1Anim.onfinish?.()
      expect(container.querySelector('.velo-fold-curtain')).toBeNull()
    }
    finally {
      HTMLElement.prototype.animate = origAnimate
      view.destroy()
      container.remove()
    }
  })

  it('点击 list_item toggle 展开/折叠触发 WAAPI 动效，并在 prefers-reduced-motion 下跳过动画', () => {
    const view = makeView('- top\n  - nested\n- sibling\n')
    const li = view.dom.querySelector('li') as HTMLElement
    const subUl = li.querySelector('ul') as HTMLElement
    const toggle = li.querySelector('.velo-fold-toggle') as HTMLButtonElement

    vi.spyOn(li, 'getBoundingClientRect').mockImplementation(() => (
      subUl.classList.contains('velo-folded')
        ? { top: 0, left: 0, width: 400, height: 28, bottom: 28, right: 400 } as DOMRect
        : { top: 0, left: 0, width: 400, height: 88, bottom: 88, right: 400 } as DOMRect
    ))
    vi.spyOn(subUl, 'getBoundingClientRect').mockImplementation(() => (
      subUl.classList.contains('velo-folded')
        ? { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 } as DOMRect
        : { top: 28, left: 20, width: 380, height: 60, bottom: 88, right: 400 } as DOMRect
    ))

    const animateSpy = vi.fn(() => mockAnim() as unknown as Animation)
    const origAnimate = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = animateSpy

    try {
      toggle.click()
      expect(subUl.classList.contains('velo-folded')).toBe(true)
      expect(animateSpy).toHaveBeenCalled()

      animateSpy.mockClear()
      toggle.click()
      expect(subUl.classList.contains('velo-folded')).toBe(false)
      expect(animateSpy).toHaveBeenCalled()

      // prefers-reduced-motion: reduce → 跳过动画，仍正常同步折叠
      animateSpy.mockClear()
      const origMatchMedia = window.matchMedia
      window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
      try {
        toggle.click()
        expect(subUl.classList.contains('velo-folded')).toBe(true)
        expect(animateSpy).not.toHaveBeenCalled()
      }
      finally {
        window.matchMedia = origMatchMedia
      }
    }
    finally {
      HTMLElement.prototype.animate = origAnimate
      view.destroy()
    }
  })
})
