// mark 源码编辑 — Obsidian Live Preview 风格的光标驱动 session。
//
// 用户交互流程:
//   1. 光标(方向键 / 点击)进入 strong/emphasis/highlight/strike 范围 → appendTransaction
//      把整个 mark 范围换成 markdown 源码字面字符(`**bold**`),进入编辑 session。
//      Decoration 给源码文本加 [data-mark-source-edit] 标记。trigger 事务挂
//      SKIP_CONTENT_EMIT —— 这是瞬时视图切换不是内容编辑,不触发内容回写。
//   2. 编辑态下:
//      - 用户编辑源码 → 普通 transaction,plugin state 随位置平移
//      - 光标移出源码范围 → apply 检测到,view.update 触发 commit
//      - commit:fromMarkdown 重解析源码 → 还原成含 marks 的 inline nodes。
//        strong/emphasis 的 marker attr 用源码里实际出现的分隔符回写(`*`/`_`)
//      - Escape → keymap 还原成 originalSource 对应的 marks
//
// 设计要点(对照 linkClick.ts / imageEditPlugin.ts):
//  - session 状态机(apply mapping bias +1/-1 + pendingCommit + view.update 触发 commit
//    + Escape 还原)逐字照搬 linkClick 的骨架。
//  - 与 link/image 不同:mark 是 inclusive mark,session 触发改成 appendTransaction
//    (光标进入即触发,非点击);commit 不手动 addMark(fromMarkdown 已还原所有 mark);
//    commit 不调 setSelection —— 靠 tr.mapping 把光标重映射到还原 mark 之外(否则会立即
//    重进 session;见"commit 后不重进"注释)。
//  - buildMarkSource 自己遍历 slice 节点按 markerText(mark) 拼源码,不走 toMarkdown ——
//    toMarkdown 把 emphasis 恒输出 `_`、strong 恒 `**`,丢 attrs.marker;要保 `*`/`_`
//    原始分隔符必须自己拼。
//  - 触发守卫:仅 batch 含 `selectionChanged && !docChanged` 的 tr 才进 ——
//    键入 tr 是 docChanged(即便也移光标),不触发,保住 Ctrl+B 连续输入(inclusive:true
//    必须留,addStoredMark 首字符后靠边界继承)。

