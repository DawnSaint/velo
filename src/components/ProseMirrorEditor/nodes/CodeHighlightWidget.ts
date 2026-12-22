// 代码块高亮插件入口 —— inline decoration(高亮) + widget(header 标题栏)。
// 按职责拆分为 ./codeHighlight/{codeThemeColors,codeHeaderWidget,codeHighlightBuilders}，此处装配插件并重导出公开接口。

import { Plugin } from 'prosemirror-state'
import type { Decoration } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import type { Highlighter } from 'shiki'
import { useEditorStore } from '@/stores/editor'
import {
  ensureTheme,
  setDecorationRebuildCallback,
  DEFAULT_LIGHT_THEME,
  DEFAULT_DARK_THEME,
} from '@/lib/codeHighlight/codeBlockLangs'
import { foldKey } from './FoldDecoration'
import { lineNumbersKey } from './CodeLineNumberWidget'
import { codeWrapKey } from './CodeWrapPlugin'
import { scanDoc } from './docScanCache'
import { getViewport, isInViewport, viewportKey } from './viewportPlugin'
import { LOCALE_CHANGED_META } from '../editor/transactionMeta'
import { dismissActiveMoreMenu } from './codeHighlight/codeHeaderWidget'
import {
  type CodeHighlightState,
  applyViewportSticky,
  buildCodeHighlightDecorations,
  buildDecosForCodeBlock,
  buildDecosForFrontmatter,
  codeHighlightKey,
  findActiveCodeBlockPos,
  makeInitialState,
  mapSeenSet,
  pruneOrphanCodeHeaders,
  syncActiveDeco,
} from './codeHighlight/codeHighlightBuilders'

export { renderFoldPreview } from './codeHighlight/codeThemeColors'
export { codeHighlightKey, setCodeBlockLanguage } from './codeHighlight/codeHighlightBuilders'

