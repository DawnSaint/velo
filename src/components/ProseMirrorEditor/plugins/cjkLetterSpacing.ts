// CJK 字间距装饰插件(Phase 1)
//
// 对文档中的 CJK 字符段(汉字 / 假名 / 谚文 / 注音符号)添加 CSS
// `letter-spacing`,纯视觉层不改文档内容。始终开启,Decoration.inline
// 包裹 `.cjk-spacing` class,样式层接管 `letter-spacing: 0.06em`。
//
// 排除区域(不加 `.cjk-spacing`):
// - `code: true` 节点子树(`code_block` / `frontmatter` / `math_block` / `math_inline`)
// - 带 `code` mark 的文本节点(行内代码)
// - 源码编辑态中的行内代码区(`.velo-md-code`)与原生源码胶囊(`html`/`image`/`emoji`)
//   —— PM 会把重叠的 Decoration.inline 在边界拍平拆分,若在 `.velo-md-code` 内再叠
//   `.cjk-spacing`,会直接把 `` `__粗体__` `` 拆成 `[__][粗体][__]` 三段独立胶囊。
//
// **增量更新**:docChanged 或排除区间变化时 map 旧 DecorationSet,
// 按受影响 textblock 增量重建装饰,selection-only 事务零扫描。

import { Plugin, PluginKey } from 'prosemirror-state'
import type { EditorState } from 'prosemirror-state'
import { AddMarkStep, RemoveMarkStep } from 'prosemirror-transform'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'

import { getInlineCodeSourceRanges } from '../editor/inlineSourceDecorations'
import { markSourceEditKey } from './markSourceEdit'
import { linkClickPluginKey } from './linkClick'
import { htmlSourceEditKey } from './htmlSourceEdit'
import { imageEditKey } from '../image/imageEditPlugin'
import { emojiSourceEditKey } from './emojiSourceEdit'

// ============================================================
//  CJK Unicode 范围
// ============================================================

// 匹配 CJK 统一表意文字、假名、谚文、注音符号等"需要加字间距"的字符段。
// 连续的 CJK 字符合并为一个 run,减少 Decoration 数量。
//
// 范围:
//  \u2E80-\u9FFF   CJK 部首 / 字母 / 统一表意文字(含 Extension A 下半)
//  \uA000-\uA4CF  彝文
//  \uAC00-\uD7AF  谚文音节 / 谚文字母
//  \uF900-\uFAFF  CJK 兼容表意文字
//  \uFE30-\uFE4F  CJK 兼容形式
//  \uFF00-\uFFEF   全角 ASCII / 半角片假名 / 全角标点
//  \u3040-\u30FF  平假名 / 片假名
//  \u31F0-\u31FF  片假名扩展
//  \u3400-\u4DBF  CJK 统一表意文字 Extension A 上半
//  \u20000-\u2A6DF Extension B (surrogate pair, 单独处理)
//
// 简化:不处理 surrogate pair(Extension B+),这些字符极少出现在日常中文
// 写作中,且正则复杂度不值得。覆盖 BMP 内 CJK 已满足 99.9% 场景。
const CJK_REGEX = /[\u2E80-\u9FFF\uA000-\uA4CF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF]+/g

type PosRange = [number, number]

/** 扫描文本节点,返回 CJK 字符段的 [from, to] 范围数组(文档绝对位置)。 */
function findCjkRanges(text: string, basePos: number): PosRange[] {
  const ranges: PosRange[] = []
  CJK_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CJK_REGEX.exec(text)) !== null) {
    const start = basePos + match.index
    const end = start + match[0].length
    ranges.push([start, end])
  }
  return ranges
}

function isCodeMarkedText(node: PMNode): boolean {
  return node.marks.some(m => m.type.spec.code)
}

/** 收集当前活跃源码编辑态中禁止叠加 `.cjk-spacing` 的文档绝对区间。 */
function collectExcludedRanges(state: EditorState): PosRange[] {
  const ranges: PosRange[] = []
  const doc = state.doc

  const markSession = markSourceEditKey.getState(state)?.session
  if (markSession && markSession.editTo > markSession.editFrom) {
    const source = doc.textBetween(markSession.editFrom, markSession.editTo, '\n', '\n')
    for (const [f, t] of getInlineCodeSourceRanges(source, 'mark')) {
      ranges.push([markSession.editFrom + f, markSession.editFrom + t])
    }
  }

  const linkSession = linkClickPluginKey.getState(state)?.session
  if (linkSession && linkSession.editTo > linkSession.editFrom) {
    const source = doc.textBetween(linkSession.editFrom, linkSession.editTo, '\n', '\n')
    for (const [f, t] of getInlineCodeSourceRanges(source, 'link')) {
      ranges.push([linkSession.editFrom + f, linkSession.editFrom + t])
    }
  }

  const htmlSession = htmlSourceEditKey.getState(state)?.session
  if (htmlSession && htmlSession.editTo > htmlSession.editFrom) {
    ranges.push([htmlSession.editFrom, htmlSession.editTo])
  }

  const imageSession = imageEditKey.getState(state)?.session
  if (imageSession && imageSession.editTo > imageSession.editFrom) {
    ranges.push([imageSession.editFrom, imageSession.editTo])
  }

  const emojiSession = emojiSourceEditKey.getState(state)?.session
  if (emojiSession && emojiSession.editTo > emojiSession.editFrom) {
    ranges.push([emojiSession.editFrom, emojiSession.editTo])
  }

  return ranges
}

