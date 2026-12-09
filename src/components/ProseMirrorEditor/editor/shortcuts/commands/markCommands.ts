// 文本 mark 切换命令 —— 加粗 / 斜体 / 删除线 / 高亮 / 下划线 / 上标通用的 toggleMark 扩展。
//
// toggleMarkWithWrap(markType, openMarker, closingMarker?) 的分支:
//   markSourceEdit session 内 → 解析源码在 PM mark 层切换(空选区剥除/叠加当前 span,
//     非空选区 toggleMark),有残留 mark 则保持 session 并映射光标,无残留则 commit 为普通文本
//   选区非空 → toggleMark 切换(标准 ProseMirror 行为)
//   选区空 + 当前在目标 mark 内 → 剥除连续 mark 范围 + removeStoredMark
//   选区空 + storedMark 激活 → 若光标居中于刚插入的空包裹符内则一并删除 + removeStoredMark
//   选区空 + 当前在其它目标 mark 内(如查找面板抑制 session 时)→ 给所在 mark 范围叠加该 mark
//   选区空 + 未在 mark 内 + 有闭合符 → 插入 `marker+marker`,光标居中,setStoredMark
//   选区空 + 未在 mark 内 + 无闭合符(closingMarker=null,如 link)→ 只 setStoredMark
//
// 黑名单(code mark / code_block / math_block)内不切换 ——
// commonmark 语义:code 是字面量,不应有 mark 嵌套(但允许剥除包裹在 code 外层的 mark)。
//
// linkClick / htmlSourceEdit session 内强制只 setStoredMark(不插包裹符),避免破坏源码。

import { toggleMark } from 'prosemirror-commands'
import { Fragment, type MarkType } from 'prosemirror-model'
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import type { ShortcutCommand } from '../registry'
import { fromMarkdown } from '../../markdownIO'
import { scanInlineMarkSpans } from '../../inlineSourceDecorations'
import { linkClickPluginKey } from '../../../plugins/linkClick'
import {
  markSourceEditKey,
  findMarkRange,
  pickOutermostTargetMark,
  buildMarkSource,
} from '../../../plugins/markSourceEdit'
import { htmlSourceEditKey } from '../../../plugins/htmlSourceEdit'
import { syntaxAutoFormatPlugin } from '../../../plugins/syntaxAutoFormat'
import { isFindReplaceActive } from '../../../findreplace/findHighlight'

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const WORD_CHAR_RE = /[\p{Letter}\p{Number}]/u

type CharCategory = 'cjk' | 'latin' | 'other'

interface BlockUnit {
  cat: CharCategory
  ch: string
  hasMark: boolean
}

function classifyChar(ch: string): CharCategory {
  if (CJK_CHAR_RE.test(ch)) return 'cjk'
  if (WORD_CHAR_RE.test(ch)) return 'latin'
  return 'other'
}

/**
 * Typora 风格的光标附近词/短句查找：
 * 按中英文分界、标点符号、空白以及内联原子节点/code/link/同 mark 边界切分，
 * 在光标触及词/短句时返回其文档区间 [from, to]；若两侧均为空白或标点则返回 null。
 */
