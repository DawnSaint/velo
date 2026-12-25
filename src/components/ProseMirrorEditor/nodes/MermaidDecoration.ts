// Mermaid SVG 渲染插件入口。
// 按职责拆分为 ./mermaid/{mermaidRenderer,mermaidWidget}，此处装配插件并重导出公开接口。

import { Plugin, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { EditorState } from 'prosemirror-state'
import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { isMermaidFolded, foldKey } from './FoldDecoration'
import { scanDoc } from './docScanCache'
import { getViewport, isInViewport, viewportKey } from './viewportPlugin'
import { currentLocale } from '@/i18n'
import { LOCALE_CHANGED_META } from '../editor/transactionMeta'
import { type MermaidDecoState, mermaidDecoKey } from './mermaid/mermaidKeys'
import {
  clearCurrentMermaidView,
  initialMermaidState,
  makeMermaidWidget,
  setCurrentMermaidView,
  toggleMermaidSourceAt,
} from './mermaid/mermaidWidget'

export {
  mermaidStandaloneSvg,
  mermaidPngBlob,
  copyMermaidAsImage,
} from './mermaid/mermaidRenderer'

export { mermaidDecoKey } from './mermaid/mermaidKeys'
export {
  ensureMermaidSourceVisibleAt,
  toggleMermaidSourceAt,
  deleteMermaidBlockAt,
} from './mermaid/mermaidWidget'

const MERMAID_WIDGET_KEY_PREFIX = 'mermaid-widget:'

function pruneStaleMermaidDecos(set: DecorationSet, doc: PMNode): DecorationSet {
  const livePos = new Set<number>()
  for (const { node, pos } of scanDoc(doc).codeBlocks) {
    if ((node.attrs.language as string) === 'mermaid') livePos.add(pos)
  }
  const stale = set.find().filter(deco => !livePos.has(deco.from))
  return stale.length ? set.remove(stale) : set
}

function findMermaidContentStartAtSelection(state: EditorState): number | null {
  const { $from, $to } = state.selection
  if (
    $from.parent.type.name === 'code_block'
    && ($from.parent.attrs.language as string) === 'mermaid'
    && $from.sameParent($to)
  ) {
    return $from.start($from.depth)
  }
  return null
}

function buildDecosForMermaidBlock(
  node: PMNode,
  pos: number,
  deco: MermaidDecoState,
): Decoration[] {
  const decos: Decoration[] = []
  const source = (node.textContent || '').trim()
  const absolutePos = pos + 1
  if (isMermaidFolded(pos)) return decos
  const isEditing = deco.editNodeSet.has(absolutePos)
  decos.push(Decoration.node(pos, pos + node.nodeSize, {
    'data-mermaid-source': isEditing ? 'visible' : 'hidden',
  }))
  decos.push(Decoration.widget(
    pos,
    (_view, getPos) => makeMermaidWidget(source, deco, absolutePos, isEditing, getPos),
    {
      block: true,
      side: -1,
      key: `${MERMAID_WIDGET_KEY_PREFIX}${isEditing ? 'edit' : 'view'}:${currentLocale.value}:${source}`,
      ignoreSelection: true,
    },
  ))
  return decos
}

function buildDecorations(state: EditorState, deco: MermaidDecoState): DecorationSet {
  const decos: Decoration[] = []
  const viewport = getViewport(state)
  for (const { node, pos } of scanDoc(state.doc).codeBlocks) {
    if ((node.attrs.language as string) !== 'mermaid') continue
    const absolutePos = pos + 1
    if (!deco.seenSet.has(absolutePos) && !isInViewport(pos, node.nodeSize, viewport)) continue
    deco.seenSet.add(absolutePos)
    decos.push(...buildDecosForMermaidBlock(node, pos, deco))
  }
  return DecorationSet.create(state.doc, decos)
}

function applyViewportSticky(prev: MermaidDecoState, newState: EditorState): MermaidDecoState {
  if (!prev.decoSet) {
    return { ...prev, decoSet: buildDecorations(newState, prev) }
  }
  const viewport = getViewport(newState)
  const newDecos: Decoration[] = []
  for (const { node, pos } of scanDoc(newState.doc).codeBlocks) {
    if ((node.attrs.language as string) !== 'mermaid') continue
    const absolutePos = pos + 1
    if (prev.seenSet.has(absolutePos)) continue
    if (!isInViewport(pos, node.nodeSize, viewport)) continue
    prev.seenSet.add(absolutePos)
    newDecos.push(...buildDecosForMermaidBlock(node, pos, prev))
  }
  if (newDecos.length === 0) return prev
  return { ...prev, decoSet: prev.decoSet.add(newState.doc, newDecos) }
}

const mermaidDecoPlugin = new Plugin<MermaidDecoState>({
  key: mermaidDecoKey,
  state: {
    init: () => initialMermaidState(),
    apply(tr, prev, _oldState, newState) {
      const meta = tr.getMeta(mermaidDecoKey)
      if (!meta && !tr.docChanged) {
        if (tr.getMeta(LOCALE_CHANGED_META)) return { ...prev, decoSet: null }
        if (tr.getMeta(viewportKey)) return applyViewportSticky(prev, newState)
        return prev
      }

      const { svgCache, errorCache, pending } = prev
      let editNodeSet = new Set(prev.editNodeSet)
      let pendingFocusSet = new Set(prev.pendingFocusSet)
      let seenSet = prev.seenSet
      if (tr.docChanged && seenSet.size > 0) {
        const mappedSeen = new Set<number>()
        for (const pos of seenSet) mappedSeen.add(tr.mapping.map(pos, -1))
        seenSet = mappedSeen
      }

      if (meta) {
        if (meta.toggleEditAt !== undefined) {
          if (meta.toggleEditAt === -1) {
            editNodeSet = new Set()
            pendingFocusSet = new Set()
          }
          else {
            const pos = meta.toggleEditAt
            if (editNodeSet.has(pos)) {
              editNodeSet.delete(pos)
              pendingFocusSet.delete(pos)
            }
            else {
              editNodeSet.add(pos)
              pendingFocusSet.add(pos)
            }
          }
        }
        if (meta.consumeFocus !== undefined) {
          pendingFocusSet.delete(meta.consumeFocus)
        }
      }

      // 必须用 assoc=-1，避免在 content 起点 insertText 时把 pos 推到末尾导致 pre 误隐。
      const isLiveMermaidContentPos = (contentPos: number): boolean => {
        const blockStart = contentPos - 1
        if (blockStart < 0 || blockStart >= newState.doc.content.size) return false
        const n = newState.doc.nodeAt(blockStart)
        return Boolean(n && n.type.name === 'code_block' && (n.attrs.language as string) === 'mermaid')
      }
      if (editNodeSet.size > 0) {
        const mapped = new Set<number>()
        for (const pos of editNodeSet) {
          const m = tr.mapping.map(pos, -1)
          if (m != null && isLiveMermaidContentPos(m)) mapped.add(m)
        }
        editNodeSet = mapped
      }
      if (pendingFocusSet.size > 0) {
        const mapped = new Set<number>()
        for (const pos of pendingFocusSet) {
          const m = tr.mapping.map(pos, -1)
          if (m != null && isLiveMermaidContentPos(m)) mapped.add(m)
        }
        pendingFocusSet = mapped
      }

      if (meta && meta.toggleEditAt === undefined && !tr.docChanged && !tr.getMeta(foldKey) && !tr.getMeta(viewportKey)) {
        return { ...prev, editNodeSet, pendingFocusSet, seenSet }
      }

      if (meta?.toggleEditAt !== undefined) {
        const next: MermaidDecoState = {
          svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: null,
        }
        return { ...next, decoSet: buildDecorations(newState, next) }
      }

      if (meta || tr.getMeta(foldKey) || tr.getMeta(viewportKey) || !prev.decoSet) {
        return { svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: null }
      }

      let newSet = pruneStaleMermaidDecos(prev.decoSet.map(tr.mapping, tr.doc), tr.doc)

      const dirtyRanges: Array<{ from: number; to: number }> = []
      for (let i = 0; i < tr.steps.length; i++) {
        const step = tr.steps[i]
        const mapAfter = tr.mapping.slice(i + 1)
        let hasMapRange = false
        step.getMap().forEach((_os, _oe, ns, ne) => {
          hasMapRange = true
          dirtyRanges.push({ from: mapAfter.map(ns, -1), to: mapAfter.map(ne, 1) })
        })
        if (!hasMapRange && 'pos' in step && typeof (step as { pos?: unknown }).pos === 'number') {
          const mappedPos = mapAfter.map((step as { pos: number }).pos, -1)
          dirtyRanges.push({ from: mappedPos, to: mappedPos })
        }
      }

      const scan = scanDoc(tr.doc)
      const affected: Array<{ pos: number; node: PMNode }> = []
      for (const dr of dirtyRanges) {
        for (const { node, pos } of scan.codeBlocks) {
          if ((node.attrs.language as string) !== 'mermaid') continue
          if (pos + node.nodeSize >= dr.from && pos <= dr.to) {
            if (!affected.some(a => a.pos === pos)) affected.push({ pos, node })
          }
        }
      }
      if (affected.length === 0) {
        return { svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: newSet }
      }

      const mermaidState: MermaidDecoState = {
        svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: null,
      }
      for (const { pos, node } of affected) {
        newSet = newSet.remove(newSet.find(pos, pos + node.nodeSize))
      }
      const newDecos: Decoration[] = []
      const viewport = getViewport(newState)
      for (const { node, pos } of affected) {
        const absolutePos = pos + 1
        if (!seenSet.has(absolutePos) && !isInViewport(pos, node.nodeSize, viewport)) continue
        seenSet.add(absolutePos)
        newDecos.push(...buildDecosForMermaidBlock(node, pos, mermaidState))
      }
      if (newDecos.length > 0) {
        newSet = newSet.add(tr.doc, newDecos)
      }

      return { svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: newSet }
    },
  },
  props: {
    decorations(state) {
      const deco = mermaidDecoKey.getState(state)
      if (!deco) return null
      return deco.decoSet ?? buildDecorations(state, deco)
    },
  },
  view: (view: EditorView) => {
    setCurrentMermaidView(view)
    let focusing = false
    return {
      update(updatedView, prevState) {
        const curDeco = mermaidDecoKey.getState(updatedView.state) as MermaidDecoState | undefined
        if (!curDeco) return

        if (prevState && curDeco.editNodeSet.size > 0 && !focusing) {
          const prevMermaidPos = findMermaidContentStartAtSelection(prevState)
          const curMermaidPos = findMermaidContentStartAtSelection(updatedView.state)
          if (prevMermaidPos !== null && prevMermaidPos !== curMermaidPos) {
            const toCollapse = prevState.doc === updatedView.state.doc
              ? (curDeco.editNodeSet.has(prevMermaidPos) && !curDeco.pendingFocusSet.has(prevMermaidPos) ? [prevMermaidPos] : [])
              : Array.from(curDeco.editNodeSet).filter(p => p !== curMermaidPos && !curDeco.pendingFocusSet.has(p))
            if (toCollapse.length > 0) {
              queueMicrotask(() => {
                if (updatedView.isDestroyed) return
                const latest = mermaidDecoKey.getState(updatedView.state)
                if (!latest) return
                for (const targetPos of toCollapse) {
                  if (latest.editNodeSet.has(targetPos) && findMermaidContentStartAtSelection(updatedView.state) !== targetPos) {
                    toggleMermaidSourceAt(updatedView, targetPos)
                  }
                }
              })
            }
          }
        }

        if (curDeco.pendingFocusSet.size === 0 || focusing) return
        const focusPositions = Array.from(curDeco.pendingFocusSet)
        if (focusPositions.length === 0) return
        focusing = true
        queueMicrotask(() => {
          try {
            if (updatedView.isDestroyed) return
            const focusPos = focusPositions[focusPositions.length - 1]
            const node = updatedView.state.doc.nodeAt(focusPos)
            const insidePos = node
              ? Math.min(focusPos + node.content.size, updatedView.state.doc.content.size)
              : focusPos
            const $end = updatedView.state.doc.resolve(insidePos)
            const tr = updatedView.state.tr
              .setSelection(TextSelection.near($end, -1))
              .setMeta(mermaidDecoKey, { consumeFocus: focusPos })
            updatedView.dispatch(tr)
            updatedView.focus()
          }
          catch { /* swallow */ }
          finally {
            focusing = false
          }
        })
      },
      destroy() {
        clearCurrentMermaidView(view)
      },
    }
  },
})

export const mermaidDecoration = mermaidDecoPlugin