import { keymap } from 'prosemirror-keymap'
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import type { EditorState, Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { Mark, Node as PMNode } from 'prosemirror-model'

import { fromMarkdown } from '../editor/markdownIO'
import { getCharRefSegments, expandCharRefText } from '../editor/charRef'
import { expandEscapedText, hasEscapeMark, isEscapableChar } from '../editor/escape'
import { buildInlineSourceDecorations } from '../editor/inlineSourceDecorations'
import { SKIP_CONTENT_EMIT } from '../editor/transactionMeta'
import { linkClickPluginKey } from './linkClick'
import { imageEditKey } from '../image/imageEditPlugin'
import { htmlSourceEditKey } from './htmlSourceEdit'
import { emojiSourceEditKey } from './emojiSourceEdit'
import { isFindReplaceActive } from '../findreplace/findHighlight'

export const markSourceEditKey = new PluginKey<MarkSourceEditState>('markSourceEdit')

// 模块级 view 引用:appendTransaction 没有 view 参数,用它读 view.editable 判断阅读模式。
// 单 EditorView 实例场景安全(view spec 设置,destroy 清 null)。
let editorView: EditorView | null = null

// 目标 mark:strong / emphasis / highlight / underline / superscript(`^`) / subscript(`~`) / strike(`~~`) / code(行内代码;link 自有 session)。
const TARGET_MARKS = new Set(['strong', 'emphasis', 'highlight', 'underline', 'superscript', 'subscript', 'strike_through', 'code'])

// 标记嵌套顺序(开:外→内;闭:内→外)。与 markdownIO 的容器 mark 栈各自独立
// (PM marks 无序,不保证与写盘源码的嵌套同序);闭序为开序的反转。highlight
// 无 marker attr,单独处理。
// code 排最末(最内)—— 对应 CommonMark 中外层容器包裹 inlineCode（如 ``**`code`**``）的嵌套顺序。
const OPEN_ORDER = ['strong', 'emphasis', 'strike_through', 'highlight', 'underline', 'superscript', 'subscript', 'code'] as const
const CLOSE_ORDER = [...OPEN_ORDER].reverse() as readonly string[]

interface MarkSourceEditSession {
  editFrom: number
  editTo: number
  originalSource: string
}

interface MarkSourceEditState {
  session: MarkSourceEditSession | null
  /** apply 检测到光标移出 edit 范围,标记等下一次 view.update 触发 commit。
   *  不能在 apply 里直接 dispatch,会陷入 dispatch → apply → dispatch 循环。 */
  pendingCommit: MarkSourceEditSession | null
  /** 仅当触发离开的事务是纯选区变化（点击 / 方向键）时置 true，
   *  commit 完成后允许 appendTransaction 对新光标处的目标 mark 立即展开。 */
  reenterOnCommit: boolean
}

function emptyState(): MarkSourceEditState {
  return { session: null, pendingCommit: null, reenterOnCommit: false }
}

/** mark → 开/闭分隔符文本。strong/emphasis 的 marker attr 决定 `*` vs `_`。code 用单个 backtick
 *  (多 backtick 代码 `` `` .. `` `` 重建时降级为单 backtick,已知限制;源文件加载不受影响)。
 *  underline 的开/闭分隔符不对称(`<u>` / `</u>`),故返回 { open, close }。 */
function markerText(mark: Mark): { open: string, close: string } | null {
  switch (mark.type.name) {
    case 'strong': return mark.attrs.marker === '_' ? { open: '__', close: '__' } : { open: '**', close: '**' }
    case 'emphasis': return mark.attrs.marker === '_' ? { open: '_', close: '_' } : { open: '*', close: '*' }
    case 'highlight': return { open: '==', close: '==' }
    case 'underline': return { open: '<u>', close: '</u>' }
    case 'superscript': return { open: '^', close: '^' }
    case 'subscript': return { open: '~', close: '~' }
    case 'strike_through': return { open: '~~', close: '~~' }
    case 'code': return { open: '`', close: '`' }
    default: return null
  }
}

/** 黑名单容器(code_block / math_block)—— 这些是字面量区域,光标在内不进 mark session。
 *  注意:行内 code mark **不**在此列 —— code mark 本身是 session 目标,光标进入要换源码。
 *  (markCommands.ts 的 code mark 黑名单是 Ctrl+B 不在 code 内切换,与本处目的不同。) */
function isBlacklisted(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos)
  if ($pos.parent.type.name === 'code_block') return true
  if ($pos.parent.type.name === 'math_block') return true
  return false
}

/** link / image / html / emoji edit session 退避 —— 别的 session 范围内不进 mark session。 */
function inOtherEditSession(state: EditorState, pos: number): boolean {
  const linkSession = linkClickPluginKey.getState(state)?.session
  if (linkSession && pos >= linkSession.editFrom && pos <= linkSession.editTo) return true
  const imageSession = imageEditKey.getState(state)?.session
  if (imageSession && pos >= imageSession.editFrom && pos <= imageSession.editTo) return true
  const htmlSession = htmlSourceEditKey.getState(state)?.session
  if (htmlSession && pos >= htmlSession.editFrom && pos <= htmlSession.editTo) return true
  const emojiSession = emojiSourceEditKey.getState(state)?.session
  if (emojiSession && pos >= emojiSession.editFrom && pos <= emojiSession.editTo) return true
  return false
}

/** 算单个 mark 在 doc 里的连续范围 [start, end](用 Mark.eq 比较,非 ===)。
 *  向前扫第一个"char 不带该 mark"的位置 = start;向后扫第一个"char 不带" = end。
 *  坑(inclusive 左边界):char [p,p+1] 带 mark 当且仅当 resolve(p+1).marks() 含 mark ——
 *  故向前扫判 resolve(start).marks()(char 末位置),不是 resolve(start-1)(char 首
 *  位置,左边界不含 mark 会漏第一字符)。 */