function findPhraseRangeAtCursor(
  state: EditorState,
  pos: number,
  markType: MarkType,
): { from: number, to: number, hasMark: boolean } | null {
  const $pos = state.doc.resolve(pos)
  const parent = $pos.parent
  if (!parent.isTextblock || parent.content.size === 0) return null

  const blockStart = $pos.start($pos.depth)
  const relCursor = pos - blockStart
  const units: BlockUnit[] = new Array(parent.content.size)

  parent.forEach((child, offset) => {
    if (child.isText && child.text) {
      const blocked = child.marks.some(m => m.type.name === 'code' || m.type.name === 'link')
      const hasMark = markType.isInSet(child.marks) != null
      const text = child.text
      for (let i = 0; i < text.length;) {
        const cp = text.codePointAt(i)!
        const charLen = cp > 0xFFFF ? 2 : 1
        const ch = text.slice(i, i + charLen)
        const unit: BlockUnit = {
          cat: blocked ? 'other' : classifyChar(ch),
          ch,
          hasMark,
        }
        for (let k = 0; k < charLen; k++) {
          units[offset + i + k] = unit
        }
        i += charLen
      }
    }
    else {
      const atomUnit: BlockUnit = { cat: 'other', ch: '', hasMark: false }
      for (let k = 0; k < child.nodeSize; k++) {
        units[offset + k] = atomUnit
      }
    }
  })

  const left = relCursor > 0 ? units[relCursor - 1] : null
  const right = relCursor < units.length ? units[relCursor] : null
  const leftWord = left != null && left.cat !== 'other'
  const rightWord = right != null && right.cat !== 'other'

  let seedIdx = -1
  if (leftWord) seedIdx = relCursor - 1
  else if (rightWord) seedIdx = relCursor
  else return null

  const targetCat = units[seedIdx].cat
  const targetHasMark = units[seedIdx].hasMark

  const matches = (idx: number): boolean => {
    const u = units[idx]
    if (u.hasMark !== targetHasMark) return false
    if (u.cat === targetCat) return true
    // 英文缩写内的撇号(如 don't / it's)归入同一词
    if (targetCat === 'latin'
      && (u.ch === '\'' || u.ch === '’')
      && idx > 0
      && idx + 1 < units.length
      && units[idx - 1].cat === 'latin'
      && units[idx - 1].hasMark === targetHasMark
      && units[idx + 1].cat === 'latin'
      && units[idx + 1].hasMark === targetHasMark) {
      return true
    }
    return false
  }

  let start = seedIdx
  while (start > 0 && matches(start - 1)) start--
  let end = seedIdx + 1
  while (end < units.length && matches(end)) end++

  return {
    from: blockStart + start,
    to: blockStart + end,
    hasMark: targetHasMark,
  }
}

/** 标记源码中哪些下标属于语法定界符或反斜杠转义前缀(在 PM 渲染态中不占字符)。 */
function buildSyntaxMask(source: string): boolean[] {
  const mask = new Array<boolean>(source.length).fill(false)
  for (const span of scanInlineMarkSpans(source)) {
    if (span.className !== 'velo-md-syntax') continue
    for (let i = Math.max(0, span.from); i < Math.min(source.length, span.to); i++) {
      mask[i] = true
    }
  }
  for (let i = 0; i < source.length - 1; i++) {
    if (!mask[i] && source[i] === '\\') {
      mask[i] = true
      i++ // 跳过被转义字符本身(它在 PM 中占 1 字符)
    }
  }
  return mask
}

function sourceOffsetToContentOffset(mask: boolean[], relOffset: number, contentLen: number): number {
  const clamped = Math.max(0, Math.min(mask.length, relOffset))
  let count = 0
  for (let i = 0; i < clamped; i++) {
    if (!mask[i]) count++
  }
  return Math.min(count, contentLen)
}

function contentOffsetToSourceOffset(source: string, contentOffset: number): number {
  const mask = buildSyntaxMask(source)
  let seen = 0
  let lastContentEnd = 0
  for (let i = 0; i < source.length; i++) {
    if (!mask[i]) {
      if (seen === contentOffset) return i
      seen++
      lastContentEnd = i + 1
    }
  }
  return lastContentEnd
}