export const codeHighlightPlugin = new Plugin<CodeHighlightState>({
  key: codeHighlightKey,
  state: {
    init(_config, state) {
      return {
        ...makeInitialState(),
        activeCodePos: findActiveCodeBlockPos(state),
      }
    },
    apply(tr, prev, _oldState, newState) {
      const meta = tr.getMeta(codeHighlightKey) as
        | { highlighter?: Highlighter, lightTheme?: string, darkTheme?: string }
        | undefined
      const seenSet = mapSeenSet(prev.seenSet, tr)
      const activeCodePos = findActiveCodeBlockPos(newState)
      if (meta) {
        return {
          highlighter: meta.highlighter ?? prev.highlighter,
          lightTheme: meta.lightTheme ?? prev.lightTheme,
          darkTheme: meta.darkTheme ?? prev.darkTheme,
          seenSet,
          decoSet: null,
          activeCodePos,
        }
      }
      if (
        tr.getMeta(foldKey)
        || tr.getMeta(codeWrapKey)
        || tr.getMeta(lineNumbersKey)
        || tr.getMeta(LOCALE_CHANGED_META)
      ) {
        return { ...prev, seenSet, activeCodePos, decoSet: null }
      }
      if (tr.getMeta(viewportKey)) {
        if (!prev.decoSet) {
          const built = buildCodeHighlightDecorations(
            newState, prev.highlighter, prev.lightTheme, prev.darkTheme, seenSet, activeCodePos,
          )
          return { ...prev, seenSet, activeCodePos, decoSet: built }
        }
        const nextState = applyViewportSticky(prev, seenSet, newState)
        if (activeCodePos !== prev.activeCodePos && nextState.decoSet) {
          return {
            ...nextState,
            activeCodePos,
            decoSet: syncActiveDeco(nextState.decoSet, newState.doc, activeCodePos),
          }
        }
        return { ...nextState, activeCodePos }
      }
      if (!tr.docChanged) {
        if (activeCodePos === prev.activeCodePos) return prev
        if (!prev.decoSet) return { ...prev, activeCodePos }
        return {
          ...prev,
          activeCodePos,
          decoSet: syncActiveDeco(prev.decoSet, newState.doc, activeCodePos),
        }
      }
      if (!prev.decoSet) {
        const built = buildCodeHighlightDecorations(
          newState, prev.highlighter, prev.lightTheme, prev.darkTheme, seenSet, activeCodePos,
        )
        return { ...prev, seenSet, activeCodePos, decoSet: built }
      }

      let newSet = prev.decoSet.map(tr.mapping, tr.doc)
      newSet = pruneOrphanCodeHeaders(newSet, tr.doc)

      // AttrStep 的 getMap() 为空，需显式取 pos 映射到新 doc 坐标。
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
      if (dirtyRanges.length === 0) {
        if (activeCodePos !== prev.activeCodePos) {
          newSet = syncActiveDeco(newSet, tr.doc, activeCodePos)
        }
        return { ...prev, seenSet, activeCodePos, decoSet: newSet }
      }

      const scan = scanDoc(tr.doc)
      const foldState = foldKey.getState(newState)

      const affectedCodeBlocks: Array<{ pos: number; node: PMNode }> = []
      const affectedFrontmatters: Array<{ pos: number; node: PMNode }> = []
      for (const range of dirtyRanges) {
        for (const { node, pos } of scan.codeBlocks) {
          if (pos + node.nodeSize >= range.from && pos <= range.to) {
            if (!affectedCodeBlocks.some(cb => cb.pos === pos)) {
              affectedCodeBlocks.push({ pos, node })
            }
          }
        }
        for (const { node, pos } of scan.frontmatters) {
          if (pos + node.nodeSize >= range.from && pos <= range.to) {
            if (!affectedFrontmatters.some(fm => fm.pos === pos)) {
              affectedFrontmatters.push({ pos, node })
            }
          }
        }
      }

      if (affectedCodeBlocks.length === 0 && affectedFrontmatters.length === 0) {
        if (activeCodePos !== prev.activeCodePos) {
          newSet = syncActiveDeco(newSet, tr.doc, activeCodePos)
        }
        return { ...prev, seenSet, activeCodePos, decoSet: newSet }
      }

      for (const { pos, node } of affectedCodeBlocks) {
        newSet = newSet.remove(newSet.find(pos, pos + node.nodeSize))
      }
      for (const { pos, node } of affectedFrontmatters) {
        newSet = newSet.remove(newSet.find(pos, pos + node.nodeSize))
      }

      const newDecos: Decoration[] = []
      const viewport = getViewport(newState)
      for (const { node, pos } of affectedFrontmatters) {
        const blockStart = pos + 1
        if (!seenSet.has(blockStart) && !isInViewport(pos, node.nodeSize, viewport)) continue
        seenSet.add(blockStart)
        newDecos.push(...buildDecosForFrontmatter(
          tr.doc, node, pos, prev.highlighter, prev.lightTheme, prev.darkTheme,
        ))
      }
      for (const { node, pos } of affectedCodeBlocks) {
        const blockStart = pos + 1
        if (!seenSet.has(blockStart) && !isInViewport(pos, node.nodeSize, viewport)) continue
        seenSet.add(blockStart)
        const isFolded = foldState ? foldState.collapsedSet.has(blockStart) : false
        newDecos.push(...buildDecosForCodeBlock(
          tr.doc, node, pos, isFolded,
          prev.highlighter, prev.lightTheme, prev.darkTheme,
        ))
      }
      if (newDecos.length > 0) {
        newSet = newSet.add(tr.doc, newDecos)
      }
      newSet = syncActiveDeco(newSet, tr.doc, activeCodePos)

      return { ...prev, seenSet, activeCodePos, decoSet: newSet }
    },
  },
  props: {
    decorations(state) {
      const s = codeHighlightKey.getState(state)
      if (!s) return null
      return s.decoSet ?? buildCodeHighlightDecorations(
        state, s.highlighter, s.lightTheme, s.darkTheme, s.seenSet, s.activeCodePos,
      )
    },
  },
  view: (view) => {
    ;(async () => {
      const store = useEditorStore()
      const lightEns = store.codeLightTheme || DEFAULT_LIGHT_THEME
      const darkEns = store.codeDarkTheme || DEFAULT_DARK_THEME
      const hlReady = await ensureTheme(lightEns)
      await ensureTheme(darkEns)
      if (view.isDestroyed) return
      view.dispatch(view.state.tr.setMeta(codeHighlightKey, {
        highlighter: hlReady,
        lightTheme: store.codeLightTheme,
        darkTheme: store.codeDarkTheme,
      }))
    })().catch((err) => {
      console.warn('[codeHighlight] shiki highlighter 加载失败:', err)
    })

    let rafId = 0
    setDecorationRebuildCallback(() => {
      if (view.isDestroyed || rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        if (view.isDestroyed) return
        const s = codeHighlightKey.getState(view.state)
        if (!s) return
        view.dispatch(view.state.tr.setMeta(codeHighlightKey, {
          highlighter: s.highlighter,
          lightTheme: s.lightTheme,
          darkTheme: s.darkTheme,
        }))
      })
    })
    return {
      destroy: () => {
        dismissActiveMoreMenu()
        if (rafId) {
          cancelAnimationFrame(rafId)
          rafId = 0
        }
        setDecorationRebuildCallback(null)
      },
    }
  },
})
