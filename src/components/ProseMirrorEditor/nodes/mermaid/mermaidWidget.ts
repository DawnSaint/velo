import { PluginKey, TextSelection } from 'prosemirror-state'
import type { DecorationSet, EditorView } from 'prosemirror-view'
import { useNotifyStore } from '@/stores/notify'
import {
  codeXmlSvg,
  checkSvg,
  copySvg,
  maximizeSvg,
  trashSvg,
} from '@/components/icons/widgetIcons'
import { createLangPicker } from '../codeLangPicker'
import { setCodeBlockLanguage } from '../CodeHighlightWidget'
import { runMermaidSourceAnimation } from '../foldAnimation'
import { t } from '@/i18n'
import {
  type CachedSvg,
  type RenderOutcome,
  copyMermaidAsImage,
  openMermaidPreview,
  renderError,
  renderLoader,
  renderMermaid,
  renderPlaceholder,
  renderSvg,
  uid,
} from './mermaidRenderer'

export interface MermaidDecoState {
  svgCache: Map<string, CachedSvg>
  errorCache: Map<string, string>
  pending: Map<string, Promise<RenderOutcome>>
  /** 正在展开源码的 mermaid contentStart 集合(assoc=-1)。 */
  editNodeSet: Set<number>
  /** 一次性 focus 标记，由 view.update 消费一次后清除。 */
  pendingFocusSet: Set<number>
  /** 已装饰过的 mermaid contentStart 粘性集合。 */
  seenSet: Set<number>
  decoSet: DecorationSet | null
}

export function initialMermaidState(): MermaidDecoState {
  return {
    svgCache: new Map(),
    errorCache: new Map(),
    pending: new Map(),
    editNodeSet: new Set(),
    pendingFocusSet: new Set(),
    seenSet: new Set(),
    decoSet: null,
  }
}

export const mermaidDecoKey = new PluginKey<MermaidDecoState>('mermaidDecoration')

let currentView: EditorView | null = null

export function setCurrentMermaidView(view: EditorView | null): void {
  currentView = view
}

export function clearCurrentMermaidView(view: EditorView): void {
  if (currentView === view) currentView = null
}

export function ensureMermaidSourceVisibleAt(view: EditorView, pos: number): boolean {
  const $pos = view.state.doc.resolve(pos)
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth)
    if (node.type.name !== 'code_block') continue
    if ((node.attrs.language as string) !== 'mermaid') continue

    const sourcePos = $pos.start(depth)
    const deco = mermaidDecoKey.getState(view.state)
    if (!deco || deco.editNodeSet.has(sourcePos)) return false

    view.dispatch(view.state.tr.setMeta(mermaidDecoKey, {
      toggleEditAt: sourcePos,
      consumeFocus: sourcePos,
    }))
    return true
  }
  return false
}

export function toggleMermaidSourceAt(view: EditorView, pos: number): void {
  if (!view.editable || view.isDestroyed) return
  const deco = mermaidDecoKey.getState(view.state)
  const nextVisible = !(deco?.editNodeSet.has(pos) ?? false)
  runMermaidSourceAnimation(view, pos - 1, nextVisible, () => {
    view.dispatch(view.state.tr.setMeta(mermaidDecoKey, { toggleEditAt: pos }))
  })
}

export function deleteMermaidBlockAt(view: EditorView, pos: number): void {
  if (!view.editable || view.isDestroyed) return
  const blockStart = pos - 1
  const node = view.state.doc.nodeAt(blockStart)
  if (!node || node.type.name !== 'code_block') return
  const tr = view.state.tr.delete(blockStart, blockStart + node.nodeSize)
  tr.setMeta(mermaidDecoKey, { toggleEditAt: -1 })
  view.dispatch(tr)
  view.focus()
}

function resolveMermaidContentPos(
  view: EditorView,
  getPos: () => number | undefined,
): number | null {
  const start = getPos()
  if (start == null) return null
  const block = view.state.doc.nodeAt(start)
  if (!block || block.type.name !== 'code_block') return null
  if ((block.attrs.language as string) !== 'mermaid') return null
  return start + 1
}