function toggleMarkInSourceEditSession(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  markType: MarkType,
  session: { editFrom: number, editTo: number },
): boolean {
  const { editFrom, editTo } = session
  const { from, to, empty } = state.selection
  const sourceText = state.doc.textBetween(editFrom, editTo, '\n', '\n')
  const innerDoc = fromMarkdown(sourceText, state.schema)
  const innerPara = innerDoc.firstChild
  if (!innerPara || innerPara.content.size === 0) return false

  const contentLen = innerPara.content.size
  const mask = buildSyntaxMask(sourceText)
  const relFrom = from - editFrom
  const relTo = to - editFrom
  const contentFrom = sourceOffsetToContentOffset(mask, relFrom, contentLen)
  const contentTo = empty ? contentFrom : sourceOffsetToContentOffset(mask, relTo, contentLen)

  const innerFrom = 1 + contentFrom
  const innerTo = 1 + contentTo
  // 光标紧贴开定界符右侧(如 `**bold *|italic***`)时,resolve(innerFrom).marks() 会取前驱节点,
  // 需要向右探查一格才能命中内层 mark。
  const preferRight = empty
    && (innerFrom === 1 || (relFrom > 0 && mask[relFrom - 1] && relFrom < sourceText.length && !mask[relFrom]))
  const probePos = empty
    ? (preferRight ? Math.min(innerFrom + 1, 1 + contentLen) : innerFrom)
    : Math.min(innerFrom + 1, 1 + contentLen)

  const probeMarks = innerDoc.resolve(probePos).marks()
  const codeMarkType = state.schema.marks.code
  if (empty) {
    if (probeMarks.some(m => m.type.name === 'code')
      && markType.name !== 'code'
      && !markType.isInSet(probeMarks)) {
      return false
    }
  }
  else if (codeMarkType
    && markType.name !== 'code'
    && innerDoc.rangeHasMark(innerFrom, innerTo, codeMarkType)
    && !innerDoc.rangeHasMark(innerFrom, innerTo, markType)) {
    return false
  }

  let innerState = EditorState.create({
    schema: state.schema,
    doc: innerDoc,
    selection: TextSelection.create(innerDoc, innerFrom, innerTo),
  })

  if (empty) {
    const existingMark = markType.isInSet(probeMarks)
    if (existingMark) {
      const [mStart, mEnd] = findMarkRange(innerState, existingMark, probePos)
      innerState = innerState.apply(innerState.tr.removeMark(mStart, mEnd, markType))
    }
    else {
      const outer = pickOutermostTargetMark(innerState, probePos)
      if (!outer) return false
      innerState = innerState.apply(innerState.tr.addMark(outer.start, outer.end, markType.create()))
    }
  }
  else {
    let applied = false
    const ok = toggleMark(markType)(innerState, (innerTr) => {
      innerState = innerState.apply(innerTr)
      applied = true
    })
    if (!ok || !applied) return false
  }

  if (!dispatch) return true

  const newInnerDoc = innerState.doc
  const newInnerPara = newInnerDoc.firstChild!
  const newContentLen = newInnerPara.content.size
  const newProbePos = empty
    ? (preferRight ? Math.min(innerFrom + 1, 1 + newContentLen) : Math.min(innerFrom, 1 + newContentLen))
    : Math.min(innerFrom + 1, 1 + newContentLen)

  const remaining = empty ? pickOutermostTargetMark(innerState, newProbePos) : null
  let tr = state.tr.setMeta(syntaxAutoFormatPlugin, false)

  if (remaining) {
    const beforeFrag = newInnerPara.content.cut(0, remaining.start - 1)
    const afterFrag = newInnerPara.content.cut(remaining.end - 1, newContentLen)
    const newSource = buildMarkSource(newInnerDoc, remaining.start, remaining.end)
    const replacement = beforeFrag
      .append(Fragment.from(state.schema.text(newSource)))
      .append(afterFrag)

    tr = tr.replaceWith(editFrom, editTo, replacement)
    const newEditFrom = editFrom + beforeFrag.size
    const newEditTo = newEditFrom + newSource.length
    const relContentOffset = Math.max(0, Math.min(remaining.end - remaining.start, innerFrom - remaining.start))
    const newCursorPos = newEditFrom + contentOffsetToSourceOffset(newSource, relContentOffset)

    tr = tr.setSelection(TextSelection.create(tr.doc, newCursorPos))
    tr = tr.setMeta(markSourceEditKey, {
      type: 'start' as const,
      session: {
        editFrom: newEditFrom,
        editTo: newEditTo,
        originalSource: newSource,
      },
    })
  }
  else {
    tr = tr.replaceWith(editFrom, editTo, newInnerPara.content)
    tr = tr.setMeta(markSourceEditKey, { type: 'commit' as const })
    const newSelFrom = editFrom + (innerFrom - 1)
    const newSelTo = editFrom + (innerTo - 1)
    tr = tr.setSelection(TextSelection.create(tr.doc, newSelFrom, newSelTo))
    if (empty) {
      tr = tr.removeStoredMark(markType)
    }
  }

  dispatch(tr)
  return true
}

