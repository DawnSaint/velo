// 源代码模式 Markdown 编辑快捷键 —— 对齐 WYSIWYG 肌肉记忆:
//   - Mod-b: 包裹 / 取消包裹 **粗体**
//   - Mod-i: 包裹 / 取消包裹 *斜体*(不误拆 **)
//   - Mod-k: 插入 / 包裹 [text](url)
//   - Enter: 列表行自动续接(- / * / + / 1. / - [ ] ),空列表项回车退出列表

import { EditorView, keymap, type KeyBinding } from '@codemirror/view'
import { EditorSelection, type Text } from '@codemirror/state'

const URL_RE = /^https?:\/\/\S+$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const TASK_LIST_RE = /^(\s*)([-*+])\s+\[([ xX])\]\s+(.*)$/
const BULLET_LIST_RE = /^(\s*)([-*+])\s+(.*)$/
const ORDERED_LIST_RE = /^(\s*)(\d+)([.)])\s+(.*)$/

/** 判断指定行是否位于 Frontmatter 或围栏代码块内部(块内不做列表自动续行)。 */
function isInsideRawBlock(doc: Text, targetLine: number): boolean {
  let fmEnd = 0
  if (doc.lines >= 2) {
    const first = doc.line(1).text.trimEnd()
    if (first === '---' || first === '+++') {
      const limit = Math.min(doc.lines, 200)
      for (let n = 2; n <= limit; n++) {
        const t = doc.line(n).text.trimEnd()
        if (t === first || (first === '---' && t === '...')) {
          fmEnd = n
          break
        }
      }
    }
  }
  if (fmEnd > 0 && targetLine <= fmEnd) return true

  let fenceChar = ''
  let fenceLen = 0
  for (let n = fmEnd > 0 ? fmEnd + 1 : 1; n <= targetLine; n++) {
    const text = doc.line(n).text
    if (!fenceChar) {
      const m = FENCE_OPEN_RE.exec(text)
      if (m && (m[1][0] !== '`' || !m[2].includes('`'))) {
        fenceChar = m[1][0]
        fenceLen = m[1].length
        if (n === targetLine) return true
      }
    }
    else {
      if (n === targetLine) return true
      const trimmed = text.trimEnd()
      const m = FENCE_OPEN_RE.exec(trimmed)
      if (m && m[1][0] === fenceChar && m[1].length >= fenceLen && m[2].trim() === '') {
        fenceChar = ''
        fenceLen = 0
      }
    }
  }
  return false
}

/** 检查 from 左侧、to 右侧是否恰好被 marker 包裹。
 *  单 `*` 时排除 `**` 边界(例如 `**bold**` 外侧不算 `*` 包裹,但 `***bold***` 算)。 */
function isWrappedOutside(doc: Text, from: number, to: number, marker: string): boolean {
  const mLen = marker.length
  if (from < mLen || to + mLen > doc.length) return false
  if (doc.sliceString(from - mLen, from) !== marker) return false
  if (doc.sliceString(to, to + mLen) !== marker) return false
  if (marker === '*') {
    const leftExtra = from >= 2 && doc.sliceString(from - 2, from - 1) === '*'
    const rightExtra = to + 2 <= doc.length && doc.sliceString(to + 1, to + 2) === '*'
    const leftTriple = from >= 3 && doc.sliceString(from - 3, from) === '***'
    const rightTriple = to + 3 <= doc.length && doc.sliceString(to, to + 3) === '***'
    // 恰好 `**` 包裹而非 `*` 或 `***` 时,不是斜体包裹
    if (leftExtra && rightExtra && !leftTriple && !rightTriple) return false
  }
  return true
}

/** 检查选区本身两端是否自带 marker。 */
function isWrappedInside(selected: string, marker: string): boolean {
  const mLen = marker.length
  if (selected.length < mLen * 2) return false
  if (!selected.startsWith(marker) || !selected.endsWith(marker)) return false
  if (marker === '*') {
    const startsDouble = selected.startsWith('**') && !selected.startsWith('***')
    const endsDouble = selected.endsWith('**') && !selected.endsWith('***')
    if (startsDouble && endsDouble) return false
  }
  return true
}

/** 包裹 / 取消包裹行内标记(** / *)。 */
export function toggleInlineWrap(view: EditorView, marker: string): boolean {
  if (!view.state.facet(EditorView.editable)) return false
  const doc = view.state.doc
  const mLen = marker.length
  view.dispatch(view.state.changeByRange((range) => {
    const { from, to } = range
    if (isWrappedOutside(doc, from, to, marker)) {
      return {
        changes: [
          { from: from - mLen, to: from, insert: '' },
          { from: to, to: to + mLen, insert: '' },
        ],
        range: EditorSelection.range(from - mLen, to - mLen),
      }
    }
    if (from === to) {
      return {
        changes: { from, to, insert: marker + marker },
        range: EditorSelection.cursor(from + mLen),
      }
    }
    const selected = doc.sliceString(from, to)
    if (isWrappedInside(selected, marker)) {
      const inner = selected.slice(mLen, selected.length - mLen)
      return {
        changes: { from, to, insert: inner },
        range: EditorSelection.range(from, from + inner.length),
      }
    }
    return {
      changes: { from, to, insert: `${marker}${selected}${marker}` },
      range: EditorSelection.range(from + mLen, to + mLen),
    }
  }))
  return true
}