function makeToggleBtn(getPos: () => number | undefined, isEditing: boolean): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = isEditing
    ? 'velo-icon-btn mermaid-btn mermaid-btn-toggle is-active'
    : 'velo-icon-btn mermaid-btn mermaid-btn-toggle'
  const title = isEditing ? t('editor.mermaid.collapseSource') : t('editor.mermaid.expandSource')
  btn.title = title
  btn.setAttribute('aria-label', title)
  btn.setAttribute('aria-pressed', String(isEditing))
  btn.innerHTML = codeXmlSvg(14)
  btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const view = currentView
    if (!view || view.isDestroyed) return
    const pos = resolveMermaidContentPos(view, getPos)
    if (pos == null) return
    toggleMermaidSourceAt(view, pos)
  })
  return btn
}

function makeZoomBtn(svgArea: HTMLElement): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-icon-btn mermaid-btn mermaid-btn-zoom'
  btn.title = t('editor.mermaid.zoomPreview')
  btn.setAttribute('aria-label', t('editor.mermaid.zoomPreview'))
  btn.innerHTML = maximizeSvg(14)
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!openMermaidPreview(svgArea)) {
      useNotifyStore().warning(t('editor.mermaid.notRendered'))
    }
  })
  return btn
}

function makeCopyBtn(svgArea: HTMLElement): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-icon-btn mermaid-btn mermaid-btn-copy'
  btn.title = t('editor.mermaid.copyAsImage')
  btn.setAttribute('aria-label', t('editor.mermaid.copyAsImage'))
  btn.innerHTML = copySvg(14)
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    void copyMermaidAsImage(svgArea)
      .then(() => {
        btn.title = t('editor.mermaid.copiedImage')
        btn.setAttribute('aria-label', t('editor.mermaid.copiedImage'))
        btn.innerHTML = checkSvg(14)
        btn.classList.add('velo-copy-flash-ok')
        window.setTimeout(() => {
          btn.title = t('editor.mermaid.copyAsImage')
          btn.setAttribute('aria-label', t('editor.mermaid.copyAsImage'))
          btn.innerHTML = copySvg(14)
          btn.classList.remove('velo-copy-flash-ok')
        }, 1500)
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        useNotifyStore().error(t('editor.mermaid.copyImageFailed', { error: message }))
      })
  })
  return btn
}

function makeDeleteBtn(getPos: () => number | undefined): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-icon-btn velo-icon-btn--danger mermaid-btn mermaid-btn-delete'
  btn.title = t('editor.mermaid.deleteBlock')
  btn.setAttribute('aria-label', t('editor.mermaid.deleteBlock'))
  btn.innerHTML = trashSvg(14)
  btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const view = currentView
    if (!view || view.isDestroyed) return
    const pos = resolveMermaidContentPos(view, getPos)
    if (pos == null) return
    deleteMermaidBlockAt(view, pos)
  })
  return btn
}

function measureAndCacheHeight(
  svgArea: HTMLElement,
  source: string,
  deco: MermaidDecoState,
): void {
  requestAnimationFrame(() => {
    const h = svgArea.offsetHeight
    if (h <= 0) return
    const entry = deco.svgCache.get(source)
    if (entry) entry.height = h
    svgArea.style.minHeight = `${h}px`
  })
}

