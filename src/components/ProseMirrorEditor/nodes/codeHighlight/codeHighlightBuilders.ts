import { PluginKey, TextSelection } from 'prosemirror-state'
import type { EditorState, Transaction } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import type { Highlighter } from 'shiki'
import { useEditorStore } from '@/stores/editor'
import {
  getHighlighterSync,
  getTokensCached,
  hashCode,
  DEFAULT_LIGHT_THEME,
  DEFAULT_DARK_THEME,
} from '@/lib/codeHighlight/codeBlockLangs'
import { tokenizeMermaid } from '@/lib/codeHighlight/mermaidTokenizer'
import { foldKey, isCodeBlockAncestorFolded } from '../FoldDecoration'
import { lineNumbersKey, isCodeBlockLineNumbersEnabled } from '../CodeLineNumberWidget'
import { codeWrapKey, isCodeBlockWrapped } from '../CodeWrapPlugin'
import { scanDoc } from '../docScanCache'
import { getViewport, isInViewport } from '../viewportPlugin'
import { currentLocale } from '@/i18n'
import { getMermaidColors, renderFoldPreview, tokensToDecos } from './codeThemeColors'
import { makeHeaderDom } from './codeHeaderWidget'

export interface CodeHighlightState {
  highlighter: Highlighter | null
  lightTheme: string
  darkTheme: string
  /** 粘性 decoration 已访问集合：滚出视口后保留装饰，滚回零重建。 */
  seenSet: Set<number>
  decoSet: DecorationSet | null
  activeCodePos: number | null
}

export const codeHighlightKey = new PluginKey<CodeHighlightState>('codeHighlight')

export const CODE_HEADER_KEY_PREFIX = 'code-header:'
const CODE_ACTIVE_KEY_PREFIX = 'code-active:'

export function makeInitialState(): CodeHighlightState {
  let light = DEFAULT_LIGHT_THEME
  let dark = DEFAULT_DARK_THEME
  try {
    const store = useEditorStore()
    if (store.codeLightTheme != null) light = store.codeLightTheme
    if (store.codeDarkTheme != null) dark = store.codeDarkTheme
  }
  catch { /* pinia 未就绪 / 单元测试场景 */ }
  return {
    highlighter: getHighlighterSync(),
    lightTheme: light,
    darkTheme: dark,
    seenSet: new Set<number>(),
    decoSet: null,
    activeCodePos: null,
  }
}

export function findActiveCodeBlockPos(state: EditorState): number | null {
  const { $from, $to } = state.selection
  const name = $from.parent.type.name
  if ((name === 'code_block' || name === 'frontmatter') && $from.sameParent($to)) {
    return $from.before($from.depth)
  }
  return null
}

function makeActiveDeco(doc: PMNode, pos: number | null): Decoration | null {
  if (pos == null) return null
  const node = doc.nodeAt(pos)
  if (!node || (node.type.name !== 'code_block' && node.type.name !== 'frontmatter')) return null
  return Decoration.node(pos, pos + node.nodeSize, { class: 'velo-code-active' }, {
    key: `${CODE_ACTIVE_KEY_PREFIX}${pos}`,
  })
}

export function buildDecosForFrontmatter(
  doc: PMNode,
  node: PMNode,
  pos: number,
  hl: Highlighter | null,
  lightTheme: string,
  darkTheme: string,
): Decoration[] {
  if (!hl) return []
  const lang = (node.attrs.lang as string) || 'yaml'
  const blockStart = pos + 1
  const blockEnd = pos + node.nodeSize - 1
  if (blockStart >= blockEnd) return []
  const code = doc.textBetween(blockStart, blockEnd, '\n', '\n')
  const result = getTokensCached(hl, code, lang, lightTheme, darkTheme)
  if (!result) return []
  return tokensToDecos(result.tokens, blockStart, blockEnd)
}

