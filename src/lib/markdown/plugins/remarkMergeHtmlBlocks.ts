/**
 * 合并被空行拆开的纯 HTML 块级容器（如 `<div align="center">...\n\n<p>...</p>\n</div>`）。
 *
 * CommonMark Type 6 HTML 块遇到空行就会提前结束，导致一个跨空行的 `<div>...</div>`
 * 在 mdast 里被拆成多个独立 `html` 节点：
 *   1. `<div align="center">\n  <h1>Velo</h1>`（未闭合）
 *   2. `<p><img ... /><img ... /></p>`
 *   3. `<p><a ...>A</a> · <a ...>B</a></p>\n</div>`
 *
 * 浏览器直接拼接裸 HTML（如 GitHub）时 `<div align="center">` 会自然跨空行生效；
 * 但 Velo 的编辑器（HtmlNodeView）与导出（htmlRenderer）把每个 `html` 节点单独
 * DOMPurify 并包在各自的 `.velo-html-block` 容器里，首个块里的 `<div>` 会被提前
 * 自动闭合，后续 `<p>` 脱离居中容器、孤立 `</div>` 被丢弃。
 *
 * 本插件只在**全部中间节点都是 `html`（含 preserveEmptyLine 注入的 `<br />` 占位）
 * 或仅含纯文本 / 行内 HTML 标签的 `paragraph`，且后续块把未闭合标签栈归零**时合并，
 * 保留首尾 position 供原文切片基线复用。
 * 若中间夹带 Markdown 块（如列表、代码块）或带 Markdown 语法的行内节点（粗体、链接等），
 * 或标签从未闭合，则保持原样不动。
 */

interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
  _escapes?: number[]
  position?: {
    start?: { line: number; column: number; offset?: number }
    end?: { line: number; column: number; offset?: number }
  }
}

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const HTML_TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s+(?:"[^"]*"|'[^']*'|[^"'<>])*)?\s*\/?>/g

function updateTagStack(html: string, stack: string[]): void {
  const stripped = html.replace(HTML_COMMENT_RE, '')
  for (const m of stripped.matchAll(HTML_TAG_RE)) {
    const full = m[0]
    const tag = m[1].toLowerCase()
    if (full.startsWith('</')) {
      const idx = stack.lastIndexOf(tag)
      if (idx >= 0) stack.splice(idx)
    }
    else if (!full.endsWith('/>') && !VOID_HTML_TAGS.has(tag)) {
      stack.push(tag)
    }
  }
}

function isBlankPlaceholder(node: MdastNode): boolean {
  return node.type === 'html' && node.value === '<br />'
}

/**
 * 提取只含纯文本与行内 HTML 标签的 paragraph 原文。
 * 若包含任意 Markdown 行内语法（粗体 / 链接 / 行内代码 / 反斜杠转义等）、
 * 解码后的 `<tag` 字符实体，或 `[TOC]` 占位，则返回 null 拒绝合并。
 */
function extractPlainHtmlParagraph(node: MdastNode): string | null {
  if (node.type !== 'paragraph' || !Array.isArray(node.children) || node.children.length === 0) {
    return null
  }
  let out = ''
  for (const child of node.children) {
    if (child.type === 'text') {
      if (Array.isArray(child._escapes) && child._escapes.length > 0) return null
      const val = child.value ?? ''
      if (/<[a-zA-Z/!?]/.test(val)) return null
      out += val
    }
    else if (child.type === 'html') {
      out += child.value ?? ''
    }
    else {
      return null
    }
  }
  if (out.trim() === '[TOC]') return null
  return out
}

function joinHtmlSlice(
  nodes: MdastNode[],
  startIndex: number,
  extractedValues: Map<number, string>,
): string {
  let out = ''
  let pendingBlankLines = 0
  let prevEndLine: number | undefined
  for (let k = 0; k < nodes.length; k++) {
    const n = nodes[k]
    if (isBlankPlaceholder(n)) {
      pendingBlankLines++
      continue
    }
    const val = n.type === 'paragraph'
      ? (extractedValues.get(startIndex + k) ?? '')
      : (n.value ?? '')
    const curStartLine = n.position?.start?.line
    if (!out) {
      out = val
    }
    else if (
      pendingBlankLines === 0
      && prevEndLine != null
      && curStartLine != null
      && curStartLine - prevEndLine === 1
    ) {
      out += '\n' + val
    }
    else {
      out += '\n\n' + '\n'.repeat(pendingBlankLines) + val
    }
    prevEndLine = n.position?.end?.line
    pendingBlankLines = 0
  }
  return out
}

function mergeChildren(children: MdastNode[]): void {
  const out: MdastNode[] = []
  let i = 0
  while (i < children.length) {
    const cur = children[i]
    if (cur.type !== 'html' || isBlankPlaceholder(cur) || !cur.value) {
      if (Array.isArray(cur.children)) mergeChildren(cur.children)
      out.push(cur)
      i++
      continue
    }

    const stack: string[] = []
    updateTagStack(cur.value, stack)
    if (stack.length === 0) {
      out.push(cur)
      i++
      continue
    }

    let matchEnd = -1
    const extractedValues = new Map<number, string>()
    for (let j = i + 1; j < children.length; j++) {
      const next = children[j]
      if (next.type === 'html') {
        if (isBlankPlaceholder(next)) continue
        if (next.value) updateTagStack(next.value, stack)
        if (stack.length === 0) {
          matchEnd = j
          break
        }
        continue
      }
      if (next.type === 'paragraph') {
        const plain = extractPlainHtmlParagraph(next)
        if (plain == null) break
        extractedValues.set(j, plain)
        updateTagStack(plain, stack)
        if (stack.length === 0) {
          matchEnd = j
          break
        }
        continue
      }
      break
    }

    if (matchEnd > i) {
      const slice = children.slice(i, matchEnd + 1)
      const firstPos = slice[0].position?.start
      const lastPos = slice[slice.length - 1].position?.end
      const merged: MdastNode = {
        type: 'html',
        value: joinHtmlSlice(slice, i, extractedValues),
      }
      if (firstPos && lastPos) {
        merged.position = { start: firstPos, end: lastPos }
      }
      out.push(merged)
      i = matchEnd + 1
    }
    else {
      out.push(cur)
      i++
    }
  }

  children.length = 0
  children.push(...out)
}

export function remarkMergeHtmlBlocks() {
  return (tree: MdastNode) => {
    if (Array.isArray(tree.children)) {
      mergeChildren(tree.children)
    }
  }
}