export function findMarkRange(state: EditorState, mark: Mark, pos: number): [number, number] {
  const doc = state.doc
  const $pos = doc.resolve(pos)
  const blockStart = $pos.start($pos.depth)
  const blockEnd = $pos.end($pos.depth)
  let start = pos
  while (start > blockStart) {
    const m = doc.resolve(start).marks()
    if (!m.some(x => x.eq(mark))) break
    start--
  }
  let end = pos
  while (end < blockEnd) {
    const m = doc.resolve(end + 1).marks()
    if (!m.some(x => x.eq(mark))) break
    end++
  }
  return [start, end]
}

/** 在光标处取最外层目标 mark(范围最大的目标 mark)。覆盖整个嵌套跨度,
 *  否则只换内层 mark 会丢外层 mark。仅判 resolve(head).marks()(内部 + inclusive
 *  右边界);左边界(head===markStart,resolve 不含 mark)不进 session ——
 *  typing 在左边界本就不继承(inclusive 左边界),无需 session。 */
export function pickOutermostTargetMark(state: EditorState, pos: number): { mark: Mark, start: number, end: number } | null {
  const $pos = state.doc.resolve(pos)
  const candidates: Mark[] = []
  for (const m of $pos.marks()) {
    if (TARGET_MARKS.has(m.type.name)) candidates.push(m)
  }
  if (candidates.length === 0) return null
  let best: { mark: Mark, start: number, end: number } | null = null
  for (const mark of candidates) {
    const [start, end] = findMarkRange(state, mark, pos)
    // 最外层 = span 最大(end - start 最大)。ties 取第一个。
    if (!best || (end - start) > (best.end - best.start)) {
      best = { mark, start, end }
    }
  }
  return best
}

/** 把 [from, to] 范围的 inline nodes 拼成 markdown 源码,保留每个 mark 的精确分隔符
 *  (读 attrs.marker)。不走 toMarkdown —— 它把 emphasis 恒输出 `_`、strong 恒 `**`。
 *  按 OPEN_ORDER(外→内)在 mark 转换处插开分隔符,CLOSE_ORDER(内→外)插闭分隔符。 */
export function buildMarkSource(doc: PMNode, from: number, to: number): string {
  const nodes: PMNode[] = []
  doc.nodesBetween(from, to, (n) => {
    if (n.isInline) nodes.push(n)
  })
  let out = ''
  let prevMarks: Mark[] = []
  const byName = (name: string) => (m: Mark) => m.type.name === name
  for (const node of nodes) {
    const cur = node.marks.filter(m => TARGET_MARKS.has(m.type.name))
    // 闭:内→外,在 prev 有 cur 没有的 mark 处插闭分隔符
    for (const name of CLOSE_ORDER) {
      if (prevMarks.some(byName(name)) && !cur.some(byName(name))) {
        const m = prevMarks.find(byName(name))
        if (m) out += markerText(m)?.close ?? ''
      }
    }
    // 开:外→内,在 cur 有 prev 没有的 mark 处插开分隔符
    for (const name of OPEN_ORDER) {
      if (cur.some(byName(name)) && !prevMarks.some(byName(name))) {
        const m = cur.find(byName(name))
        if (m) out += markerText(m)?.open ?? ''
      }
    }
    // char_ref / escape text 节点存的是解码字符;源码态要还原成原文(实体字面量 / `\<char>`),
    // 否则 commit 重解析后实体或转义会退化成普通字符。
    const segments = getCharRefSegments(node)
    const escaped = node.isText && hasEscapeMark(node)
    out += node.isText
      ? (segments
          ? expandCharRefText(segments)
          : escaped
            ? expandEscapedText(node.text ?? '')
            : (node.text ?? ''))
      : ''
    prevMarks = cur
  }
  // 闭尾:所有还开着的 mark
  for (const name of CLOSE_ORDER) {
    if (prevMarks.some(byName(name))) {
      const m = prevMarks.find(byName(name))
      if (m) out += markerText(m)?.close ?? ''
    }
  }
  return out
}

/** 把源码解析回 inline nodes 并替换 [editFrom, editTo]。
 *  没有 session 时返回 null(调用方据此跳过 dispatch)。
 *  strong/emphasis 的 marker attr 已由 fromMarkdown(annotateEmphasisMarker)
 *  按节点精准标注,不再用全局正则 detectMarker 覆写(旧正则会误把 `**_xxx_**`
 *  的 `_` 覆盖成 `*`)。 */