export function buildDecosForCodeBlock(
  doc: PMNode,
  node: PMNode,
  pos: number,
  isFolded: boolean,
  hl: Highlighter | null,
  lightTheme: string,
  darkTheme: string,
): Decoration[] {
  const decos: Decoration[] = []
  const lang = (node.attrs.language as string) || ''
  const isMermaid = lang === 'mermaid'
  const renderHeader = !isMermaid
  const blockStart = pos + 1
  const blockEnd = pos + node.nodeSize - 1
  const code = blockStart < blockEnd
    ? doc.textBetween(blockStart, blockEnd, '\n', '\n')
    : ''
  const isWrapped = isCodeBlockWrapped(pos)
  const hasLineNumbers = isCodeBlockLineNumbersEnabled(pos)
  if (isCodeBlockAncestorFolded(pos)) return []
  if (renderHeader) {
    const previewColored = Boolean(
      lang && !isMermaid && hl && getTokensCached(hl, code, lang, lightTheme, darkTheme),
    )
    const key = `${CODE_HEADER_KEY_PREFIX}${pos}:${lang}:${hashCode(code)}:${isWrapped}:${hasLineNumbers}:${currentLocale.value}:${lightTheme}:${darkTheme}:${previewColored ? 1 : 0}`
    decos.push(
      Decoration.widget(pos, (view, getPos) => {
        const resolvePos = () => {
          const live = getPos()
          return typeof live === 'number' ? live : pos
        }
        return makeHeaderDom(
          pos, lang,
          () => {
            const livePos = resolvePos()
            const liveNode = view && !view.isDestroyed ? view.state.doc.nodeAt(livePos) : null
            if (liveNode && liveNode.type.name === 'code_block') return liveNode.textContent
            return code
          },
          isFolded,
          () => {
            if (!view || view.isDestroyed) return
            view.dispatch(view.state.tr.setMeta(foldKey, { toggle: resolvePos() + 1 }))
          },
          isWrapped,
          () => {
            if (!view || view.isDestroyed) return
            view.dispatch(view.state.tr.setMeta(codeWrapKey, { toggle: resolvePos() }))
          },
          hasLineNumbers,
          () => {
            if (!view || view.isDestroyed) return
            view.dispatch(view.state.tr.setMeta(lineNumbersKey, { toggle: resolvePos() }))
          },
          (newLang: string) => {
            if (!view || view.isDestroyed) return
            setCodeBlockLanguage(view.state, resolvePos(), newLang, (tr) => { view.dispatch(tr) })
          },
          () => {
            if (!view || view.isDestroyed) return
            view.focus()
            const $pos = view.state.doc.resolve(resolvePos() + 1)
            view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))
          },
          (el: HTMLElement, liveCode: string) => {
            const s = view && !view.isDestroyed ? codeHighlightKey.getState(view.state) : null
            renderFoldPreview(
              el,
              liveCode,
              lang,
              s?.highlighter ?? hl,
              s?.lightTheme ?? lightTheme,
              s?.darkTheme ?? darkTheme,
            )
          },
          false,
        )
      }, { side: -1, key, ignoreSelection: true, stopEvent: () => true }),
    )
  }
  if (!lang || blockStart >= blockEnd || isFolded) return decos

  if (lang === 'mermaid') {
    const colors = getMermaidColors(hl, lightTheme, darkTheme)
    if (!colors) return decos
    const mermaidLines = tokenizeMermaid(code)
    for (const line of mermaidLines) {
      for (const token of line) {
        const from = blockStart + token.offset
        const to = from + token.content.length
        if (from >= to || from < blockStart || to > blockEnd) continue
        const c = colors[token.type]
        if (!c) continue
        const parts: string[] = []
        if (c.light) parts.push(`--shiki-light:${c.light}`)
        if (c.dark) parts.push(`--shiki-dark:${c.dark}`)
        if (parts.length === 0) continue
        decos.push(Decoration.inline(from, to, { style: parts.join(';') }))
      }
    }
    return decos
  }

  if (!hl) return decos
  const result = getTokensCached(hl, code, lang, lightTheme, darkTheme)
  if (!result) return decos
  return decos.concat(tokensToDecos(result.tokens, blockStart, blockEnd))
}