function rangesEqual(a: PosRange[], b: PosRange[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false
  }
  return true
}

/** 从 CJK 区间中挖掉与排除区间重叠的部分。 */
function subtractExcluded(ranges: PosRange[], excluded: PosRange[]): PosRange[] {
  if (excluded.length === 0 || ranges.length === 0) return ranges
  let cur = ranges
  for (const [ef, et] of excluded) {
    const next: PosRange[] = []
    for (const [from, to] of cur) {
      if (to <= ef || from >= et) {
        next.push([from, to])
      }
      else {
        if (from < ef) next.push([from, ef])
        if (to > et) next.push([et, to])
      }
    }
    cur = next
    if (cur.length === 0) break
  }
  return cur
}

/** 遍历 doc,收集所有有效 text node 中的 CJK 范围,跳过代码节点与行内代码。 */
function scanDocForCjk(doc: PMNode, excluded: PosRange[]): PosRange[] {
  const ranges: PosRange[] = []
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false
    if (!node.isText) return true
    if (isCodeMarkedText(node)) return false
    const localRanges = subtractExcluded(findCjkRanges(node.text!, pos), excluded)
    for (const r of localRanges) ranges.push(r)
    return true
  })
  return ranges
}

// ============================================================
//  Plugin state
// ============================================================

interface CjkSpacingState {
  decoSet: DecorationSet
  excluded: PosRange[]
}

const cjkSpacingKey = new PluginKey<CjkSpacingState>('veloCjkLetterSpacing')

/** 全量重建装饰。 */
function buildDecorations(state: EditorState, excluded: PosRange[]): DecorationSet {
  const ranges = scanDocForCjk(state.doc, excluded)
  if (ranges.length === 0) return DecorationSet.empty
  const decos = ranges.map(([from, to]) =>
    Decoration.inline(from, to, { class: 'cjk-spacing' }),
  )
  return DecorationSet.create(state.doc, decos)
}

export const cjkLetterSpacingPlugin = new Plugin<CjkSpacingState>({
  key: cjkSpacingKey,
  state: {
    init(_config, state) {
      const excluded = collectExcludedRanges(state)
      return { decoSet: buildDecorations(state, excluded), excluded }
    },
    apply(tr, prev, _oldState, newState) {
      const nextExcluded = collectExcludedRanges(newState)
      const excludedChanged = !rangesEqual(prev.excluded, nextExcluded)

      // selection-only 且排除区间未变:返回同一引用,PM 跳过 decoration diff
      if (!tr.docChanged && !excludedChanged) return prev

      const docSize = newState.doc.content.size
      let newSet = tr.docChanged ? prev.decoSet.map(tr.mapping, newState.doc) : prev.decoSet

      const dirtyRanges: PosRange[] = []
      if (tr.docChanged) {
        for (let i = 0; i < tr.steps.length; i++) {
          const step = tr.steps[i]
          const after = tr.mapping.slice(i + 1)
          tr.mapping.maps[i].forEach((_os, _oe, ns, ne) => {
            dirtyRanges.push([after.map(ns, -1), after.map(ne, 1)])
          })
          // AddMarkStep / RemoveMarkStep 的 StepMap 为空(如切换 code mark),需显式纳入脏区间
          if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
            dirtyRanges.push([after.map(step.from, -1), after.map(step.to, 1)])
          }
        }
      }
      if (excludedChanged) {
        for (const [ef, et] of prev.excluded) {
          dirtyRanges.push([tr.mapping.map(ef, -1), tr.mapping.map(et, 1)])
        }
        for (const r of nextExcluded) {
          dirtyRanges.push(r)
        }
      }

      const visitedTextPos = new Set<number>()
      const newDecos: Decoration[] = []

      for (const [rawFrom, rawTo] of dirtyRanges) {
        const clampedFrom = Math.max(0, Math.min(rawFrom, docSize))
        const clampedTo = Math.max(clampedFrom, Math.min(rawTo, docSize))
        const $from = newState.doc.resolve(clampedFrom)
        const $to = newState.doc.resolve(clampedTo)
        // 扩展到所在 textblock 边界,避免段首/段尾删除(ds===de)时 nodesBetween 漏访相邻文本节点
        const scanFrom = $from.parent.isTextblock ? $from.start() : clampedFrom
        const scanTo = $to.parent.isTextblock ? $to.end() : clampedTo

        const found = newSet.find(scanFrom, scanTo)
        if (found.length > 0) newSet = newSet.remove(found)

        newState.doc.nodesBetween(scanFrom, scanTo, (node, pos) => {
          if (node.type.spec.code) return false
          if (!node.isText) return true
          if (visitedTextPos.has(pos)) return false
          visitedTextPos.add(pos)

          const textEnd = pos + node.nodeSize
          const existing = newSet.find(pos, textEnd)
          if (existing.length > 0) newSet = newSet.remove(existing)

          if (isCodeMarkedText(node)) return false

          const localRanges = subtractExcluded(findCjkRanges(node.text!, pos), nextExcluded)
          for (const [from, to] of localRanges) {
            newDecos.push(Decoration.inline(from, to, { class: 'cjk-spacing' }))
          }
          return false
        })
      }

      if (newDecos.length > 0) {
        newSet = newSet.add(newState.doc, newDecos)
      }

      return { decoSet: newSet, excluded: nextExcluded }
    },
  },
  props: {
    decorations(state) {
      return cjkSpacingKey.getState(state)?.decoSet ?? null
    },
  },
})