function buildCommitTransaction(view: EditorView, reenter = false): Transaction | null {
  const pluginState = markSourceEditKey.getState(view.state)
  if (!pluginState?.session) return null
  const { editFrom, editTo } = pluginState.session
  const sourceText = view.state.doc.textBetween(editFrom, editTo, '\n', '\n')

  const innerDoc = fromMarkdown(sourceText, view.state.schema)
  const paragraph = innerDoc.firstChild
  const inlineNodes: PMNode[] = []
  paragraph?.forEach(child => inlineNodes.push(child))

  let tr = view.state.tr
  let restoredTo = editFrom
  if (inlineNodes.length === 0) {
    // 空源码 → 删空 range(PM 不留空 text node),光标靠 mapping 落 editFrom(范围起点前)
    tr = tr.delete(editFrom, editTo)
  }
  else {
    tr = tr.delete(editFrom, editTo)
    let cursor = editFrom
    for (const node of inlineNodes) {
      tr = tr.insert(cursor, node)
      cursor += node.nodeSize
    }
    restoredTo = cursor
  }
  // 先用 commit meta 把 state 清掉 —— 避免 commit 自己 dispatch 的 tr 又触发 view.update;
  // 同时记录还原后的区间，reenter 接力展开时严禁重进刚刚折叠的同一段 mark。
  tr = tr.setMeta(markSourceEditKey, {
    type: 'commit',
    reenter,
    committedRange: { from: editFrom, to: restoredTo },
  } as const)
  // 关键:不调 setSelection —— 靠 tr.mapping 把用户已移到范围外的光标重映射。
  // 右离开:终点 = P - S + L >= editFrom + L + 1,严格过还原 mark 末尾 → 不重进。
  // 左离开:终点 = P <= editFrom - 1,严格在 mark 起点前(inclusive 左边界不含 mark)→ 不重进。
  return tr
}

function commitMarkEdit(view: EditorView, reenter = false): void {
  const tr = buildCommitTransaction(view, reenter)
  if (tr) view.dispatch(tr)
}

/**
 * 立刻结束当前 mark 源码编辑会话(源码文本 → marks),返回该事务的 mapping。
 *
 * 给"会整体替换一段范围的命令"用(典型:表格整表 `replaceWith`,删/加/移动行列、
 * 设对齐都是这条路)。不先 flush 的话,那张 tr 会把 session 的 [editFrom, editTo]
 * 整体覆盖掉;apply 里两端 bias 相反(+1 / -1)→ 映射后区间翻转(editFrom > editTo)
 * → view.update 触发 commit → `tr.delete(from > to)`。ProseMirror 的
 * `Fragment.replace` 不校验先后(cut(0,from) + content + cut(to)),会把
 * [to, from) 这段内容**复制一遍** —— 表现为"表格下方多出一份同样的表格"。
 *
 * 返回 mapping,让调用方把预先算好的绝对锚点(右键命中的 cell pos 等)映射到新文档。
 */
export function flushMarkSourceEdit(view: EditorView): Transaction['mapping'] | null {
  const tr = buildCommitTransaction(view)
  if (!tr) return null
  view.dispatch(tr)
  return tr.mapping
}

