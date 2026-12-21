// 行内源码编辑态的 Typora / Obsidian Live Preview 装饰器：
// 底层仍维持纯文本 session 状态机，在 props.decorations 阶段对当前活跃的
// [editFrom, editTo] 区间做轻量语法切分：
//   - 语法定界符（`**`/`*`/`~~`/`==`/`<u>`/`^`/`~`/`` ` ``/`[`/`](`/`)`）挂 `.velo-md-syntax`（浅灰弱化）
//   - 内容区挂对应排版 class（`.velo-md-strong` / `.velo-md-em` / `.velo-md-code` / `.velo-md-link` 等）
//   - 链接目标 `(url "title")` 挂 `.velo-md-link-url`（浅灰弱化）
// 当用户改坏语法（如删掉半边 `*` 或 `)`）时，装饰重算会实时撤销对应格式，即时反馈。

import { Decoration } from 'prosemirror-view'

export interface InlineDecoSpan {
  from: number
  to: number
  className: string
}

const ASCII_WORD_RE = /[a-zA-Z0-9]/
const WHITESPACE_RE = /\s/

/** 与 linkClick.ts 的 parseLinkSource 对齐，捕获 `[text](href "title")` 完整形态 */
const LINK_SOURCE_RE = /^\[([\s\S]*?)\]\(([^()']*?)(?:\s+"([^"]*)")?\s*\)\s*$/

/** 扫描并收集一段行内 Markdown 源码的装饰区间（offset 相对 source 起点）。 */
export function scanInlineMarkSpans(source: string): InlineDecoSpan[] {
  const spans: InlineDecoSpan[] = []
  scanRange(source, 0, source.length, spans)
  return spans
}

/** 扫描并收集链接源码 `[text](url)` 的装饰区间；若链接语法已残缺，降级只高亮内层行内标记。 */
export function scanLinkSourceSpans(source: string): InlineDecoSpan[] {
  const spans: InlineDecoSpan[] = []
  const match = source.match(LINK_SOURCE_RE)
  if (!match) {
    scanRange(source, 0, source.length, spans)
    return spans
  }

  const text = match[1]
  const textStart = 1
  const textEnd = textStart + text.length
  const closeBracketOpenParenEnd = textEnd + 2 // `](`
  const closeParenIdx = source.lastIndexOf(')')

  // `[`
  spans.push({ from: 0, to: 1, className: 'velo-md-syntax' })
  // 链接文本本体 + 递归高亮内层格式（如 `[**bold**](./a.md)` / ``[`code`](./a.md)``）
  if (textEnd > textStart) {
    spans.push({ from: textStart, to: textEnd, className: 'velo-md-link' })
    scanRange(source, textStart, textEnd, spans)
  }
  // `](`
  spans.push({ from: textEnd, to: closeBracketOpenParenEnd, className: 'velo-md-syntax' })
  // `url` 与可选 `"title"`
  if (closeParenIdx > closeBracketOpenParenEnd) {
    spans.push({ from: closeBracketOpenParenEnd, to: closeParenIdx, className: 'velo-md-link-url' })
  }
  // `)`
  if (closeParenIdx >= closeBracketOpenParenEnd) {
    spans.push({ from: closeParenIdx, to: closeParenIdx + 1, className: 'velo-md-syntax' })
  }

  return spans
}

/** 返回源码字符串中所有行内代码内容区（`.velo-md-code`）的相对区间 `[from, to]`。 */
export function getInlineCodeSourceRanges(
  source: string,
  mode: 'mark' | 'link',
): Array<[number, number]> {
  if (!source.includes('`')) return []
  const spans = mode === 'link' ? scanLinkSourceSpans(source) : scanInlineMarkSpans(source)
  const ranges: Array<[number, number]> = []
  for (const s of spans) {
    if (s.className === 'velo-md-code') {
      ranges.push([s.from, s.to])
    }
  }
  return ranges
}

/** 将相对区间转成 ProseMirror Decoration.inline 列表，并按 [editFrom, editTo] 边界钳位。 */
export function buildInlineSourceDecorations(
  source: string,
  editFrom: number,
  editTo: number,
  mode: 'mark' | 'link',
): Decoration[] {
  if (editTo <= editFrom || source.length === 0) return []
  const spans = mode === 'link' ? scanLinkSourceSpans(source) : scanInlineMarkSpans(source)
  const decos: Decoration[] = []
  for (const s of spans) {
    const from = editFrom + s.from
    const to = editFrom + s.to
    if (from >= editFrom && to <= editTo && from < to) {
      decos.push(Decoration.inline(from, to, { class: s.className }))
    }
  }
  return decos
}

// ============================================================
//  递归行内扫描器
// ============================================================

function scanRange(source: string, start: number, end: number, out: InlineDecoSpan[]): void {
  let i = start
  while (i < end) {
    const ch = source[i]

    // 1. 反斜杠转义：跳过 `\<char>`，防止 `\*` / `\~` 等被误当定界符
    if (ch === '\\' && i + 1 < end) {
      i += 2
      continue
    }

    // 2. 行内代码 `` `...` ``（字面量，不递归内部）
    if (ch === '`') {
      const next = tryInlineCode(source, i, end, out)
      if (next > i) {
        i = next
        continue
      }
      // 未闭合的连续 backtick 整段跳过，避免尾部再次切分
      while (i < end && source[i] === '`') i++
      continue
    }

    // 3. 下划线 `<u>...</u>`
    if (ch === '<' && source.slice(i, i + 3).toLowerCase() === '<u>') {
      const next = tryUnderline(source, i, end, out)
      if (next > i) {
        i = next
        continue
      }
    }

    // 4. 粗体 / 斜体 / 粗斜体（`*` 与 `_`）
    if (ch === '*' || ch === '_') {
      let run = 0
      while (i + run < end && source[i + run] === ch) run++
      if (run > 3) {
        i += run
        continue
      }
      const next = tryEmphasisOrStrong(source, i, end, ch, out)
      if (next > i) {
        i = next
        continue
      }
      // 未闭合时仅步进 1 字符：让 `**bold*` 降级匹配 `*` + `*bold*`、`***bold**` 降级匹配 `*` + `**bold**`
      i++
      continue
    }

    // 5. 删除线 `~~...~~` 与下标 `~...~`
    if (ch === '~') {
      const next = tryTilde(source, i, end, out)
      if (next > i) {
        i = next
        continue
      }
      while (i < end && source[i] === '~') i++
      continue
    }

    // 6. 高亮 `==...==`
    if (ch === '=' && i + 1 < end && source[i + 1] === '=') {
      const next = trySymmetricPair(source, i, end, '==', 'velo-md-highlight', out)
      if (next > i) {
        i = next
        continue
      }
      i += 2
      continue
    }

    // 7. 上标 `^...^`
    if (ch === '^') {
      const next = trySingleDelim(source, i, end, '^', 'velo-md-sup', out)
      if (next > i) {
        i = next
        continue
      }
    }

    i++
  }
}

/** 匹配 `` (`+)...(\1) ``；反引号挂 `.velo-md-syntax`，内容区挂 `.velo-md-code`（避免 PM 拍平重叠装饰导致三段分裂胶囊）。 */
function tryInlineCode(source: string, pos: number, end: number, out: InlineDecoSpan[]): number {
  let delimLen = 0
  while (pos + delimLen < end && source[pos + delimLen] === '`') delimLen++
  const contentStart = pos + delimLen

  let j = contentStart
  while (j < end) {
    if (source[j] === '`') {
      let runLen = 0
      while (j + runLen < end && source[j + runLen] === '`') runLen++
      if (runLen === delimLen) {
        if (j > contentStart) {
          const closeEnd = j + delimLen
          out.push({ from: pos, to: contentStart, className: 'velo-md-syntax' })
          out.push({ from: contentStart, to: j, className: 'velo-md-code' })
          out.push({ from: j, to: closeEnd, className: 'velo-md-syntax' })
          return closeEnd
        }
        return pos
      }
      j += runLen
      continue
    }
    j++
  }
  return pos
}

/** 匹配 `<u>...</u>`（大小写不敏感）。 */
function tryUnderline(source: string, pos: number, end: number, out: InlineDecoSpan[]): number {
  const openEnd = pos + 3
  const lower = source.slice(openEnd, end).toLowerCase()
  const relClose = lower.indexOf('</u>')
  if (relClose <= 0) return pos

  const closeStart = openEnd + relClose
  const closeEnd = closeStart + 4
  out.push({ from: pos, to: openEnd, className: 'velo-md-syntax' })
  out.push({ from: openEnd, to: closeStart, className: 'velo-md-underline' })
  scanRange(source, openEnd, closeStart, out)
  out.push({ from: closeStart, to: closeEnd, className: 'velo-md-syntax' })
  return closeEnd
}

/** 匹配 `***...***` / `**...**` / `*...*`（及 `_` 同构形式），支持嵌套如 `**bold *italic***`。 */
function tryEmphasisOrStrong(
  source: string,
  pos: number,
  end: number,
  marker: '*' | '_',
  out: InlineDecoSpan[],
): number {
  let runLen = 0
  while (pos + runLen < end && source[pos + runLen] === marker) runLen++
  if (runLen > 3) return pos

  // `_` 遵循 CommonMark 词内规则：不把 `RELEASE_NOTES_v2` 误标成斜体
  if (marker === '_' && pos > 0 && ASCII_WORD_RE.test(source[pos - 1])) {
    return pos
  }
  // 开定界符后不能紧跟空白
  const contentStart = pos + runLen
  if (contentStart >= end || WHITESPACE_RE.test(source[contentStart])) {
    return pos
  }

  const closePos = findClosingStarOrUnderscore(source, contentStart, end, marker, runLen)
  if (closePos < 0) return pos

  const closeEnd = closePos + runLen
  out.push({ from: pos, to: contentStart, className: 'velo-md-syntax' })
  if (runLen === 3) {
    out.push({ from: contentStart, to: closePos, className: 'velo-md-strong' })
    out.push({ from: contentStart, to: closePos, className: 'velo-md-em' })
  }
  else if (runLen === 2) {
    out.push({ from: contentStart, to: closePos, className: 'velo-md-strong' })
  }
  else {
    out.push({ from: contentStart, to: closePos, className: 'velo-md-em' })
  }
  scanRange(source, contentStart, closePos, out)
  out.push({ from: closePos, to: closeEnd, className: 'velo-md-syntax' })
  return closeEnd
}

/** 查找与开定界符（长度 1/2/3）匹配的闭定界符起点；跳过转义与行内代码。 */
function findClosingStarOrUnderscore(
  source: string,
  contentStart: number,
  end: number,
  marker: '*' | '_',
  openLen: number,
): number {
  let innerOtherOpen = false
  let j = contentStart

  while (j < end) {
    const ch = source[j]
    if (ch === '\\' && j + 1 < end) {
      j += 2
      continue
    }
    if (ch === '`') {
      const codeEnd = skipInlineCode(source, j, end)
      j = codeEnd > j ? codeEnd : j + 1
      continue
    }
    if (ch === marker) {
      let run = 0
      while (j + run < end && source[j + run] === marker) run++
      const runEnd = j + run

      // 合法闭定界符条件：前非空白，且 `_` 后不紧跟 ASCII 词字符
      const prevNonSpace = j > contentStart && !WHITESPACE_RE.test(source[j - 1])
      const nextOk = marker !== '_' || runEnd >= end || !ASCII_WORD_RE.test(source[runEnd])

      if (prevNonSpace && nextOk) {
        if (run === openLen) {
          return j
        }
        if (run === 2 && openLen === 1 && !innerOtherOpen) {
          // `*bold**`：前 1 个 `*` 闭斜体，剩余 1 个 `*` 留为纯文本
          return j
        }
        if (run === 3 && openLen < 3) {
          // `**bold *italic***`：前 1 个 `*` 闭内层斜体，后 2 个 `**` 闭外层粗体
          // `*italic **bold***`：前 2 个 `**` 闭内层粗体，后 1 个 `*` 闭外层斜体
          if (innerOtherOpen) {
            return runEnd - openLen
          }
          return j
        }
      }

      // 跟踪内部是否有未闭的互补层级（长度 1 与 2 互为互补）
      if ((openLen === 2 && run === 1) || (openLen === 1 && run === 2)) {
        innerOtherOpen = !innerOtherOpen
      }
      j = runEnd
      continue
    }
    j++
  }
  return -1
}

/** 匹配 `~~strike~~`（双波浪）或 `~sub~`（单波浪）。 */
function tryTilde(source: string, pos: number, end: number, out: InlineDecoSpan[]): number {
  let runLen = 0
  while (pos + runLen < end && source[pos + runLen] === '~') runLen++
  if (runLen === 2) {
    return trySymmetricPair(source, pos, end, '~~', 'velo-md-strike', out)
  }
  if (runLen === 1) {
    return trySingleDelim(source, pos, end, '~', 'velo-md-sub', out)
  }
  return pos
}

/** 匹配对称双字符定界符（`~~` / `==`）。 */
function trySymmetricPair(
  source: string,
  pos: number,
  end: number,
  delim: string,
  className: string,
  out: InlineDecoSpan[],
): number {
  const dLen = delim.length
  const dChar = delim[0]
  const contentStart = pos + dLen
  if (contentStart >= end) return pos

  let j = contentStart
  while (j < end) {
    const ch = source[j]
    if (ch === '\\' && j + 1 < end) {
      j += 2
      continue
    }
    if (ch === '`') {
      const codeEnd = skipInlineCode(source, j, end)
      j = codeEnd > j ? codeEnd : j + 1
      continue
    }
    if (ch === dChar && source.slice(j, j + dLen) === delim) {
      if (j > contentStart) {
        const closeEnd = j + dLen
        out.push({ from: pos, to: contentStart, className: 'velo-md-syntax' })
        out.push({ from: contentStart, to: j, className })
        scanRange(source, contentStart, j, out)
        out.push({ from: j, to: closeEnd, className: 'velo-md-syntax' })
        return closeEnd
      }
      return pos
    }
    j++
  }
  return pos
}

/** 匹配对称单字符定界符（`^` 上标 / `~` 下标），不吞连续双字符（如 `~~`）。 */
function trySingleDelim(
  source: string,
  pos: number,
  end: number,
  delimChar: '^' | '~',
  className: string,
  out: InlineDecoSpan[],
): number {
  const contentStart = pos + 1
  if (contentStart >= end || WHITESPACE_RE.test(source[contentStart])) return pos

  let j = contentStart
  while (j < end) {
    const ch = source[j]
    if (ch === '\\' && j + 1 < end) {
      j += 2
      continue
    }
    if (ch === '`') {
      const codeEnd = skipInlineCode(source, j, end)
      j = codeEnd > j ? codeEnd : j + 1
      continue
    }
    if (ch === delimChar) {
      let run = 0
      while (j + run < end && source[j + run] === delimChar) run++
      if (run === 1 && j > contentStart && !WHITESPACE_RE.test(source[j - 1])) {
        const closeEnd = j + 1
        out.push({ from: pos, to: contentStart, className: 'velo-md-syntax' })
        out.push({ from: contentStart, to: j, className })
        scanRange(source, contentStart, j, out)
        out.push({ from: j, to: closeEnd, className: 'velo-md-syntax' })
        return closeEnd
      }
      j += run
      continue
    }
    j++
  }
  return pos
}

/** 跳过一段闭合的行内代码（含多反引号），未闭合返回 pos。 */
function skipInlineCode(source: string, pos: number, end: number): number {
  let delimLen = 0
  while (pos + delimLen < end && source[pos + delimLen] === '`') delimLen++
  let j = pos + delimLen
  while (j < end) {
    if (source[j] === '`') {
      let run = 0
      while (j + run < end && source[j + run] === '`') run++
      if (run === delimLen) return j + delimLen
      j += run
      continue
    }
    j++
  }
  return pos
}