function openMarkSourceSessionOnRange(
  state: EditorState,
  rangeFrom: number,
  rangeTo: number,
  cursorPos: number,
  markType: MarkType,
): Transaction {
  const probePos = cursorPos === rangeFrom ? Math.min(cursorPos + 1, rangeTo) : cursorPos
  const addedState = state.apply(state.tr.addMark(rangeFrom, rangeTo, markType.create()))
  const outer = pickOutermostTargetMark(addedState, probePos)
  if (!outer) {
    return state.tr.addMark(rangeFrom, rangeTo, markType.create())
  }
  const source = buildMarkSource(addedState.doc, outer.start, outer.end)
  const relContentOffset = Math.max(0, Math.min(outer.end - outer.start, cursorPos - outer.start))
  const newCursorPos = outer.start + contentOffsetToSourceOffset(source, relContentOffset)

  let tr = state.tr.setMeta(syntaxAutoFormatPlugin, false)
  tr = tr.replaceWith(outer.start, outer.end, state.schema.text(source))
  tr = tr.setSelection(TextSelection.create(tr.doc, newCursorPos))
  tr = tr.setMeta(markSourceEditKey, {
    type: 'start' as const,
    session: {
      editFrom: outer.start,
      editTo: outer.start + source.length,
      originalSource: source,
    },
  })
  return tr
}

export function toggleMarkWithWrap(
  markType: MarkType,
  openMarker: string,
  closingMarker: string | null = openMarker,
  /**
   * skipSyntaxAutoFormat:空选区插入 marker+closingMarker 后,syntaxAutoFormat
   * 不要抢着转换这批刚插入的文本。underline 的 `<u></u>` 会被 htmlTag 抢转
   * 成 html_inline atom —— 加粗 / 斜体等不需要(markers 是 `*`/`~`/`=`,htmlTag 不匹配)。
   */
  opts?: { skipSyntaxAutoFormat?: boolean },
): ShortcutCommand {
  return (state, dispatch, _view) => {
    const { from, to, empty } = state.selection
    const $from = state.doc.resolve(from)
    const stored = state.storedMarks ?? []

    // 黑名单:code_block / math_block 内不切换
    // (mermaid v0.4.6+ 走 code_block { language: 'mermaid' },自动被 code_block 分支拦截)
    if ($from.parent.type.name === 'code_block') return false
    if ($from.parent.type.name === 'math_block') return false

    const markEditSession = markSourceEditKey.getState(state)?.session
    if (markEditSession && from >= markEditSession.editFrom && to <= markEditSession.editTo) {
      return toggleMarkInSourceEditSession(state, dispatch, markType, markEditSession)
    }

    const fromMarks = $from.marks()
    if (fromMarks.some(m => m.type.name === 'code')
      && markType.name !== 'code'
      && !markType.isInSet(fromMarks)) {
      return false
    }

    // linkClick / htmlSourceEdit 编辑态 session 内:不插包裹符,只 setStoredMark(避免改源码)
    const linkEditSession = linkClickPluginKey.getState(state)?.session
    const htmlEditSession = htmlSourceEditKey.getState(state)?.session
    const forceStoredMarkOnly = linkEditSession != null || htmlEditSession != null

    if (!empty) {
      // 选区非空:原生 toggleMark
      return toggleMark(markType)(state, dispatch)
    }

    if (!dispatch) return true

    const existingMark = markType.isInSet(fromMarks)
    const storedActive = stored.some(m => m.type === markType)

    let tr = state.tr
    if (opts?.skipSyntaxAutoFormat) {
      tr = tr.setMeta(syntaxAutoFormatPlugin, false)
    }
    if (existingMark) {
      // 光标在目标 mark 渲染态内(如查找面板抑制 session 时)→ 剥除整段 mark 回到正常字体
      const [mStart, mEnd] = findMarkRange(state, existingMark, from)
      tr = tr.removeMark(mStart, mEnd, markType)
      tr = tr.removeStoredMark(markType)
    }
    else if (storedActive) {
      // storedMark 激活 → 取消;若光标正好在刚插入的空包裹符中间(如 `**|**`),一并删掉
      if (!forceStoredMarkOnly && closingMarker != null) {
        const blockStart = $from.start($from.depth)
        const blockEnd = $from.end($from.depth)
        const beforeFrom = from - openMarker.length
        const afterTo = from + closingMarker.length
        if (beforeFrom >= blockStart
          && afterTo <= blockEnd
          && state.doc.textBetween(beforeFrom, from, '', '') === openMarker
          && state.doc.textBetween(from, afterTo, '', '') === closingMarker) {
          tr = tr.delete(beforeFrom, afterTo)
        }
      }
      tr = tr.removeStoredMark(markType)
    }
    else if (!forceStoredMarkOnly && closingMarker != null) {
      const canOpenSession = markSourceEditKey.getState(state) != null && !isFindReplaceActive(state)
      const outer = pickOutermostTargetMark(state, from)
      if (outer) {
        // 光标在其它目标 mark 渲染态内 → 给该 span 叠加当前 mark(与 session 内行为一致)
        tr = canOpenSession
          ? openMarkSourceSessionOnRange(state, outer.start, outer.end, from, markType)
          : tr.addMark(outer.start, outer.end, markType.create())
      }
      else {
        const phrase = findPhraseRangeAtCursor(state, from, markType)
        if (phrase) {
          // 光标落在词/短句内或紧邻其边界 → 对该词/短句切换 mark(Typora 风格)
          if (phrase.hasMark) {
            tr = tr.removeMark(phrase.from, phrase.to, markType)
            tr = tr.removeStoredMark(markType)
          }
          else if (canOpenSession) {
            // 展开语法壳进入 markSourceEdit(如 `**word**`),光标移开时自动隐藏
            tr = openMarkSourceSessionOnRange(state, phrase.from, phrase.to, from, markType)
          }
          else {
            tr = tr.addMark(phrase.from, phrase.to, markType.create())
          }
        }
        else {
          // 空白处/空行/标点后:插入包裹符 + 光标居中 + setStoredMark
          tr = tr.insertText(openMarker + closingMarker, from)
          tr = tr.setSelection(TextSelection.create(tr.doc, from + openMarker.length))
          tr = tr.addStoredMark(markType.create())
        }
      }
    }
    else {
      // link 这类无闭合符 / linkClick session 内:只 setStoredMark
      tr = tr.addStoredMark(markType.create())
    }
    dispatch(tr)
    return true
  }
}