export const markSourceEditPlugin = new Plugin<MarkSourceEditState>({
  key: markSourceEditKey,

  state: {
    init() {
      return emptyState()
    },

    apply(tr, value, _oldState, newState) {
      const meta = tr.getMeta(markSourceEditKey) as
        | { type: 'start', session: MarkSourceEditSession }
        | { type: 'commit', reenter?: boolean }
        | { type: 'cancel' }
        | undefined

      if (meta?.type === 'start') {
        return { session: meta.session, pendingCommit: null, reenterOnCommit: false }
      }
      if (meta?.type === 'commit' || meta?.type === 'cancel') {
        return emptyState()
      }
      if (!value.session) return value

      // 普通事务:editFrom +1 bias / editTo -1 bias 过 mapping(边界键入字符留在范围外)。
      // 例外:在 editFrom(开分隔符前)键入反斜杠 `\`(如 `*128...128*` → `\*128...128*`),
      // 用户意图是转义开分隔符,需把 `\` 纳入 session,否则 commit 仍按 `*...*` 解析为斜体。
      const session = value.session
      const mappedLeft = tr.mapping.map(session.editFrom, -1)
      const mappedRight = tr.mapping.map(session.editFrom, 1)
      let editFrom = mappedRight
      if (mappedRight > mappedLeft) {
        const inserted = newState.doc.textBetween(mappedLeft, mappedRight, '', '')
        const nextChar = mappedRight < newState.doc.content.size
          ? newState.doc.textBetween(mappedRight, mappedRight + 1, '', '')
          : ''
        if (/^\\+$/.test(inserted) && isEscapableChar(nextChar)) {
          editFrom = mappedLeft
        }
      }
      const editTo = tr.mapping.map(session.editTo, -1)
      // 防线:当那次事务把会话范围**整体替换**掉时(整表 replaceWith / 大段粘贴覆盖),
      // 两端落进同一段被删内容,bias 相反会把它们映射到新区间的两端之外 →
      // map(editFrom, +1) 跑到新内容末尾、map(editTo, -1) 停在开头,区间翻转。
      // 这时源码文本已随旧内容一起消失,继续 commit 只会把 from > to 交给 delete(),
      // 而 ProseMirror 的 Fragment.replace 按 cut(0,from)+content+cut(to) 拼接、不校验
      // 先后 → 复制出一段内容(表格下方多一份表格的根因)。直接丢弃会话。
      if (editTo < editFrom) return emptyState()
      const updated: MarkSourceEditSession = { ...session, editFrom, editTo }

      const sel = newState.selection
      const inside = sel.from >= editFrom && sel.to <= editTo
      return {
        session: updated,
        pendingCommit: inside ? null : updated,
        reenterOnCommit: inside
          ? false
          : (value.pendingCommit ? value.reenterOnCommit : (tr.selectionSet && !tr.docChanged)),
      }
    },
  },

  props: {
    decorations(state) {
      const pluginState = markSourceEditKey.getState(state)
      if (!pluginState?.session) return DecorationSet.empty
      const { editFrom, editTo } = pluginState.session
      const source = state.doc.textBetween(editFrom, editTo, '\n', '\n')
      const decos: Decoration[] = [
        Decoration.inline(editFrom, editTo, { 'data-mark-source-edit': '' }),
        ...buildInlineSourceDecorations(source, editFrom, editTo, 'mark'),
      ]
      return DecorationSet.create(state.doc, decos)
    },
  },

  // 光标进入 mark → 换源码进 session。走 appendTransaction(同步、PM 惯用通道),
  // 且让 syntaxAutoFormat 退避自动生效(getActiveEditRange 读 newState,pass 2 已有 session)。
  appendTransaction(transactions, _oldState, newState) {
    // 阅读模式下不展开源码:view.editable=false 时光标进入 mark 范围不换源码字符,保持渲染态。
    if (editorView && !editorView.editable) return null
    // 守卫 (0):查找/替换面板打开期间不进 session。enter 会把 mark 换成源码字面量
    // (行内 code → "`code`",净 +2),而 FindReplace 缓存的 matches 是渲染态坐标 ——
    // doc 一变,命中区间就整体错位(高亮从 `itemCount` 漂成 `temCount `,commit
    // 后甚至只剩尾部空格)。面板关闭时 findHighlight 的 active 翻回 false,恢复正常。
    if (isFindReplaceActive(newState)) return null
    // 守卫 (a):已开会话不重复进
    if (markSourceEditKey.getState(newState)?.session) return null
    // 守卫 (b):仅纯选区变化(方向键 / 点击)或由纯选区离开触发的 commit 接力展开;
    // 键入 / IME / 粘贴 / flushMarkSourceEdit 是 docChanged 不触发 —— 保住 Ctrl+B 连续输入。
    let moved = false
    let committedRange: { from: number, to: number } | null = null
    for (const t of transactions) {
      if (t.selectionSet && !t.docChanged) {
        moved = true
        break
      }
      const meta = t.getMeta(markSourceEditKey) as {
        type?: string
        reenter?: boolean
        committedRange?: { from: number, to: number }
      } | undefined
      if (meta?.type === 'commit' && meta.reenter === true) {
        moved = true
        committedRange = meta.committedRange ?? null
        break
      }
    }
    if (!moved) return null
    const sel = newState.selection
    if (!sel.empty) return null
    const head = sel.head
    if (isBlacklisted(newState, head)) return null
    if (inOtherEditSession(newState, head)) return null
    // link 自有 session,buildMarkSource 不处理 link 语法 —— 光标在 link 内不进
    if (newState.doc.resolve(head).marks().some(m => m.type.name === 'link')) return null

    const target = pickOutermostTargetMark(newState, head)
    if (!target) return null
    const { mark, start: markStart, end: markEnd } = target
    // 接力展开不得重进刚刚 commit 还原的同一区间(例如段末 mark 移出时 Selection.map 回落到 markEnd)。
    if (committedRange && markStart < committedRange.to && markEnd > committedRange.from) {
      return null
    }

    const source = buildMarkSource(newState.doc, markStart, markEnd)
    if (!source) return null
    const openDelim = markerText(mark)?.open ?? ''
    const delimLen = openDelim.length

    // 光标在源码内的落点:右边界(markEnd)→ 源码末尾过闭分隔符(typing 落 mark 外不继承);
    // 内部 → 过开分隔符的映射位(typing 落 mark 内保留 mark)。左边界(markStart)不触发 enter。
    const cursorPos = Math.min(
      head === markEnd
        ? markStart + source.length
        : markStart + (head - markStart) + delimLen,
      markStart + source.length,
    )

    // 用 replaceWith + 无 mark 文本节点而非 insertText，避免紧邻前驱 inclusive mark（如 `**bold**` 后紧接 `` `code` ``）把前驱 mark 继承到源码纯文本上。
    let tr = newState.tr.replaceWith(markStart, markEnd, newState.schema.text(source))
    tr = tr.setSelection(TextSelection.create(tr.doc, cursorPos))
    // 瞬时视图切换(mark→源码文本)不触发内容回写,否则纯文本 `**` 被转义误判 dirty
    tr = tr.setMeta(SKIP_CONTENT_EMIT, true)
    tr = tr.setMeta(markSourceEditKey, {
      type: 'start' as const,
      session: {
        editFrom: markStart,
        editTo: markStart + source.length,
        originalSource: source,
      },
    })
    return tr
  },

  view(initialView) {
    editorView = initialView
    return {
      update(view) {
        const pluginState = markSourceEditKey.getState(view.state)
        if (pluginState?.pendingCommit) {
          commitMarkEdit(view, pluginState.reenterOnCommit)
        }
      },
      destroy() {
        editorView = null
      },
    }
  },
})

