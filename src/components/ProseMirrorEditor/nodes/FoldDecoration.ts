// 块级折叠(heading / list_item / code_block / frontmatter)插件入口。
// 按职责拆分为 ./fold/{foldState,foldDecorations,foldCommands}，此处统一装配插件并重导出公开接口。

import { Plugin, TextSelection } from 'prosemirror-state'
import type { Decoration } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { schema } from '../editor/schema'
import { resetCustomCaret } from '../plugins/customCaret'
import { useFoldStore } from '@/stores/folding'
import { useDocumentStore } from '@/stores/document'
import { scanDoc } from './docScanCache'
import { viewportKey } from './viewportPlugin'
import { LOCALE_CHANGED_META } from '../editor/transactionMeta'
import { cancelFoldAnimations } from './foldAnimation'
import {
  type FoldState,
  computeFoldRange,
  foldKey,
  initialFoldState,
  isFoldable,
  keysToContentStarts,
  makeStableKeyForPos,
  recomputeFoldedCodeBlockPos,
} from './fold/foldState'
import {
  addHeadingDecos,
  addListItemDecos,
  buildFoldDecorations,
  clearCurrentFoldView,
  setCurrentFoldView,
  syncToggleState,
  toggleFoldWithAnimation,
} from './fold/foldDecorations'
import {
  endOfRangeInsertPos,
  handleFoldClipboard,
  placeholderAfterCursor,
  stripFoldPlaceholders,
} from './fold/foldCommands'

export {
  type FoldState,
  foldKey,
  isCodeBlockFolded,
  isCodeBlockAncestorFolded,
  isMermaidFolded,
  isTocFolded,
  makeStableKey,
  collectFoldableKeys,
} from './fold/foldState'

export {
  ensureFoldExpandedAt,
  foldDeleteCommand,
  foldEnterCommand,
} from './fold/foldCommands'

