// CodeMirror 6 查找替换后端（供源码模式 SourceModeEditor 使用）。

import { EditorView as CmEditorView } from '@codemirror/view'
import { EditorSelection as CmEditorSelection } from '@codemirror/state'
import { buildPattern } from './pattern'
import type { FindReplaceBackend, Match } from './types'
import { cmFindHighlightEffect } from './cmFindHighlight'
import { subscribeCmDocChange } from './cmDocChange'

export function createCmBackend(view: CmEditorView): FindReplaceBackend {
  return {
    getSelectionText() {
      const { from, to } = view.state.selection.main
      if (from === to) return ''
      return view.state.doc.sliceString(from, to)
    },
    getRangeText(from, to) {
      return view.state.doc.sliceString(from, to)
    },
    findMatches(query, options) {
      // CM6 文档即原始 markdown 串，offset == pos；在整串上跑全局正则。
      const pat = buildPattern(query, options)
      if (!pat) return []
      const text = view.state.doc.toString()
      const result: Match[] = []
      pat.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = pat.exec(text)) !== null) {
        if (m[0].length === 0) {
          pat.lastIndex++
          continue
        }
        result.push({ from: m.index, to: m.index + m[0].length })
      }
      return result
    },
    setSelection(from, to) {
      view.dispatch({ selection: CmEditorSelection.range(from, to) })
    },
    scrollMatchIntoView(from) {
      view.dispatch({ effects: CmEditorView.scrollIntoView(from, { y: 'center' }) })
    },
    setHighlight(matches, currentIndex) {
      view.dispatch({ effects: cmFindHighlightEffect.of({ matches, currentIndex }) })
    },
    clearHighlight() {
      view.dispatch({ effects: cmFindHighlightEffect.of({ matches: [], currentIndex: 0 }) })
    },
    setFindActive(_active) {},
    onDocChange(cb) {
      return subscribeCmDocChange(view, cb)
    },
    replaceRange(from, to, newText) {
      view.dispatch({
        changes: { from, to, insert: newText },
        selection: CmEditorSelection.cursor(from + newText.length),
      })
      return from + newText.length
    },
    focus() {
      view.focus()
    },
  }
}
