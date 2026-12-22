import type { Schema, Node as PMNode, Mark } from 'prosemirror-model'
import type { Root } from 'mdast'
import { CHAR_REF_MARK, scanCharRefs } from './charRef'
import type { CharRefAt, CharRefSegment } from './charRef'
import { ESCAPE_MARK, isEscapableChar } from './escape'

export function annotateMathDelimiterCount(tree: Root, md: string): void {
  const visit = (node: any): void => {
    if (node.type === 'inlineMath') {
      const offset = node.position?.start?.offset
      if (typeof offset === 'number') {
        // offset 指向分隔符首个 `$`,向后数连续 $ (inlineMath position 含分隔符)
        let count = 0
        let i = offset
        while (i < md.length && md[i] === '$') { count++; i++ }
        node.delimiterCount = Math.max(1, Math.min(count, 2))
      }
      else {
        node.delimiterCount = 1
      }
    }
    if (Array.isArray(node.children)) {
      for (const c of node.children) visit(c)
    }
  }
  visit(tree)
}

/**
 * 从原始 markdown 文本回查 emphasis / strong 节点实际使用的分隔符(`*` / `_`),
 * 注入到 mdast 节点的 `_marker` 字段。mdast 的 emphasis/strong 节点本身不记录
 * 分隔符种类(只有 type + children),remarkStringify 用全局 option
 * (emphasis:'_' / strong:'*')决定输出。但 PM schema 的 emphasis/strong 有
 * marker attr(markSourceEdit 的 buildMarkSource 读它决定源码显示 `*xxx*` / `_xxx_`),
 * fromMarkdown 默认用 schema 默认值 `'*'`,会导致 `_xxx_` 加载后光标进入 mark
 * 源码编辑显示成 `*xxx*`。
 *
 * 与 annotateMathDelimiterCount 同范式:从 node.position.start.offset 回查 md 原文。
 * position 含分隔符本身(emphasis: md[start] 是首个 `_`/`*`;
 * strong: md[start] 和 md[start+1] 都是 `_`/`*`)。
 */
export function annotateEmphasisMarker(tree: Root, md: string): void {
  const visit = (node: any): void => {
    if (node.type === 'emphasis' || node.type === 'strong') {
      const offset = node.position?.start?.offset
      if (typeof offset === 'number' && offset < md.length) {
        const ch = md[offset]
        if (ch === '_' || ch === '*') {
          node._marker = ch
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const c of node.children) visit(c)
    }
  }
  visit(tree)
}

/**
 * 给 mdast text 节点标注字符实体位置(_charRefs)。
 *
 * remark-parse 已把实体解码进 node.value,字面量只剩在原文里。用 node.position.offset
 * 回查 preprocessSource 后的 md,模拟一遍解码得到「解码串下标 → 实体字面量」。
 * 与 annotateEmphasisMarker 同范式,只标能严格对齐的节点。
 */
export interface MdastLike {
  type?: string
  value?: unknown
  position?: { start?: { offset?: number }, end?: { offset?: number } }
  children?: MdastLike[]
  _charRefs?: CharRefAt[]
}

export function annotateCharRefs(tree: Root, md: string): void {
  const visit = (node: MdastLike): void => {
    // 不能用 node.value.includes('&') 过滤:实体解码后往往正好不含 &,
    // 纯实体文本(首尾&#x20;&#8203;相邻 / **&#x20; ... **)会被整段漏掉。
    if (node.type === 'text' && typeof node.value === 'string') {
      const start = node.position?.start?.offset
      const end = node.position?.end?.offset
      if (typeof start === 'number' && typeof end === 'number' && end <= md.length) {
        const refs = scanCharRefs(md.slice(start, end), node.value)
        if (refs?.length) node._charRefs = refs
      }
    }
    if (Array.isArray(node.children)) {
      for (const c of node.children) visit(c)
    }
  }
  visit(tree as unknown as MdastLike)
}

/**
 * 带实体 / 反斜杠转义标注的 mdast text → PM inline 节点。
 * 连续实体合成一个 text 节点(char_ref mark 带 segments),连续转义字符合成带
 * escape mark 的 text 节点,其余区间照旧拆 soft break。
 */
export function annotatedTextToPM(
  value: string,
  refs: CharRefAt[],
  escapes: number[],
  marks: readonly Mark[],
  schema: Schema,
): PMNode[] {
  const charRefType = schema.marks[CHAR_REF_MARK]
  const escapeType = schema.marks[ESCAPE_MARK]
  const escapeSet = new Set<number>()
  for (const idx of escapes) {
    if (idx >= 0 && idx < value.length && value[idx] !== '\n' && isEscapableChar(value[idx])) {
      escapeSet.add(idx)
    }
  }
  const out: PMNode[] = []
  let i = 0
  let refIdx = 0
  while (i < value.length) {
    if (charRefType && refIdx < refs.length && refs[refIdx].at === i) {
      const segments: CharRefSegment[] = []
      let cursor = i
      while (refIdx < refs.length && refs[refIdx].at === cursor) {
        const r = refs[refIdx]
        segments.push({ raw: r.raw, text: r.text })
        cursor += r.text.length
        refIdx++
      }
      out.push(schema.text(
        segments.map(s => s.text).join(''),
        marks.concat(charRefType.create({ segments })),
      ))
      i = cursor
      continue
    }
    if (escapeType && escapeSet.has(i)) {
      let end = i + 1
      while (end < value.length && escapeSet.has(end)
        && !(charRefType && refIdx < refs.length && refs[refIdx].at === end)) {
        end++
      }
      out.push(schema.text(
        value.slice(i, end),
        marks.concat(escapeType.create()),
      ))
      i = end
      continue
    }
    let end = i
    while (end < value.length && value[end] !== '\n'
      && !(charRefType && refIdx < refs.length && refs[refIdx].at === end)
      && !(escapeType && escapeSet.has(end))) {
      end++
    }
    if (end > i) out.push(schema.text(value.slice(i, end), marks))
    if (end < value.length && value[end] === '\n') {
      out.push(schema.node('hardbreak'))
      i = end + 1
    }
    else {
      i = end
    }
  }
  return out
}
