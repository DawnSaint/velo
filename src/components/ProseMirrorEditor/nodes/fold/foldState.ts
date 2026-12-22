import { PluginKey } from 'prosemirror-state'
import type { DecorationSet } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { scanDoc } from '../docScanCache'

export interface FoldState {
  /** 折叠点绝对 pos(contentStart)集合 —— heading / list_item / code_block / frontmatter。 */
  collapsedSet: Set<number>
  /** 缓存的 DecorationSet;null 表示需要全量重建。 */
  decoSet: DecorationSet | null
}

export function initialFoldState(): FoldState {
  return { collapsedSet: new Set(), decoSet: null }
}

export const foldKey = new PluginKey<FoldState>('foldDecoration')

const FOLDABLE_TYPES = new Set(['heading', 'list_item', 'code_block', 'frontmatter'])
export const isFoldable = (n: PMNode) => FOLDABLE_TYPES.has(n.type.name)

// Cross-plugin 运行时集合，必须在 apply 阶段同步以便其他插件的 decorations 看到最新状态。
let foldedCodeBlockPosSet: Set<number> = new Set()
let foldedMermaidPosSet: Set<number> = new Set()
let foldedTocPosSet: Set<number> = new Set()
// 不含 code_block 自身折叠：自身折叠时 header 作为摘要保留，祖先折叠时 header 须一并隐藏。
let ancestorFoldedCodeBlockPosSet: Set<number> = new Set()

export function isCodeBlockFolded(codeBlockPos: number): boolean {
  return foldedCodeBlockPosSet.has(codeBlockPos)
}

export function isCodeBlockAncestorFolded(codeBlockPos: number): boolean {
  return ancestorFoldedCodeBlockPosSet.has(codeBlockPos)
}

export function isMermaidFolded(codeBlockPos: number): boolean {
  return foldedMermaidPosSet.has(codeBlockPos)
}

export function isTocFolded(tocPos: number): boolean {
  return foldedTocPosSet.has(tocPos)
}

export function recomputeFoldedCodeBlockPos(doc: PMNode, collapsedSet: Set<number>): void {
  const nextCode = new Set<number>()
  const nextMermaid = new Set<number>()
  const nextToc = new Set<number>()
  const nextAncestorFolded = new Set<number>()
  for (const triggerContentStart of collapsedSet) {
    if (triggerContentStart < 0 || triggerContentStart > doc.content.size) continue
    const triggerNode = doc.resolve(triggerContentStart).parent
    if (triggerNode.type.name === 'code_block') {
      const blockPos = triggerContentStart - 1
      if (blockPos < 0 || blockPos >= doc.content.size) continue
      nextCode.add(blockPos)
      const lang = (triggerNode.attrs.language as string) || ''
      if (lang === 'mermaid') nextMermaid.add(blockPos)
      continue
    }
    if (
      triggerNode.type.name !== 'heading'
      && triggerNode.type.name !== 'list_item'
    ) continue
    const blockPos = triggerContentStart - 1
    if (blockPos < 0 || blockPos >= doc.content.size) continue
    const blockNode = doc.nodeAt(blockPos)
    if (!blockNode) continue
    const range = computeFoldRange(blockNode, triggerContentStart, doc)
    if (!range) continue
    doc.nodesBetween(range[0], range[1], (n, p) => {
      if (p < 0 || p >= doc.content.size) return
      if (n.type.name === 'code_block') {
        nextCode.add(p)
        nextAncestorFolded.add(p)
        const lang = (n.attrs.language as string) || ''
        if (lang === 'mermaid') nextMermaid.add(p)
      }
      else if (n.type.name === 'toc') {
        nextToc.add(p)
      }
    })
  }
  foldedCodeBlockPosSet = nextCode
  foldedMermaidPosSet = nextMermaid
  foldedTocPosSet = nextToc
  ancestorFoldedCodeBlockPosSet = nextAncestorFolded
}

const KEY_PREFIX_HEADING = 'h'
const KEY_PREFIX_LI = 'li'
const KEY_PREFIX_CB = 'cb'
const KEY_PREFIX_FM = 'fm'
const KEY_TEXT_LIMIT = 80

/** 派生 block 的稳定 key(类型 + 内容前 80 字指纹)，供跨开关持久化。 */
export function makeStableKey(node: PMNode): string {
  const text = (() => {
    if (node.type.name === 'heading') return node.textContent || ''
    if (node.type.name === 'list_item') return node.firstChild?.textContent || ''
    if (node.type.name === 'code_block') return node.textContent || ''
    if (node.type.name === 'frontmatter') return node.textContent || ''
    return ''
  })().trim().replace(/\s+/g, ' ').slice(0, KEY_TEXT_LIMIT)

  if (node.type.name === 'heading') {
    return `${KEY_PREFIX_HEADING}${node.attrs.level as number}:${text}`
  }
  if (node.type.name === 'list_item') {
    return `${KEY_PREFIX_LI}:${text}`
  }
  if (node.type.name === 'code_block') {
    const lang = (node.attrs.language as string) || ''
    return `${KEY_PREFIX_CB}:${lang}:${text}`
  }
  if (node.type.name === 'frontmatter') {
    return `${KEY_PREFIX_FM}:${text}`
  }
  return ''
}