/** 检测当前 selection 是否在指定 mark 内(空选区看 storedMarks,非空看 rangeHasMark) */
export function isMarkActive(state: EditorState, markType: MarkType): boolean {
  const { from, to, empty } = state.selection
  if (empty) {
    const stored = state.storedMarks ?? []
    if (stored.some(m => m.type === markType)) return true
    // MarkType.isInSet 返回 Mark 或 undefined,不是 boolean
    return markType.isInSet(state.doc.resolve(from).marks()) != null
  }
  return state.doc.rangeHasMark(from, to, markType)
}

/** 可被 `Ctrl+\` 清除的格式类 mark(保留 escape / char_ref 等保真底层 mark)。 */
const CLEARABLE_MARK_NAMES = new Set([
  'strong',
  'emphasis',
  'strike_through',
  'highlight',
  'underline',
  'superscript',
  'subscript',
  'code',
  'link',
])

/**
 * 清除行内格式(Ctrl+\):
 *  - markSourceEdit session 内:解析源码剥除全部格式 mark(空选区清整段,非空清选区),关闭 session
 *  - linkClick session 内:把 `[text](url)` 还原为纯文本 `text`,关闭 session
 *  - 非空选区:移除选区内全部格式 mark + 清空 storedMarks
 *  - 空选区在渲染态格式 mark 内:剥除最外层连续格式范围的全部格式 mark + 清空 storedMarks
 *  - 空选区仅 storedMarks 激活:清空 storedMarks
 */
