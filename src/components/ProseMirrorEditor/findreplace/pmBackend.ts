// ProseMirror 查找替换后端实现。

import { EditorView as PmEditorView } from 'prosemirror-view'
import { TextSelection } from 'prosemirror-state'
import type { FindReplaceBackend } from '@/components/editor/findreplace/types'
import { findMatchesInDoc } from './pmFindMatches'
import { findHighlightKey, subscribeFindDocChange } from './findHighlight'
import { flushMarkSourceEdit } from '../plugins/markSourceEdit'
import { flushCharRefReveal, recheckCharRefReveal } from '../plugins/charRefSourceEdit'
import { flushEscapeReveal, recheckEscapeReveal } from '../plugins/escapeSourceEdit'
import { ensureMermaidSourceVisibleAt } from '../nodes/MermaidDecoration'

function centerPmPos(view: PmEditorView, from: number, behavior: ScrollBehavior = 'smooth'): void {
  if (view.isDestroyed) return
  const coords = view.coordsAtPos(from)
  if (!coords) return
  let el: HTMLElement | null = view.dom as HTMLElement
  while (el && el !== document.body) {
    const style = getComputedStyle(el)
    if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
      const containerRect = el.getBoundingClientRect()
      const matchCenter = (coords.top + coords.bottom) / 2
      const containerCenter = containerRect.top + el.clientHeight / 2
      const delta = matchCenter - containerCenter
      if (Math.abs(delta) > 4) el.scrollBy({ top: delta, behavior })
      return
    }
    el = el.parentElement
  }
}

// setSelection 留下的"刚展开过 mermaid"标记：scrollMatchIntoView 读到了就知道
// 这次布局抖过（pre display:none → block、widget 重建），要 rAF 等一帧再 coordsAtPos。
const scrollNeedsFrame = new WeakMap<PmEditorView, boolean>()

export function createPmBackend(view: PmEditorView): FindReplaceBackend {
  return {
    getSelectionText() {
      const { from, to } = view.state.selection
      if (from === to) return ''
      return view.state.doc.textBetween(from, to, '\n', '\n')
    },
    getRangeText(from, to) {
      return view.state.doc.textBetween(from, to, '\n', '\n')
    },
    findMatches(query, options) {
      flushMarkSourceEdit(view)
      flushCharRefReveal(view)
      flushEscapeReveal(view)
      return findMatchesInDoc(view.state.doc, query, options)
    },
    setSelection(from, to) {
      const expandedMermaid = ensureMermaidSourceVisibleAt(view, from)
      scrollNeedsFrame.set(view, expandedMermaid)
      const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to))
      view.dispatch(tr)
    },
    scrollMatchIntoView(from) {
      let needsFrame = scrollNeedsFrame.get(view) === true
      scrollNeedsFrame.delete(view)
      if (!needsFrame && ensureMermaidSourceVisibleAt(view, from)) {
        needsFrame = true
      }
      if (needsFrame) {
        requestAnimationFrame(() => centerPmPos(view, from, 'auto'))
        return
      }
      centerPmPos(view, from)
    },
    setHighlight(matches, currentIndex) {
      view.dispatch(view.state.tr.setMeta(findHighlightKey, { type: 'set', matches, currentIndex }))
    },
    clearHighlight() {
      view.dispatch(view.state.tr.setMeta(findHighlightKey, { type: 'active', active: false }))
      recheckCharRefReveal(view)
      recheckEscapeReveal(view)
    },
    setFindActive(active) {
      if (active) {
        view.dispatch(view.state.tr.setMeta(findHighlightKey, { type: 'active', active: true }))
        flushMarkSourceEdit(view)
        flushCharRefReveal(view)
        flushEscapeReveal(view)
      } else {
        view.dispatch(view.state.tr.setMeta(findHighlightKey, { type: 'active', active: false }))
      }
    },
    onDocChange(cb) {
      return subscribeFindDocChange(view, cb)
    },
    replaceRange(from, to, newText) {
      const tr = view.state.tr
      if (newText.length === 0) tr.delete(from, to)
      else tr.replaceWith(from, to, view.state.schema.text(newText))
      view.dispatch(tr)
      return from + newText.length
    },
    focus() {
      view.focus()
    },
  }
}