/** 切标签时 prevCollapsed 可能越界，nodeAt 前必须 bounds check。 */
export function makeStableKeyForPos(doc: PMNode, pos: number): string {
  if (pos < 0 || pos > doc.content.size) return ''
  const node = doc.nodeAt(pos)
  if (!node) return ''
  return isFoldable(node) ? makeStableKey(node) : ''
}

/** 算折叠区段 [from, to)；严格走 doc 顶层 children 序列避免 parent 跳变。 */
export function computeFoldRange(
  node: PMNode,
  contentStart: number,
  doc: PMNode,
): [number, number] | null {
  if (node.type.name === 'heading') {
    const thisLevel = node.attrs.level as number
    const headingType = node.type
    const myIndex = findDocChildIndex(doc, contentStart - 1)
    if (myIndex < 0) return null
    const after = myIndex + 1
    if (after >= doc.childCount) return null
    const headingEnd = childStartPos(doc, after)
    for (let i = after; i < doc.childCount; i++) {
      const child = doc.child(i)
      if (
        child.type === headingType
        && (child.attrs.level as number) <= thisLevel
      ) {
        return [headingEnd, childStartPos(doc, i)]
      }
    }
    return [headingEnd, doc.content.size]
  }

  if (node.type.name === 'list_item') {
    const firstChild = node.firstChild
    if (!firstChild) return null
    const firstChildEnd = contentStart + firstChild.nodeSize
    const listItemEnd = contentStart + node.content.size
    if (firstChildEnd >= listItemEnd) return null
    return [firstChildEnd, listItemEnd]
  }

  return null
}

function findDocChildIndex(doc: PMNode, pos: number): number {
  let p = 0
  for (let i = 0; i < doc.childCount; i++) {
    if (p === pos) return i
    p += doc.child(i).nodeSize
  }
  return -1
}

function childStartPos(doc: PMNode, i: number): number {
  let p = 0
  for (let k = 0; k < i; k++) p += doc.child(k).nodeSize
  return p
}

/** 只对完全落在 [from, to) 区间内的 block 调 callback，避免把跨越区间的外层容器挂上 velo-folded。 */
export function visitBlocksInRange(
  doc: PMNode,
  from: number,
  to: number,
  cb: (n: PMNode, pos: number) => void,
): void {
  let cursor = from
  while (cursor < to) {
    const $pos = doc.resolve(cursor)
    const parent = $pos.parent
    const index = $pos.index($pos.depth)
    if (index >= parent.childCount) break
    const child = parent.child(index)
    const childStart = cursor
    const childEnd = cursor + child.nodeSize
    if (child.isBlock && childStart >= from && childEnd <= to) {
      cb(child, childStart)
    }
    cursor = childEnd
  }
}

export function collectFoldableKeys(
  doc: PMNode,
): Array<{ contentStart: number, stableKey: string, type: string }> {
  const out: Array<{ contentStart: number, stableKey: string, type: string }> = []
  const scan = scanDoc(doc)
  for (const { node, pos } of scan.frontmatters) {
    const key = makeStableKey(node)
    if (key) out.push({ contentStart: pos + 1, stableKey: key, type: 'frontmatter' })
  }
  for (const { node, pos } of scan.headings) {
    if (node.content.size > 0) {
      const key = makeStableKey(node)
      if (key) out.push({ contentStart: pos + 1, stableKey: key, type: 'heading' })
    }
  }
  for (const { node, pos } of scan.listItems) {
    if (node.childCount > 1 && node.firstChild) {
      const key = makeStableKey(node)
      if (key) out.push({ contentStart: pos + 1, stableKey: key, type: 'list_item' })
    }
  }
  for (const { node, pos } of scan.codeBlocks) {
    const key = makeStableKey(node)
    if (key) out.push({ contentStart: pos + 1, stableKey: key, type: 'code_block' })
  }
  return out
}

export function keysToContentStarts(doc: PMNode, keys: string[]): Set<number> {
  if (keys.length === 0) return new Set()
  const set = new Set(keys)
  const positions = new Set<number>()
  for (const { contentStart, stableKey } of collectFoldableKeys(doc)) {
    if (set.has(stableKey)) positions.add(contentStart)
  }
  return positions
}
