// ProseMirror 侧的反斜杠转义辅助函数；纯字符串与 mdast 工具已下沉到 `@/lib/markdown/escapeUtils`。

import type { Node as PMNode } from 'prosemirror-model'
import { ESCAPE_MARK, expandEscapedText } from '@/lib/markdown/escapeUtils'

export {
  ESCAPE_MARK,
  ESCAPE_PAIR_RE,
  isEscapableChar,
  expandEscapedText,
  expandedOffsetFor,
  buildEscapeIndexMap,
} from '@/lib/markdown/escapeUtils'

export function hasEscapeMark(node: PMNode): boolean {
  return node.isText && node.marks.some(m => m.type.name === ESCAPE_MARK)
}

/**
 * 读取 doc 区间 [from, to) 的纯文本，同时把带 escape mark 的字符还原为 `\<char>`
 * （hardbreak 转为 `\n`）。供 inlineCode / inlineMath / mathBlock 等字面量语法在
 * 转换时还原用户键入的原始反斜杠。
 */
export function getRawTextExpandingEscapes(doc: PMNode, from: number, to: number): string {
  let out = ''
  doc.nodesBetween(from, to, (node, pos) => {
    const nodeEnd = pos + node.nodeSize
    if (pos >= to || nodeEnd <= from) return true
    if (node.isText) {
      const sliceStart = Math.max(0, from - pos)
      const sliceEnd = Math.min(node.nodeSize, to - pos)
      const slice = (node.text ?? '').slice(sliceStart, sliceEnd)
      out += hasEscapeMark(node) ? expandEscapedText(slice) : slice
      return false
    }
    if (node.type.name === 'hardbreak') {
      out += '\n'
      return false
    }
    return true
  })
  return out
}