/** 插入 / 包裹 Markdown 链接 `[text](url)`。 */
export function insertMarkdownLink(view: EditorView): boolean {
  if (!view.state.facet(EditorView.editable)) return false
  const doc = view.state.doc
  view.dispatch(view.state.changeByRange((range) => {
    const { from, to } = range
    if (from === to) {
      return {
        changes: { from, to, insert: '[]()' },
        range: EditorSelection.cursor(from + 1),
      }
    }
    const selected = doc.sliceString(from, to)
    if (URL_RE.test(selected.trim())) {
      const url = selected.trim()
      return {
        changes: { from, to, insert: `[](${url})` },
        range: EditorSelection.cursor(from + 1),
      }
    }
    const insert = `[${selected}]()`
    return {
      changes: { from, to, insert },
      range: EditorSelection.cursor(from + selected.length + 3),
    }
  }))
  return true
}

/** 列表行回车自动续接(- / * / + / 1. / - [ ] );空列表项回车清除前缀退出列表。 */
export function continueMarkdownList(view: EditorView): boolean {
  if (!view.state.facet(EditorView.editable)) return false
  const sel = view.state.selection
  if (sel.ranges.length !== 1 || !sel.main.empty) return false
  const pos = sel.main.head
  const doc = view.state.doc
  const line = doc.lineAt(pos)

  if (isInsideRawBlock(doc, line.number)) return false

  const text = line.text
  const col = pos - line.from

  let prefixLen = 0
  let content = ''
  let nextPrefix = ''

  const taskMatch = TASK_LIST_RE.exec(text)
  if (taskMatch) {
    const [, indent, marker, , rest] = taskMatch
    prefixLen = text.length - rest.length
    content = rest
    nextPrefix = `${indent}${marker} [ ] `
  }
  else {
    const bulletMatch = BULLET_LIST_RE.exec(text)
    if (bulletMatch) {
      const [, indent, marker, rest] = bulletMatch
      prefixLen = text.length - rest.length
      content = rest
      nextPrefix = `${indent}${marker} `
    }
    else {
      const orderedMatch = ORDERED_LIST_RE.exec(text)
      if (orderedMatch) {
        const [, indent, num, delim, rest] = orderedMatch
        prefixLen = text.length - rest.length
        content = rest
        nextPrefix = `${indent}${Number(num) + 1}${delim} `
      }
    }
  }

  if (!nextPrefix) return false
  // 光标在列表前缀之前(例如行首)时交回默认换行
  if (col < prefixLen) return false

  // 空列表项回车 → 清空前缀退出列表
  if (content.trim() === '') {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: EditorSelection.cursor(line.from),
      scrollIntoView: true,
    })
    return true
  }

  const insert = `\n${nextPrefix}`
  view.dispatch({
    changes: { from: pos, to: pos, insert },
    selection: EditorSelection.cursor(pos + insert.length),
    scrollIntoView: true,
  })
  return true
}

/**
 * 按当前快捷键绑定构建 CM6 Markdown 键位扩展。
 * Enter 列表续行属于结构编辑键，始终保留。
 */
export function buildCmMarkdownKeymap(
  getBindings: (id: string) => readonly string[],
  onInsertTable?: (view: EditorView) => boolean,
) {
  const bindings: KeyBinding[] = []
  for (const key of getBindings('format.bold')) {
    bindings.push({ key, preventDefault: true, run: (view) => toggleInlineWrap(view, '**') })
  }
  for (const key of getBindings('format.italic')) {
    bindings.push({ key, preventDefault: true, run: (view) => toggleInlineWrap(view, '*') })
  }
  for (const key of getBindings('format.link')) {
    bindings.push({ key, preventDefault: true, run: (view) => insertMarkdownLink(view) })
  }
  if (onInsertTable) {
    for (const key of getBindings('table.insert')) {
      bindings.push({ key, preventDefault: true, run: onInsertTable })
    }
  }
  bindings.push({ key: 'Enter', run: (view) => continueMarkdownList(view) })
  return keymap.of(bindings)
}

export const cmMarkdownKeymap = keymap.of([
  {
    key: 'Mod-b',
    preventDefault: true,
    run: (view) => toggleInlineWrap(view, '**'),
  },
  {
    key: 'Mod-i',
    preventDefault: true,
    run: (view) => toggleInlineWrap(view, '*'),
  },
  {
    key: 'Mod-k',
    preventDefault: true,
    run: (view) => insertMarkdownLink(view),
  },
  {
    key: 'Enter',
    run: (view) => continueMarkdownList(view),
  },
])