export const clearInlineFormat: ShortcutCommand = (state, dispatch) => {
  const { from, to, empty } = state.selection
  const $from = state.doc.resolve(from)

  if ($from.parent.type.name === 'code_block') return false
  if ($from.parent.type.name === 'math_block') return false

  const clearableTypes = Object.values(state.schema.marks).filter(m => CLEARABLE_MARK_NAMES.has(m.name))

  const markEditSession = markSourceEditKey.getState(state)?.session
  if (markEditSession && from >= markEditSession.editFrom && to <= markEditSession.editTo) {
    const { editFrom, editTo } = markEditSession
    const sourceText = state.doc.textBetween(editFrom, editTo, '\n', '\n')
    const innerDoc = fromMarkdown(sourceText, state.schema)
    const innerPara = innerDoc.firstChild
    if (!innerPara || innerPara.content.size === 0) return false

    const contentLen = innerPara.content.size
    const mask = buildSyntaxMask(sourceText)
    const contentFrom = sourceOffsetToContentOffset(mask, from - editFrom, contentLen)
    const contentTo = empty ? contentFrom : sourceOffsetToContentOffset(mask, to - editFrom, contentLen)

    const clearFrom = empty ? 1 : 1 + contentFrom
    const clearTo = empty ? 1 + contentLen : 1 + contentTo
    if (!dispatch) return true

    let innerState = EditorState.create({ schema: state.schema, doc: innerDoc })
    let innerTr = innerState.tr
    for (const mt of clearableTypes) {
      innerTr = innerTr.removeMark(clearFrom, clearTo, mt)
    }
    innerState = innerState.apply(innerTr)

    let tr = state.tr
      .setMeta(syntaxAutoFormatPlugin, false)
      .setMeta(markSourceEditKey, { type: 'commit' as const })
      .replaceWith(editFrom, editTo, innerState.doc.firstChild!.content)
    tr = tr.setSelection(TextSelection.create(tr.doc, editFrom + contentFrom, editFrom + contentTo))
    tr = tr.setStoredMarks([])
    dispatch(tr)
    return true
  }

  const linkEditSession = linkClickPluginKey.getState(state)?.session
  if (linkEditSession && from >= linkEditSession.editFrom && to <= linkEditSession.editTo) {
    const { editFrom, editTo } = linkEditSession
    const sourceText = state.doc.textBetween(editFrom, editTo, '\n', '\n')
    const match = sourceText.match(/^\[([\s\S]*?)\]\([\s\S]*\)\s*$/)
    if (!match) return false
    const innerText = match[1]
    if (!dispatch) return true
    const innerDoc = fromMarkdown(innerText, state.schema)
    const innerPara = innerDoc.firstChild
    let plainText = ''
    innerPara?.descendants((n) => {
      if (n.isText) plainText += n.text ?? ''
    })
    let tr = state.tr
      .setMeta(syntaxAutoFormatPlugin, false)
      .setMeta(linkClickPluginKey, { type: 'commit' as const })
      .delete(editFrom, editTo)
    if (plainText) {
      tr = tr.insertText(plainText, editFrom)
    }
    tr = tr.setSelection(TextSelection.create(tr.doc, editFrom + plainText.length))
    tr = tr.setStoredMarks([])
    dispatch(tr)
    return true
  }

  if (!empty) {
    const hasAny = clearableTypes.some(mt => state.doc.rangeHasMark(from, to, mt))
    if (!hasAny) return false
    if (!dispatch) return true
    let tr = state.tr
    for (const mt of clearableTypes) {
      tr = tr.removeMark(from, to, mt)
    }
    tr = tr.setStoredMarks([])
    dispatch(tr)
    return true
  }

  // 空选区:若落在任意可清除格式 mark 上,找到最大跨度并剥除全部格式 mark
  const activeClearable = $from.marks().filter(m => CLEARABLE_MARK_NAMES.has(m.type.name))
  if (activeClearable.length > 0) {
    if (!dispatch) return true
    let minStart = from
    let maxEnd = from
    for (const m of activeClearable) {
      const [s, e] = findMarkRange(state, m, from)
      if (s < minStart) minStart = s
      if (e > maxEnd) maxEnd = e
    }
    let tr = state.tr
    for (const mt of clearableTypes) {
      tr = tr.removeMark(minStart, maxEnd, mt)
    }
    tr = tr.setStoredMarks([])
    dispatch(tr)
    return true
  }

  const stored = state.storedMarks ?? []
  if (stored.some(m => CLEARABLE_MARK_NAMES.has(m.type.name))) {
    if (!dispatch) return true
    dispatch(state.tr.setStoredMarks([]))
    return true
  }

  return false
}