// ProseMirror 文档内文本搜索纯函数。
//
// 输出 Match[]（PM doc 坐标系下的 from/to）。
// 跨文本节点：每个 text node 各自 exec regex，匹配位置按 node pos 平移回 doc 坐标。

import type { Node } from 'prosemirror-model'
import { buildPattern, type FindOptions, type Match } from '@/components/editor/findreplace/pattern'
import {
  buildCharRefIndexMap,
  expandCharRefText,
  getCharRefSegments,
} from '../editor/charRef'
import {
  buildEscapeIndexMap,
  expandEscapedText,
  hasEscapeMark,
} from '../editor/escape'

/**
 * 在 ProseMirror doc 中找出所有 match 的位置。
 * 返回的 from/to 是 doc 坐标 —— 可直接喂给 TextSelection.create / tr.replaceWith。
 */
export function findMatchesInDoc(doc: Node, query: string, options: FindOptions): Match[] {
  const pat = buildPattern(query, options)
  if (!pat) return []
  const result: Match[] = []
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return
    const segments = getCharRefSegments(node)
    const variants: Array<{ text: string; map: number[] | null }> = [
      { text: node.text, map: null },
    ]
    if (segments) {
      variants.push({ text: expandCharRefText(segments), map: buildCharRefIndexMap(segments) })
    }
    if (hasEscapeMark(node)) {
      variants.push({ text: expandEscapedText(node.text), map: buildEscapeIndexMap(node.text) })
    }
    const seen = new Set<string>()
    for (const v of variants) {
      pat.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = pat.exec(v.text)) !== null) {
        if (m[0].length === 0) {
          pat.lastIndex++
          continue
        }
        let from = v.map ? v.map[m.index] : m.index
        let to = v.map ? v.map[m.index + m[0].length] : m.index + m[0].length
        if (to <= from) {
          from = Math.min(from, node.nodeSize - 1)
          to = node.nodeSize
        }
        const key = `${from}:${to}`
        if (seen.has(key)) continue
        seen.add(key)
        result.push({ from: pos + from, to: pos + to })
      }
    }
  })
  return result.sort((a, b) => a.from - b.from || a.to - b.to)
}