/** Escape → 还原成 originalSource 对应的 marks(放弃编辑)。
 *  复用 commit-restore 路径作用在 originalSource 上(带 marker 回写),
 *  然后 setSelection(editFrom) —— mapping 不安全(光标在源码内,会落回还原 mark 内 → 重进),
 *  editFrom 是 inclusive 左边界,resolve(editFrom) 不含目标 mark → 不重进。 */
export const markSourceEditEscapeKeymap = keymap({
  Escape: (state, dispatch) => {
    const pluginState = markSourceEditKey.getState(state)
    if (!pluginState?.session) return false
    const { editFrom, editTo, originalSource } = pluginState.session
    if (!dispatch) return true

    const innerDoc = fromMarkdown(originalSource, state.schema)
    const paragraph = innerDoc.firstChild
    const inlineNodes: PMNode[] = []
    paragraph?.forEach(child => inlineNodes.push(child))

    let tr = state.tr.setMeta(markSourceEditKey, { type: 'cancel' } as const)
    tr = tr.delete(editFrom, editTo)
    if (inlineNodes.length > 0) {
      let cursor = editFrom
      for (const node of inlineNodes) {
        tr = tr.insert(cursor, node)
        cursor += node.nodeSize
      }
    }
    // mapping 不安全:光标原本在源码内,会落回还原 mark 内 → 立即重进。
    // 显式落 editFrom(inclusive 左边界,不含目标 mark)。
    tr = tr.setSelection(TextSelection.create(tr.doc, editFrom))
    dispatch(tr)
    return true
  },
})