const foldDecoPlugin = new Plugin<FoldState>({
  key: foldKey,
  state: {
    init: () => initialFoldState(),
    apply(tr, prev, _oldState, newState) {
      const meta = tr.getMeta(foldKey) as
        | { initCollapsed?: number[], initCollapsedKeys?: string[], toggle?: number, remove?: number[] }
        | undefined
      if (!meta && !tr.docChanged) {
        if (tr.getMeta(LOCALE_CHANGED_META)) return { ...prev, decoSet: null }
        if (tr.getMeta(viewportKey)) return prev
        if (scanDoc(tr.doc).foldPlaceholders.length === 0) return prev
        return { ...prev, decoSet: null }
      }
      let collapsedSet = prev.collapsedSet
      let setMutated = false
      if (meta?.initCollapsed) {
        collapsedSet = new Set(meta.initCollapsed)
        setMutated = true
      }
      else if (meta?.initCollapsedKeys && meta.initCollapsedKeys.length > 0) {
        collapsedSet = keysToContentStarts(newState.doc, meta.initCollapsedKeys)
        setMutated = true
      }
      else if (typeof meta?.toggle === 'number') {
        const next = new Set(prev.collapsedSet)
        if (next.has(meta.toggle)) next.delete(meta.toggle)
        else next.add(meta.toggle)
        collapsedSet = next
        setMutated = true
      }
      else if (meta?.remove && meta.remove.length > 0) {
        const next = new Set(prev.collapsedSet)
        for (const r of meta.remove) next.delete(r)
        if (next.size !== prev.collapsedSet.size) {
          collapsedSet = next
          setMutated = true
        }
      }
      if (tr.docChanged && collapsedSet.size > 0) {
        const mapped = new Set<number>()
        for (const pos of collapsedSet) {
          const m = tr.mapping.map(pos, -1)
          if (m == null || m <= 0) continue
          const $pos = newState.doc.resolve(m)
          if ($pos.depth === 0) continue
          const node = newState.doc.nodeAt($pos.before($pos.depth))
          if (node && isFoldable(node)) mapped.add(m)
        }
        collapsedSet = mapped
        setMutated = true
      }
      if (setMutated || tr.docChanged) {
        recomputeFoldedCodeBlockPos(newState.doc, collapsedSet)
      }

      if (meta || !prev.decoSet) {
        return { collapsedSet, decoSet: null }
      }

      const dirtyRanges: Array<{ from: number; to: number }> = []
      for (const step of tr.steps) {
        step.getMap().forEach((_os, _oe, ns, ne) => {
          dirtyRanges.push({ from: ns, to: ne })
        })
      }

      let needsFullRebuild = false
      for (const triggerContentStart of collapsedSet) {
        const triggerPos = triggerContentStart - 1
        if (triggerPos < 0 || triggerPos >= newState.doc.content.size) continue

        for (const dr of dirtyRanges) {
          if (triggerPos >= dr.from && triggerPos < dr.to) {
            needsFullRebuild = true
            break
          }
        }
        if (needsFullRebuild) break

        const triggerNode = newState.doc.resolve(triggerContentStart).parent
        if (triggerNode.type.name === 'heading' || triggerNode.type.name === 'list_item') {
          const blockNode = newState.doc.nodeAt(triggerPos)
          if (!blockNode) continue
          const range = computeFoldRange(blockNode, triggerContentStart, newState.doc)
          if (!range) continue
          for (const dr of dirtyRanges) {
            if (dr.from >= range[0] && dr.to <= range[1]) {
              needsFullRebuild = true
              break
            }
          }
          if (needsFullRebuild) break
        }
      }

      if (needsFullRebuild) {
        return { collapsedSet, decoSet: null }
      }

      let newSet = prev.decoSet.map(tr.mapping, tr.doc)
      const scan = scanDoc(tr.doc)

      const affectedHeadings: Array<{ pos: number; node: PMNode }> = []
      const affectedListItems: Array<{ pos: number; node: PMNode }> = []
      for (const dr of dirtyRanges) {
        for (const { node, pos } of scan.headings) {
          if (pos + node.nodeSize >= dr.from && pos <= dr.to) {
            if (!affectedHeadings.some(a => a.pos === pos)) affectedHeadings.push({ pos, node })
          }
        }
        for (const { node, pos } of scan.listItems) {
          if (pos + node.nodeSize >= dr.from && pos <= dr.to) {
            if (!affectedListItems.some(a => a.pos === pos)) affectedListItems.push({ pos, node })
          }
        }
      }

      if (affectedHeadings.length === 0 && affectedListItems.length === 0) {
        return { collapsedSet, decoSet: newSet }
      }

      for (const { pos, node } of [...affectedHeadings, ...affectedListItems]) {
        newSet = newSet.remove(newSet.find(pos, pos + node.nodeSize))
      }
      const newDecos: Decoration[] = []
      const foldState: FoldState = { collapsedSet, decoSet: null }
      for (const { node, pos } of affectedHeadings) {
        addHeadingDecos(newState.doc, node, pos, foldState, newDecos)
      }
      for (const { node, pos } of affectedListItems) {
        addListItemDecos(newState.doc, node, pos, foldState, newDecos)
      }
      if (newDecos.length > 0) {
        newSet = newSet.add(tr.doc, newDecos)
      }

      return { collapsedSet, decoSet: newSet }
    },
  },
  props: {
    decorations(state) {
      const s = foldKey.getState(state)
      if (!s) return null
      return s.decoSet ?? buildFoldDecorations(state, s)
    },
    transformCopied(slice) {
      return stripFoldPlaceholders(slice)
    },
    handleDOMEvents: {
      copy(view, event) {
        return handleFoldClipboard(view, event as ClipboardEvent, false)
      },
      cut(view, event) {
        return handleFoldClipboard(view, event as ClipboardEvent, true)
      },
    },
    handleClickOn(view, _pos, node, nodePos) {
      if (node.type.name !== 'fold_placeholder') return false
      if (!view.state.selection.empty) return false
      const $pos = view.state.doc.resolve(nodePos)
      for (let depth = $pos.depth; depth > 0; depth--) {
        const ancestor = $pos.node(depth)
        if (isFoldable(ancestor)) {
          toggleFoldWithAnimation(view, $pos.start(depth))
          return true
        }
      }
      return false
    },
    handleTextInput(view, from, to, text) {
      if (from !== to) return false
      const info = placeholderAfterCursor(view.state)
      if (!info) return false
      const endPos = endOfRangeInsertPos(view.state.doc, info.range)
      const tr = view.state.tr
      tr.setMeta(foldKey, { toggle: info.contentStart })
      tr.insertText(text, endPos, endPos)
      tr.setSelection(TextSelection.create(tr.doc, endPos + text.length))
      view.dispatch(tr)
      resetCustomCaret(view)
      return true
    },
  },
  appendTransaction(trs, _oldState, newState) {
    const lastTr = trs[trs.length - 1]
    if (lastTr.getMeta(foldKey)?.nodeSync) return null

    const s = foldKey.getState(newState)
    if (!s) return null
    const set = s.collapsedSet
    const doc = newState.doc

    const placeholders = new Map<number, number>()
    const orphaned: number[] = []
    for (const { pos } of scanDoc(doc).foldPlaceholders) {
      const $pos = doc.resolve(pos)
      let found = false
      for (let depth = $pos.depth; depth > 0; depth--) {
        const ancestor = $pos.node(depth)
        if (isFoldable(ancestor)) {
          placeholders.set($pos.start(depth), pos)
          found = true
          break
        }
      }
      if (!found) orphaned.push(pos)
    }

    const setArr = [...set].sort((a, b) => a - b)
    const phArr = [...placeholders.keys()].sort((a, b) => a - b)
    const inSync = setArr.length === phArr.length && setArr.every((v, i) => v === phArr[i])
    if (inSync && orphaned.length === 0) return null

    const tr = newState.tr
    let modified = false

    for (const pos of orphaned.sort((a, b) => b - a)) {
      tr.delete(pos, pos + 1)
      modified = true
    }
    const toRemove = [...placeholders.entries()]
      .filter(([cs]) => !set.has(cs))
      .sort((a, b) => b[1] - a[1])
    for (const [, pos] of toRemove) {
      tr.delete(pos, pos + 1)
      modified = true
    }
    const toInsert = [...set]
      .filter(cs => !placeholders.has(cs))
      .sort((a, b) => b - a)
    for (const contentStart of toInsert) {
      const node = doc.nodeAt(contentStart - 1)
      if (!node) continue
      if (node.type.name !== 'heading' && node.type.name !== 'list_item') continue
      const range = computeFoldRange(node, contentStart, doc)
      if (!range) continue
      tr.insert(range[0] - 1, schema.nodes.fold_placeholder.create())
      modified = true
    }

    if (!modified) return null
    tr.setMeta(foldKey, { nodeSync: true })
    tr.setMeta('addToHistory', false)
    return tr
  },
  view: (view) => {
    setCurrentFoldView(view)
    let prevCollapsed = new Set<number>()
    return {
      update(updatedView, prevState) {
        if (updatedView.isDestroyed) return
        const s = foldKey.getState(updatedView.state)
        if (!s) return
        if (prevState && prevState.doc !== updatedView.state.doc) {
          const prevFold = foldKey.getState(prevState)
          const sameSet = prevFold
            && prevFold.collapsedSet.size === s.collapsedSet.size
            && Array.from(s.collapsedSet).every(p => prevFold.collapsedSet.has(p))
          if (sameSet) cancelFoldAnimations(updatedView)
        }
        syncToggleState(updatedView, s)
        if (prevCollapsed.size > 0) {
          const docSize = updatedView.state.doc.content.size
          let stale = false
          for (const pos of prevCollapsed) {
            if (pos < 0 || pos > docSize) { stale = true; break }
          }
          if (stale) {
            prevCollapsed = new Set(s.collapsedSet)
            return
          }
        }
        if (
          s.collapsedSet.size === prevCollapsed.size
          && Array.from(s.collapsedSet).every(p => prevCollapsed.has(p))
        ) {
          return
        }
        let foldStore
        let filePath: string | null
        try {
          foldStore = useFoldStore()
          filePath = useDocumentStore().currentFilePath
        }
        catch {
          return
        }
        if (!foldStore || !filePath) {
          prevCollapsed = new Set(s.collapsedSet)
          return
        }
        for (const pos of prevCollapsed) {
          if (!s.collapsedSet.has(pos)) {
            const key = makeStableKeyForPos(updatedView.state.doc, pos)
            if (key) foldStore.setKey(filePath, key, false)
          }
        }
        for (const pos of s.collapsedSet) {
          if (!prevCollapsed.has(pos)) {
            const key = makeStableKeyForPos(updatedView.state.doc, pos)
            if (key) foldStore.setKey(filePath, key, true)
          }
        }
        prevCollapsed = new Set(s.collapsedSet)
      },
      destroy() {
        cancelFoldAnimations(view)
        clearCurrentFoldView(view)
      },
    }
  },
})

export const foldDecoration = foldDecoPlugin