function fillWidget(
  dom: HTMLElement,
  source: string,
  deco: MermaidDecoState,
): void {
  const hasOldSvg = !!dom.querySelector('svg')

  if (!source) {
    renderPlaceholder(dom)
    return
  }
  const cached = deco.svgCache.get(source)
  if (cached) {
    renderSvg(dom, cached.svg)
    return
  }
  const cachedError = deco.errorCache.get(source)
  if (cachedError) {
    renderError(dom, cachedError)
    return
  }
  if (!hasOldSvg) {
    renderLoader(dom)
  }

  let p = deco.pending.get(source)
  if (!p) {
    p = renderMermaid(source, uid())
    deco.pending.set(source, p)
  }

  p.then((outcome) => {
    deco.pending.delete(source)
    if (outcome.error) {
      deco.errorCache.set(source, outcome.error)
      renderError(dom, outcome.error)
    }
    else {
      deco.svgCache.set(source, { svg: outcome.svg, height: 0 })
      deco.errorCache.delete(source)
      const svgEl = dom.querySelector('svg')
      if (svgEl) {
        svgEl.outerHTML = outcome.svg
      }
      else {
        dom.innerHTML = outcome.svg
      }
      const newSvg = dom.querySelector('svg')
      if (newSvg) newSvg.style.height = 'auto'
      measureAndCacheHeight(dom, source, deco)
    }
  }).catch(() => deco.pending.delete(source))
}

export function makeMermaidWidget(
  source: string,
  deco: MermaidDecoState,
  pos: number,
  isEditing: boolean,
  getPos: () => number | undefined,
): HTMLElement {
  const dom = document.createElement('div')
  dom.className = 'mermaid-node mermaid-widget'
  if (isEditing) dom.classList.add('is-editing')

  const svgArea = document.createElement('div')
  svgArea.className = 'mermaid-svg-area'
  dom.appendChild(svgArea)

  const toolbar = document.createElement('div')
  toolbar.className = 'mermaid-toolbar'
  toolbar.contentEditable = 'false'
  toolbar.addEventListener('mousedown', (e) => { e.stopPropagation() })
  toolbar.addEventListener('click', (e) => { e.stopPropagation() })

  const langPicker = createLangPicker({
    lang: 'mermaid',
    onOpenChange: (open) => {
      if (open) dom.setAttribute('data-menu-open', 'true')
      else dom.removeAttribute('data-menu-open')
    },
    onCommit: (newLang) => {
      const view = currentView
      if (!view || view.isDestroyed || !view.editable) return
      const contentPos = resolveMermaidContentPos(view, getPos)
      if (contentPos == null) return
      setCodeBlockLanguage(view.state, contentPos - 1, newLang, tr => view.dispatch(tr))
    },
    onFocusCode: () => {
      const view = currentView
      if (!view || view.isDestroyed) return
      const start = getPos()
      if (start == null) return
      const node = view.state.doc.nodeAt(start)
      if (!node || node.type.name !== 'code_block') return
      const isStillMermaid = (node.attrs.language as string) === 'mermaid'
      const curDeco = mermaidDecoKey.getState(view.state)
      if (isStillMermaid && !curDeco?.editNodeSet.has(start + 1)) return
      view.focus()
      const $pos = view.state.doc.resolve(start + 1)
      view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))
    },
  })
  toolbar.appendChild(langPicker.dom)

  const sep = document.createElement('span')
  sep.className = 'velo-code-capsule-sep'
  sep.setAttribute('aria-hidden', 'true')
  toolbar.appendChild(sep)

  toolbar.appendChild(makeToggleBtn(getPos, isEditing))
  toolbar.appendChild(makeZoomBtn(svgArea))
  toolbar.appendChild(makeCopyBtn(svgArea))
  toolbar.appendChild(makeDeleteBtn(getPos))
  dom.appendChild(toolbar)

  svgArea.addEventListener('dblclick', (e) => {
    if (!(svgArea.querySelector('svg') instanceof SVGElement)) return
    e.preventDefault()
    e.stopPropagation()
    openMermaidPreview(svgArea)
  })

  const cached = deco.svgCache.get(source)
  if (cached && cached.height > 0) {
    svgArea.style.minHeight = `${cached.height}px`
  }
  else if (currentView && !currentView.isDestroyed) {
    const preEl = currentView.nodeDOM(pos - 1)
    if (preEl instanceof HTMLElement && preEl.offsetHeight > 0) {
      svgArea.style.minHeight = `${preEl.offsetHeight}px`
    }
  }

  fillWidget(svgArea, source, deco)
  return dom
}