export function buildCodeHighlightDecorations(
  state: EditorState,
  hl: Highlighter | null,
  lightTheme: string,
  darkTheme: string,
  seenSet: Set<number>,
  activeCodePos: number | null,
): DecorationSet {
  const decos: Decoration[] = []
  const foldState = foldKey.getState(state)
  const scan = scanDoc(state.doc)
  const viewport = getViewport(state)
  for (const { node, pos } of scan.frontmatters) {
    const blockStart = pos + 1
    if (!seenSet.has(blockStart) && !isInViewport(pos, node.nodeSize, viewport)) continue
    seenSet.add(blockStart)
    decos.push(...buildDecosForFrontmatter(state.doc, node, pos, hl, lightTheme, darkTheme))
  }
  for (const { node, pos } of scan.codeBlocks) {
    const blockStart = pos + 1
    const isFolded = foldState ? foldState.collapsedSet.has(blockStart) : false
    if (!isFolded && !seenSet.has(blockStart) && !isInViewport(pos, node.nodeSize, viewport)) continue
    seenSet.add(blockStart)
    decos.push(...buildDecosForCodeBlock(
      state.doc, node, pos, isFolded, hl, lightTheme, darkTheme,
    ))
  }
  const activeDeco = makeActiveDeco(state.doc, activeCodePos)
  if (activeDeco) decos.push(activeDeco)
  return DecorationSet.create(state.doc, decos)
}

/** 清理锚点已不在任何存活 code_block 起点的孤儿 header widget（side:-1 在删除左边界不会被 map 丢弃）。 */
export function pruneOrphanCodeHeaders(set: DecorationSet, doc: PMNode): DecorationSet {
  const livePos = new Set<number>()
  for (const { pos } of scanDoc(doc).codeBlocks) livePos.add(pos)
  const orphans = set.find(
    undefined, undefined,
    spec => typeof spec?.key === 'string' && spec.key.startsWith(CODE_HEADER_KEY_PREFIX),
  ).filter(deco => !livePos.has(deco.from))
  return orphans.length ? set.remove(orphans) : set
}

export function mapSeenSet(set: Set<number>, tr: Transaction): Set<number> {
  if (!tr.docChanged || set.size === 0) return set
  const mapped = new Set<number>()
  for (const pos of set) {
    mapped.add(tr.mapping.map(pos, -1))
  }
  return mapped
}

export function applyViewportSticky(
  prev: CodeHighlightState,
  seenSet: Set<number>,
  newState: EditorState,
): CodeHighlightState {
  if (!prev.decoSet) return { ...prev, seenSet, decoSet: null }

  const scan = scanDoc(newState.doc)
  const viewport = getViewport(newState)
  const foldState = foldKey.getState(newState)
  const newDecos: Decoration[] = []
  for (const { node, pos } of scan.codeBlocks) {
    const blockStart = pos + 1
    if (seenSet.has(blockStart)) continue
    const isFolded = foldState ? foldState.collapsedSet.has(blockStart) : false
    if (!isFolded && !isInViewport(pos, node.nodeSize, viewport)) continue
    newDecos.push(...buildDecosForCodeBlock(
      newState.doc, node, pos, isFolded,
      prev.highlighter, prev.lightTheme, prev.darkTheme,
    ))
    seenSet.add(blockStart)
  }
  for (const { node, pos } of scan.frontmatters) {
    const blockStart = pos + 1
    if (seenSet.has(blockStart)) continue
    if (!isInViewport(pos, node.nodeSize, viewport)) continue
    newDecos.push(...buildDecosForFrontmatter(
      newState.doc, node, pos, prev.highlighter, prev.lightTheme, prev.darkTheme,
    ))
    seenSet.add(blockStart)
  }
  if (newDecos.length === 0) return { ...prev, seenSet }
  return { ...prev, seenSet, decoSet: prev.decoSet.add(newState.doc, newDecos) }
}

export function syncActiveDeco(
  set: DecorationSet,
  doc: PMNode,
  activeCodePos: number | null,
): DecorationSet {
  const stale = set.find(
    undefined, undefined,
    spec => typeof spec?.key === 'string' && spec.key.startsWith(CODE_ACTIVE_KEY_PREFIX),
  )
  let next = stale.length ? set.remove(stale) : set
  const activeDeco = makeActiveDeco(doc, activeCodePos)
  if (activeDeco) next = next.add(doc, [activeDeco])
  return next
}

/** 改 code_block 的 language attr。 */
export function setCodeBlockLanguage(
  state: EditorState,
  pos: number,
  lang: string,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const node = state.doc.nodeAt(pos)
  if (!node || node.type.name !== 'code_block') return false
  if (dispatch) {
    dispatch(state.tr.setNodeAttribute(pos, 'language', lang))
  }
  return true
}
