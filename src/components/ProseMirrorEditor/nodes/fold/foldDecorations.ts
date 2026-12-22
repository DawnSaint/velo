import { Decoration, DecorationSet } from 'prosemirror-view'
import type { EditorState } from 'prosemirror-state'
import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { chevronDownSvg } from '@/components/icons/widgetIcons'
import { scanDoc } from '../docScanCache'
import { t } from '@/i18n'
import { runSectionFoldAnimation } from '../foldAnimation'
import {
  type FoldState,
  computeFoldRange,
  foldKey,
  makeStableKey,
  visitBlocksInRange,
} from './foldState'

let currentView: EditorView | null = null

export function setCurrentFoldView(view: EditorView | null): void {
  currentView = view
}

export function clearCurrentFoldView(view: EditorView): void {
  if (currentView === view) currentView = null
}

/** 交互式切换 heading / list_item 折叠状态，同步 dispatch 并播放 WAAPI 过渡动效。 */
export function toggleFoldWithAnimation(view: EditorView, contentStart: number, btn?: HTMLElement): void {
  if (view.isDestroyed) return
  const s = foldKey.getState(view.state)
  const currentlyCollapsed = s ? s.collapsedSet.has(contentStart) : false
  const nextCollapsed = !currentlyCollapsed

  if (btn) {
    btn.setAttribute('data-fold-state', nextCollapsed ? 'collapsed' : 'expanded')
    btn.title = nextCollapsed ? t('editor.fold.expand') : t('editor.fold.collapse')
    btn.setAttribute('aria-label', btn.title)
  }

  const triggerPos = contentStart - 1
  const triggerNode = triggerPos >= 0 && triggerPos < view.state.doc.content.size
    ? view.state.doc.nodeAt(triggerPos)
    : null
  const dispatchToggle = () => {
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: contentStart }))
  }

  if (
    triggerNode
    && (triggerNode.type.name === 'heading' || triggerNode.type.name === 'list_item')
  ) {
    const range = computeFoldRange(triggerNode, contentStart, view.state.doc)
    if (range && range[1] > range[0]) {
      runSectionFoldAnimation(
        view,
        triggerNode.type.name as 'heading' | 'list_item',
        triggerPos,
        range,
        nextCollapsed,
        dispatchToggle,
      )
      return
    }
  }

  dispatchToggle()
}

function makeToggleWidget(
  isCollapsed: boolean,
  stableKey: string,
  contentStart: number,
): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-fold-toggle'
  btn.contentEditable = 'false'
  btn.setAttribute('data-fold-key', stableKey)
  btn.dataset.foldCs = String(contentStart)
  btn.setAttribute('data-fold-state', isCollapsed ? 'collapsed' : 'expanded')
  const title = isCollapsed ? t('editor.fold.expand') : t('editor.fold.collapse')
  btn.title = title
  btn.setAttribute('aria-label', title)
  btn.innerHTML = chevronDownSvg(16)
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const view = currentView
    if (!view || view.isDestroyed) return
    toggleFoldWithAnimation(view, contentStart, btn)
  })
  return btn
}

/** 每帧按 collapsedSet 统一同步 toggle 按钮属性（PM 复用旧 DOM 时 factory 不重跑）。 */
export function syncToggleState(view: EditorView, s: FoldState): void {
  const toggles = view.dom.querySelectorAll<HTMLElement>('.velo-fold-toggle')
  toggles.forEach((el) => {
    const cs = Number(el.dataset.foldCs)
    if (!cs) return
    const isCollapsed = s.collapsedSet.has(cs)
    el.setAttribute('data-fold-state', isCollapsed ? 'collapsed' : 'expanded')
    el.title = isCollapsed ? t('editor.fold.expand') : t('editor.fold.collapse')
    el.setAttribute('aria-label', el.title)
  })
}

export function buildFoldDecorations(state: EditorState, deco: FoldState): DecorationSet {
  const decos: Decoration[] = []
  const scan = scanDoc(state.doc)

  for (const { node, pos } of scan.frontmatters) {
    addFrontmatterDecos(node, pos, deco, decos)
  }
  for (const { node, pos } of scan.headings) {
    addHeadingDecos(state.doc, node, pos, deco, decos)
  }
  for (const { node, pos } of scan.listItems) {
    addListItemDecos(state.doc, node, pos, deco, decos)
  }
  for (const { node, pos } of scan.codeBlocks) {
    addCodeBlockDecos(node, pos, deco, decos)
  }

  const sel = state.selection
  if (!sel.empty) {
    for (const { node, pos } of scan.foldPlaceholders) {
      if (pos >= sel.from && pos + node.nodeSize <= sel.to) {
        decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'is-selected' }))
      }
    }
  }

  return DecorationSet.create(state.doc, decos)
}

export function addHeadingDecos(
  doc: PMNode,
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
): void {
  if (node.content.size === 0) return
  const contentStart = pos + 1
  const stableKey = makeStableKey(node)
  if (!stableKey) return

  const range = computeFoldRange(node, contentStart, doc)
  if (!range || range[1] <= range[0]) return

  const isCollapsed = deco.collapsedSet.has(contentStart)

  // inline 位置(pos+1) + side:-1 才能成为 heading 内联子元素，避免另起一行。
  decos.push(
    Decoration.widget(pos + 1, () => {
      return makeToggleWidget(isCollapsed, stableKey, contentStart)
    }, {
      key: `fold-toggle:${contentStart}:${stableKey}`,
      ignoreSelection: true,
      side: -1,
    }),
  )

  if (!isCollapsed) return
  applyFoldRange(doc, range, contentStart, decos)
}

export function addListItemDecos(
  doc: PMNode,
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
): void {
  if (!node.firstChild || node.childCount <= 1) return
  const contentStart = pos + 1
  const isCollapsed = deco.collapsedSet.has(contentStart)
  const stableKey = makeStableKey(node)
  if (!stableKey) return

  decos.push(
    Decoration.widget(pos + 2, () => makeToggleWidget(isCollapsed, stableKey, contentStart), {
      key: `fold-toggle:${contentStart}:${stableKey}`,
      ignoreSelection: true,
      side: -1,
    }),
  )

  if (!isCollapsed) return
  const range = computeFoldRange(node, contentStart, doc)
  if (!range) return
  applyFoldRange(doc, range, contentStart, decos)
}

function addCodeBlockDecos(
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
): void {
  if (!deco.collapsedSet.has(pos + 1)) return
  decos.push(
    Decoration.node(pos, pos + node.nodeSize, { class: 'velo-folded' }, {
      selectable: false,
    }),
  )
}

function addFrontmatterDecos(
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
): void {
  if (!deco.collapsedSet.has(pos + 1)) return
  decos.push(
    Decoration.node(pos, pos + node.nodeSize, { class: 'is-collapsed' }),
  )
}

function applyFoldRange(
  doc: PMNode,
  range: [number, number],
  _triggerPos: number,
  decos: Decoration[],
): void {
  visitBlocksInRange(doc, range[0], range[1], (n, p) => {
    decos.push(Decoration.node(p, p + n.nodeSize, { class: 'velo-folded' }, {
      selectable: false,
    }))
  })
}
