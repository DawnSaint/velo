// 块级折叠(heading / list_item / code_block)—— v0.5.12。
//
// code_block 折叠:header 标题栏内置 chevron,click → dispatch
// setMeta(foldKey, { toggle: contentStart })。折叠态 pre 挂 velo-folded
// class → display:none,header 保留显示(含行数摘要)。toggle 由
// CodeHighlightWidget 的 header widget 提供(不需要 FoldDecoration 再挂
// toggle widget),本 plugin 只负责 Decoration.node 隐藏 pre + stable key
// 持久化 + cross-plugin set 同步(lineNumber / mermaid 跳过)。
//
// 范式:对齐 mermaid / toc / codeLineNumber 走 ProseMirror 标准
// `Decoration.widget` + `Decoration.node`,不走 NodeView(同 mermaid 教训:
// NodeView outer dom 改 innerHTML 会被 PM DOMObserver 当外部突变)。
//
// 关键设计取舍:
//  1. **视觉折叠、不改 doc**。folded 区段挂 `class: 'velo-folded'` → SCSS
//     `display:none`。markdown round-trip 完全不受影响,折叠态不污染
//     `toMarkdown()` 输出。
//  2. **plugin state 跟踪 `Set<number>`**(折叠点绝对 pos,即 heading /
//     list_item / code_block 的 contentStart)。`tr.mapping.map(pos, -1)` 跟住
//     doc 变化(mermaid 同坑,见 MermaidDecoration.ts apply 注释)。
//  3. **稳定 key 持久化**。doc pos 关闭文件后失效,store 存的是由 block
//     类型 + 内容指纹派生的字符串(见 makeStableKey)。换文件 / 重开 →
//     EditorInner 把 store keys → 当前位置,walk doc 翻译回 Set<number>。
//  4. **toggle 按钮仅在"有可折叠内容"时渲染**(heading / list_item)。
//     collapsed / expanded 共用同一个 widget,切到 expanded 时变 chevron-down,
//     collapsed 时变 chevron-right。heading 的可见性由 computeFoldRange
//     是否返回非空区间决定:标题下方无内容 / 直接紧跟同级或更高级标题 →
//     不显示按钮(没有内容可折,显示是误导)。list_item 由 `childCount > 1`
//     守卫(无 block 子项不挂)。code_block 的 toggle 在 CodeHighlightWidget
//     的 header 内。
//  5. **placeholder 是真实 inline atom 节点**(fold_placeholder),不是
//     Decoration.widget。v0.7.2 改为真实节点:光标可自然停在 `...` 两侧、
//     可被 TextSelection 覆盖划选。折叠/展开时由 appendTransaction 插入/
//     删除节点(addToHistory:false,不进 undo)。toMarkdown 跳过(不污染
//     markdown round-trip)。点击 `...` → handleClickOn 展开(与 chevron 等效)。
//     划选覆盖 `...` → Decoration.node 挂 is-selected 高亮;foldDeleteCommand
//     (排在 keymap 链首)按选区意图扩展删除:仅覆盖 `...` 时只删占位符 +
//     折叠内容(保留 header),覆盖 header + `...` 时整块(含 header)删除+
//     从 collapsedSet 移除该折叠点。
//  6. **list_item 仅在含 block 子项时折叠**(`content: 'paragraph block*'`,
//     折叠 = 首段之后的 block 子项)。无子项 → 不挂 toggle,避免对纯叶子
//     列表项加冗余按钮。
//  7. **selectable: false**。folded 区段不可被节点选中 / 鼠标拖蓝选中,
//     防止从 folded 块外选进 hidden 文本;键盘箭头仍可越过 hidden 文本
//     (PM 不知 CSS display,见下面"维护者注意点"一节;v1 接受)。
//     注意:`selectable: false` 只挡 NodeSelection / 鼠标 drag,不挡
//     `tr.delete(from, to)` 区间删除 —— foldDeleteCommand
//     直接 `tr.delete(nodeStart, range[1])` 仍能删掉区间内的隐藏 block。
//  8. **auto-expand on search hit**:`ensureFoldExpandedAt(view, pos)` 与
//     mermaid 的 `ensureMermaidSourceVisibleAt` 同形态,findreplace 命中
//     隐藏区段时幂等展开。
//  9. **auto-expand on type-after-placeholder**(v0.7.3):光标正紧贴折叠态
//     `...` 时输入字符 / Enter → 先展开折叠,再把光标 / 新内容重定向到折叠
//     区段**末尾**最后一个 textblock 的末尾(语义:在 `...` 后输入 = 在折叠
//     内容末尾追加;若想插到折叠内容开头,应把光标放到 标题和 `...` 之间)。
//     由 plugin props 的 `handleTextInput` / `handleKeyDown` 拦截:仅当选区
//     为空 + 前一节点是折叠态 fold_placeholder + 其祖先处于 collapsedSet 时
//     触发;展开后 placeholder 被 appendTransaction 删除,普通输入路径不再命中。
//
// 维护者注意点:
//  - `selectable: false` 不阻挡 PM 键盘 navigation。ArrowRight / End 等
//    仍可把光标送进 display:none 区段。这是有意接受:1) 视觉不可见,
//    用户极少主动进 hidden 文本;2) 修起来要把 fold 区段包成 NodeView
//    自管 keydown,范围大,v1 不做。
//  - `tr.mapping.map(pos, -1)` 用 `-1` association:insertText 折叠点
//    之前时,pos 不会跑到新文本末尾(mermaid 同坑,见 MermaidDecoration
//    .ts apply 内注释)。
//  - 折叠区段 `selectable: false` 仅阻止 node 选中 + 鼠标拖蓝;PM 的
//    `node-resize` / `gapCursor` 仍可落在区段边界,这是合规的(用户
//    在折叠区段前/后正常操作)。不影响 gapCursor 进出(已实测)。
//  - 折叠 widget **不** dispatch setMeta 触发自身 rebuild:widget destroy
//    → create 是 PM 在每次 docChanged / 自身 apply 后自动 rebuild,
//    不需要 plugin 主动推;mermaid 同范式。
//  - `state.init` 不读 foldStore。EditorInner.vue 挂载完(以及 file 切换)
//    主动 dispatch `setMeta(foldKey, { initCollapsed: number[] })` 灌入
//    当前文件的折叠 pos(由 store 里的 stable key 经 doc walk 翻译得)。

import { Plugin, PluginKey } from 'prosemirror-state'
import { TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { Fragment, Slice } from 'prosemirror-model'
import type { EditorState, Transaction } from 'prosemirror-state'
import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { schema } from '../editor/schema'
import { resetCustomCaret } from '../plugins/customCaret'
import { chevronDownSvg } from '@/components/icons/widgetIcons'
import { useFoldStore } from '@/stores/folding'
import { useDocumentStore } from '@/stores/document'
import { scanDoc } from './docScanCache'
import { viewportKey } from './viewportPlugin'
import { t } from '@/i18n'
import { LOCALE_CHANGED_META } from '../editor/transactionMeta'
import { cancelFoldAnimations, runSectionFoldAnimation } from './foldAnimation'
// useFoldStore / useDocumentStore 在 view factory 内 lazy 调用 —— 模块顶层
// 调 pinia 还没就绪,view factory 跑时已经在 component context 内。

// ============================================================
//  Plugin state
// ============================================================

export interface FoldState {
/** 折叠点绝对 pos(contentStart)集合 —— heading / list_item / code_block /
*  frontmatter 折叠时,各自的 contentStart 落进 set。见 FOLDABLE_TYPES。 */
collapsedSet: Set<number>
/** 缓存的 DecorationSet;null 表示需要全量重建。 */
decoSet: DecorationSet | null
}

function initialState(): FoldState {
return { collapsedSet: new Set(), decoSet: null }
}

export const foldKey = new PluginKey<FoldState>('foldDecoration')

// 折叠白名单 —— makeStableKey / apply / collectFoldableKeys / buildDecorations
// 四处检查节点类型的位置统一从这里过。新增类型只加这里,不动四个方面任何一处。
const FOLDABLE_TYPES = new Set(['heading', 'list_item', 'code_block', 'frontmatter'])
const isFoldable = (n: PMNode) => FOLDABLE_TYPES.has(n.type.name)

// ============================================================
//  Cross-plugin 通信:当前处于 fold 范围内的 code_block 节点 pos 集合
// ============================================================
//
// codeLineNumberPlugin 的行号 widget 是 position: absolute 浮在
// code_block 外部,无法靠 ancestor `display: none` 跟着 hide —— 即使
// pre 被挂 `velo-folded`,行号 widget 仍会按 pre 的 0,0 rect 算 transform,
// 飞到界面左上角;且展开后的下一帧 lineNumberPlugin.decorations(state)
// 看到的是 stale set(仍带本折叠的 code_block pos),再次跳过 gutter
// widget,表现为"展开后行号消失"。
//
// 修法:这里维护一个 module-level Set,装当前折叠范围内所有 code_block
// 节点的绝对 pos(descendants 给的 code_block 节点 pos,即 open token
// 之前的位置)。**apply 阶段同步**(而非 view hook):
// PM 渲染顺序是 reducer chain → plugin.decorations(state) → DOM 渲染
// → view.update(view)。lineNumberPlugin.decorations 必须看到最新
// 集合,fold 区段的 code_block 同步不挂 gutter widget(避免飞到 (0,0));
// 展开帧 set 已被 apply 清空 → gutter 重挂回 → 行号回来。
//
// 为什么不走 plugin state 通信:行号 widget 不需要持久化、不需要 sync 到
// 协作 / undo,纯运行时缓存,module-level Set 足够。
let foldedCodeBlockPosSet: Set<number> = new Set()
let foldedMermaidPosSet: Set<number> = new Set()
let foldedTocPosSet: Set<number> = new Set()

/** 祖先(heading / list_item)折叠范围内的 code_block 节点 pos 集合。
 *  与 foldedCodeBlockPosSet 的区别:不含 code_block 自身折叠的 pos。
 *  CodeHighlightWidget 据此跳过 header widget —— 自身折叠时 header 是摘要
 *  (行数 + 语言 + 复制)必须保留,但祖先折叠时整个区段都该隐,header
 *  不能孤悬在外。 */
let ancestorFoldedCodeBlockPosSet: Set<number> = new Set()

/** 公开:codeLineNumberPlugin 调,判断本 code_block 是否处于 fold 范围内
 *  (含自身折叠 + 祖先折叠)。行号 gutter 在两种情况下都应跳过(pre 均被
 *  velo-folded 隐)。 */
export function isCodeBlockFolded(codeBlockPos: number): boolean {
  return foldedCodeBlockPosSet.has(codeBlockPos)
}

/** 公开:CodeHighlightWidget 调,判断本 code_block 是否被祖先(heading /
 *  list_item)折叠隐。与 isCodeBlockFolded 的区别:不含 code_block 自身折叠。
 *  自身折叠时 header 是摘要必须保留;祖先折叠时整个区段都该隐,header
 *  不能孤悬在外。 */
export function isCodeBlockAncestorFolded(codeBlockPos: number): boolean {
  return ancestorFoldedCodeBlockPosSet.has(codeBlockPos)
}

/** 公开:MermaidDecoration 调,判断本 mermaid code_block 是否处于 fold 范围
 *  内。fold 范围内的 mermaid:pre 已被 velo-folded display:none 隐藏,但
 *  SVG widget 是 pre 的 sibling(不受 velo-folded 影响),不跳过的会浮在
 *  fold 区间之外 → 整段不是"折叠"视觉。这里跳过整个 widget 创建,
 *  → mermaid 整块(pre + SVG + toolbar)跟 fold 区段一起隐。
 *
 *  与 isCodeBlockFolded 同源(recomputeFoldedCodeBlockPos 一并维护),
 *  都是 descendants-style pos(node open token 之前的位置)。 */
export function isMermaidFolded(codeBlockPos: number): boolean {
  return foldedMermaidPosSet.has(codeBlockPos)
}

/** 公开:TocDecoration 调,判断本 toc 节点是否处于 fold 范围内。
 *  fold 范围内的 toc:节点自身 DOM(<div data-type="toc">)已被
 *  velo-folded display:none 隐藏,但 TOC widget 是 block-level sibling
 *  (不受 velo-folded 影响),不跳过的会浮在 fold 区间之外 → 整段
 *  不是"折叠"视觉。跳过整个 widget 创建,展开帧 isTocFolded 翻 false
 *  → widget 重建 → TOC 完整回归(同 isMermaidFolded 范式)。 */
export function isTocFolded(tocPos: number): boolean {
  return foldedTocPosSet.has(tocPos)
}

/** 从 state 算当前所有 fold 范围内 code_block / mermaid 节点 pos,更新
 *  module-level sets。 */
function recomputeFoldedCodeBlockPos(doc: PMNode, collapsedSet: Set<number>) {
  const nextCode = new Set<number>()
  const nextMermaid = new Set<number>()
  const nextToc = new Set<number>()
  const nextAncestorFolded = new Set<number>()
  for (const triggerContentStart of collapsedSet) {
    // 越界守卫:切标签时 apply 可能收到上一个标签的 stale pos(与 doc 不匹配),
    // doc.resolve 会抛 "Position X outside of fragment"。越界直接跳过。
    if (triggerContentStart < 0 || triggerContentStart > doc.content.size) continue
    const triggerNode = doc.resolve(triggerContentStart).parent
    // code_block 折叠自身:直接加入 foldedCodeBlockPosSet
    // (不加入 ancestorFoldedCodeBlockPosSet —— 自身折叠时 header 是摘要)
    if (triggerNode.type.name === 'code_block') {
      const blockPos = triggerContentStart - 1
      if (blockPos < 0 || blockPos >= doc.content.size) continue
      nextCode.add(blockPos)
      const lang = (triggerNode.attrs.language as string) || ''
      if (lang === 'mermaid') nextMermaid.add(blockPos)
      continue
    }
    // heading / list_item:查找 fold 范围内的 code_block / toc
    if (
      triggerNode.type.name !== 'heading'
      && triggerNode.type.name !== 'list_item'
    ) continue
    // trigger 节点的 pos:用 contentStart 之前的兄弟 pos 推算
    // 直接走 doc.nodeAt(triggerContentStart - 1) 拿该 block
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

// ============================================================
//  稳定 key(持久化用)
// ============================================================

const KEY_PREFIX_HEADING = 'h'
const KEY_PREFIX_LI = 'li'
const KEY_PREFIX_CB = 'cb'
const KEY_PREFIX_FM = 'fm'
const KEY_TEXT_LIMIT = 80

/**
 * 派生 block 的稳定 key(供折叠状态持久化使用)。
 * 设计取舍:用"block 类型 + 前 80 字内容"作指纹。
 *  - 优点:跨文件关闭 / 重开能保持折叠
 *  - 缺点:用户改了 heading 文本,key 变了,折叠态不会跟随
 *  - 这是合理的:折叠是"大块内容视图",用户编辑块内容本就该 unfold 重看
 *
 * 文本截断 + 简单 normalize:trim + 折叠多空格 → 减少意外抖动。
 */
export function makeStableKey(node: PMNode): string {
  // IIFE 抽取节点指纹文本:String(heading / list_item 首段 / code_block /
  // frontmatter 全部内容)。返回值 trim + 多空格折叠 + 80 字符截断,供下方
  // 各类型前缀复用。
  const text = (() => {
    if (node.type.name === 'heading') return node.textContent || ''
    if (node.type.name === 'list_item') {
      // list_item 首子是 paragraph(必填,见 schema),折叠 key 跟首段挂钩
      return node.firstChild?.textContent || ''
    }
    if (node.type.name === 'code_block') {
      return node.textContent || ''
    }
    if (node.type.name === 'frontmatter') {
      return node.textContent || ''
    }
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

/**
 * 给定 doc + contentStart,返回该位置对应 block 的稳定 key。
 * 用于 plugin view hook 把折叠 pos → stable key 写回 store。
 * pos 无效或对应节点不是 foldable → 返回 ''(caller 跳过)。
 *
 * **位置越界守卫**:切标签时 view.updateState(cachedState) 整体替换 state,
 * foldDecoPlugin.view.update 的 prevCollapsed 闭包仍持有上一个标签的折叠 pos。
 * diff 同步逻辑会拿旧标签的 pos 在新标签的 doc 上调 makeStableKeyForPos →
 * doc.nodeAt(pos) 抛 "Position X outside of fragment"。这里在 nodeAt 之前
 * 做 bounds check,越界直接返回 ''(跳过 store 同步,不 crash)。
 */
function makeStableKeyForPos(doc: PMNode, pos: number): string {
  if (pos < 0 || pos > doc.content.size) return ''
  const node = doc.nodeAt(pos)
  if (!node) return ''
  if (isFoldable(node)) {
    return makeStableKey(node)
  }
  return ''
}

// ============================================================
//  Fold range 计算
// ============================================================

/**
 * 给一个折叠点 node 算折叠区段 [from, to)。
 * - heading:折叠到下一个 level <= 当前 level 的 heading 之前;若直到 doc
 *   末尾都找不到 → 折到 doc.content.size
 * - list_item:首段之后的所有 block 子项(`content: 'paragraph block*'`,
 *   首段必填,折叠 = 从 firstChildEnd 到 listItemEnd);无 block 子项时
 *   返回 null(不应折叠)
 *
 * 失败 → null(调用方跳过该折叠点)。
 */
function computeFoldRange(
  node: PMNode,
  contentStart: number,
  doc: PMNode,
): [number, number] | null {
  if (node.type.name === 'heading') {
    const thisLevel = node.attrs.level as number
    const headingType = node.type
    // 找到当前 heading 在 doc 顶层 children 里的 index。
    // **关键修复**:之前用 `doc.resolve(cursor).parent` walk forward,
    // 在某些 doc 结构下 $pos.parent 不是预期的直接 sibling(比如 cursor
    // 落在嵌套容器边界,parent 跳到外层容器),导致 cursor 步长错乱,fold
    // range 一路滚到 doc 末尾 —— 用户报"折叠后面所有内容"。
    // 改为严格走 doc 顶层 children 序列,杜绝 parent 跳变。
    const myIndex = findDocChildIndex(doc, contentStart - 1)
    if (myIndex < 0) return null
    // fold range 起点 = 当前 heading 之后 = (myIndex + 1) 之后的第一个
    // child 的起始 pos。
    const after = myIndex + 1
    if (after >= doc.childCount) return null
    const headingEnd = childStartPos(doc, after)
    // walk forward 在 doc 顶层 children 上找下一个同/高 level heading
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

/** 找 doc.children 里 pos 落在哪个 child 上。pos = child 起始 pos(open token 处)。
 *  -1 表示没找到(pos 在嵌套容器里 / 非法)。 */
function findDocChildIndex(doc: PMNode, pos: number): number {
  let p = 0
  for (let i = 0; i < doc.childCount; i++) {
    if (p === pos) return i
    p += doc.child(i).nodeSize
  }
  return -1
}

/** 算 doc 第 i 个 child 的起始 pos。 */
function childStartPos(doc: PMNode, i: number): number {
  let p = 0
  for (let k = 0; k < i; k++) p += doc.child(k).nodeSize
  return p
}

/** 深度遍历 [from, to) 区间内的 block 节点,**只**对完全在区间内的节点
 *  调 callback(节点 pos ≥ from 且 pos + nodeSize ≤ to)。
 *
 *  与 PM `nodesBetween` 的区别:nodesBetween 会访问跨越 from-to 的
 *  ancestor(例:list_item 内部 fold,nodesBetween 会把外层 bullet_list
 *  / list_item 也算进回调),我们这里要的是"完全在 fold range 内的
 *  block"——外层容器不能挂 velo-folded,否则整段都 display:none。
 */
function visitBlocksInRange(
  doc: PMNode,
  from: number,
  to: number,
  cb: (n: PMNode, pos: number) => void,
) {
  let cursor = from
  while (cursor < to) {
    const $pos = doc.resolve(cursor)
    const parent = $pos.parent
    // 找 parent 的直接子节点中从 cursor 开始的那个
    const index = $pos.index($pos.depth)
    if (index >= parent.childCount) break
    const child = parent.child(index)
    const childStart = cursor
    const childEnd = cursor + child.nodeSize
    if (child.isBlock && childStart >= from && childEnd <= to) {
      cb(child, childStart)
    }
    // 跳到 child 末尾之后(无论 child 是否被 cb 处理)
    cursor = childEnd
  }
}

// ============================================================
//  Widget 工厂
// ============================================================

let currentView: EditorView | null = null

/** 交互式切换 heading / list_item 折叠状态，同步 dispatch 并播放 WAAPI 过渡动效。 */
function toggleFoldWithAnimation(view: EditorView, contentStart: number, btn?: HTMLElement): void {
  if (view.isDestroyed) return
  const s = foldKey.getState(view.state)
  const currentlyCollapsed = s ? s.collapsedSet.has(contentStart) : false
  const nextCollapsed = !currentlyCollapsed

  if (btn) {
    btn.setAttribute('data-fold-state', nextCollapsed ? 'collapsed' : 'expanded')
    btn.title = nextCollapsed ? t('editor.fold.expand') : t('editor.fold.collapse')
    btn.setAttribute('aria-label', btn.title)
  }

  const triggerPos = contentStart - 1
  const triggerNode = triggerPos >= 0 && triggerPos < view.state.doc.content.size
    ? view.state.doc.nodeAt(triggerPos)
    : null
  const dispatchToggle = () => {
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: contentStart }))
  }

  if (
    triggerNode
    && (triggerNode.type.name === 'heading' || triggerNode.type.name === 'list_item')
  ) {
    const range = computeFoldRange(triggerNode, contentStart, view.state.doc)
    if (range && range[1] > range[0]) {
      runSectionFoldAnimation(
        view,
        triggerNode.type.name as 'heading' | 'list_item',
        triggerPos,
        range,
        nextCollapsed,
        dispatchToggle,
      )
      return
    }
  }

  dispatchToggle()
}

function makeToggleWidget(
  isCollapsed: boolean,
  stableKey: string,
  contentStart: number,
): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-fold-toggle'
  // contentEditable=false:PM 不接管按钮,keydown 不会从按钮发到 PM
  btn.contentEditable = 'false'
  btn.setAttribute('data-fold-key', stableKey)
  // data-fold-cs:contentStart,syncToggleState 据此查 collapsedSet 同步属性
  btn.dataset.foldCs = String(contentStart)
  btn.setAttribute('data-fold-state', isCollapsed ? 'collapsed' : 'expanded')
  const title = isCollapsed ? t('editor.fold.expand') : t('editor.fold.collapse')
  btn.title = title
  btn.setAttribute('aria-label', title)
  // 始终用 chevron-down(▼),旋转靠 CSS `transform: rotate(-90deg)` 实现
  // —— 单一图标 + CSS 旋转 = 平滑动画 + 视觉一致
  btn.innerHTML = chevronDownSvg(16)
  btn.addEventListener('mousedown', (e) => {
    // 抢在 PM 之前吞掉 mousedown —— 防止光标被推到 widget 之后
    e.preventDefault()
    e.stopPropagation()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const view = currentView
    if (!view || view.isDestroyed) return
    toggleFoldWithAnimation(view, contentStart, btn)
  })
  return btn
}

/** 同步所有 toggle 按钮的 data-fold-state 属性。toggle widget key 不含折叠状态,
 *  PM 复用旧 DOM → factory 不重跑 → handleClickOn(点 `...` 展开)路径下属性不更新。
 *  每帧 view.update 跑一次,按 collapsedSet 统一同步。 */
function syncToggleState(view: EditorView, s: FoldState) {
  const toggles = view.dom.querySelectorAll<HTMLElement>('.velo-fold-toggle')
  toggles.forEach((el) => {
    const cs = Number(el.dataset.foldCs)
    if (!cs) return
    const isCollapsed = s.collapsedSet.has(cs)
    el.setAttribute('data-fold-state', isCollapsed ? 'collapsed' : 'expanded')
    el.title = isCollapsed ? t('editor.fold.expand') : t('editor.fold.collapse')
    el.setAttribute('aria-label', el.title)
  })
}

// ============================================================
//  Build decorations
// ============================================================

function buildDecorations(state: EditorState, deco: FoldState): DecorationSet {
  const decos: Decoration[] = []
  const scan = scanDoc(state.doc)

  for (const { node, pos } of scan.frontmatters) {
    addFrontmatterDecos(node, pos, deco, decos)
  }
  for (const { node, pos } of scan.headings) {
    addHeadingDecos(state.doc, node, pos, deco, decos)
  }
  for (const { node, pos } of scan.listItems) {
    addListItemDecos(state.doc, node, pos, deco, decos)
  }
  for (const { node, pos } of scan.codeBlocks) {
    addCodeBlockDecos(node, pos, deco, decos)
  }

  // v0.7.2:fold_placeholder 节点在非空选区内时挂 is-selected 高亮
  // (真实节点 contentEditable=false,浏览器原生选区蓝底不覆盖它,
  // 用 Decoration.node 自绘蓝底对齐 ::selection)
  const sel = state.selection
  if (!sel.empty) {
    for (const { node, pos } of scan.foldPlaceholders) {
      if (pos >= sel.from && pos + node.nodeSize <= sel.to) {
        decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'is-selected' }))
      }
    }
  }

  return DecorationSet.create(state.doc, decos)
}

function addHeadingDecos(
  doc: PMNode,
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
) {
  // heading 折叠要求"有可折叠的后续内容" —— 不空 + 有 siblings
  if (node.content.size === 0) return
  const contentStart = pos + 1
  const stableKey = makeStableKey(node)
  if (!stableKey) return

  // **关键**:只有在 heading 确实有可折叠内容(折叠区段非空)时才挂 fold
  // toggle。以下情形不显示按钮,避免误导用户点击一个没有内容可折的标题:
  //  - 标题下方没有其他内容(末尾标题 / 折叠区段为空)
  //  - 直接紧跟同级或更高级标题(computeFoldRange 返回空区间)
  const range = computeFoldRange(node, contentStart, doc)
  if (!range || range[1] <= range[0]) return

  const isCollapsed = deco.collapsedSet.has(contentStart)

  // toggle 按钮:必须用 inline 位置(pos+1) + side:-1 才能成为 heading 的
  // inline child(side:1 / 0 在 block 边界会被 PM 渲染为 block 级兄弟元素,
  // 视觉上"另起一行"在 heading 之前 —— 用户已反馈)。side:-1 在第一个 inline
  // 位置 = 紧贴 open token 之后,是真正的"块内首字符位置"。
  decos.push(
    Decoration.widget(pos + 1, () => {
      return makeToggleWidget(isCollapsed, stableKey, contentStart)
    }, {
      key: `fold-toggle:${contentStart}:${stableKey}`,
      ignoreSelection: true,
      side: -1,
    }),
  )

  if (!isCollapsed) return

  // 折叠区段首部 placeholder + 区段内每个 block 挂 hidden class
  applyFoldRange(doc, range, contentStart, decos)
}

function addListItemDecos(
  doc: PMNode,
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
) {
  // list_item 折叠要求"首段之后有 block 子项",否则没东西可折
  if (!node.firstChild) return
  if (node.childCount <= 1) return
  const contentStart = pos + 1
  const isCollapsed = deco.collapsedSet.has(contentStart)
  const stableKey = makeStableKey(node)
  if (!stableKey) return

  // toggle:list_item 内首段首个 inline 位置 = 与首段文本同行的最左侧
  // (list_item 必填首子是 paragraph;pos+1 是 paragraph 的 open token,
  //  pos+2 才是 paragraph 内首个 inline 位置。side:-1 让 widget 紧贴
  //  paragraph open token 之后,成为 paragraph 内的 inline child,视觉上
  //  与首段文本同在一行 —— 用绝对定位推到 bullet 左侧 gutter)
  decos.push(
    Decoration.widget(pos + 2, () => makeToggleWidget(isCollapsed, stableKey, contentStart), {
      key: `fold-toggle:${contentStart}:${stableKey}`,
      ignoreSelection: true,
      side: -1,
    }),
  )

  if (!isCollapsed) return
  const range = computeFoldRange(node, contentStart, doc)
  if (!range) return
  applyFoldRange(doc, range, contentStart, decos)
}

function addCodeBlockDecos(
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
) {
  // code_block 折叠:折叠自身(pre 整块 display:none)。
  // toggle 由 CodeHighlightWidget 的 header 提供(chevron),不需要本 plugin 挂。
  // 不需要 placeholder(header 即摘要)。
  const contentStart = pos + 1
  const isCollapsed = deco.collapsedSet.has(contentStart)
  if (!isCollapsed) return
  // 折叠态:pre 整块挂 velo-folded → display:none
  decos.push(
    Decoration.node(pos, pos + node.nodeSize, { class: 'velo-folded' }, {
      selectable: false,
    }),
  )
}

/**
 * frontmatter 折叠装饰：给 NodeView 外层挂 `is-collapsed` class（不挂 `velo-folded`，
 * 否则整个 header+pre 会一起被隐藏），同时驱动 PM 在非点击路径（initCollapsed /
 * ensureFoldExpandedAt）回调 `FrontmatterNodeView.update()` 同步按钮与摘要预览。
 */
function addFrontmatterDecos(
  node: PMNode,
  pos: number,
  deco: FoldState,
  decos: Decoration[],
) {
  if (!deco.collapsedSet.has(pos + 1)) return
  decos.push(
    Decoration.node(pos, pos + node.nodeSize, { class: 'is-collapsed' }),
  )
}

function applyFoldRange(
  doc: PMNode,
  range: [number, number],
  _triggerPos: number,
  decos: Decoration[],
) {
  // 把 fold 区段内的每个 block 整块 `display: none`。
  // **关键**:`doc.nodesBetween(from, to)` 会访问**跨越 from-to 的
  // ancestor 节点**(PM 默认行为:遍历所有与范围相交的节点,包括外层
  // 容器)。如果 list_item 折叠,fold range 在 list_item 内部,nodesBetween
  // 会同时给外层 bullet_list / list_item 也挂 velo-folded → display:none,
  // 整个外层 list 消失 —— 用户报"折叠把整个 list 都弄消失"。
  //
  // 修法:手动深度遍历,只对**完全在 fold range 内**的 block 挂
  // velo-folded:`p >= range[0] && p + n.nodeSize <= range[1]`。
  // 这样外层 bullet_list / list_item(跨越 fold range)不会被挂,只挂
  // fold range 内的 block(nested bullet_list / nested list_item / paragraph
  // 等)。
  visitBlocksInRange(doc, range[0], range[1], (n, p) => {
    decos.push(Decoration.node(p, p + n.nodeSize, { class: 'velo-folded' }, {
      // selectable: false 阻止 fold 区段被 NodeSelection / 鼠标 drag 选中
      // PM 内部仍按 doc 位置走,键盘 navigation 仍可越过(v1 接受)
      selectable: false,
    }))
  })
  // v0.7.2:placeholder 不再是 Decoration.widget,而是真实 fold_placeholder
  // 节点,由 appendTransaction 在折叠时插入到 range[0]-1 位置。
  // 真实节点光标可停两侧、可被 TextSelection 划选,彻底解决 widget 的
  // side 限制(光标只能停一侧)和选区覆盖问题。
}

// ============================================================
//  Auto-expand on type-after-placeholder (v0.7.3)
// ============================================================
//
// 设计:光标紧贴在折叠态 `...` 之后时,用户"在 `...` 后面输入"语义上 =
// 在折叠内容的**末尾**追加。旧实现把字符直接打进 display:none 的隐藏块
// (PM 不知道 CSS,光标数学上能落在 hidden 文本后),表现为"输入看不见 /
// 折叠内容乱跳"。这里在 plugin props 拦截 handleTextInput / handleKeyDown
// (Enter),展开折叠并把光标 / 新内容重定向到折叠区段最后一个 textblock 的
// 末尾,再交给 PM 默认行为。
//
// 该拦截只在"选区为空 + 光标正紧贴折叠态 placeholder + 其祖先 heading /
// list_item 处于 collapsedSet"时触发;展开后 placeholder 被 appendTransaction
// 删除,普通输入路径不再命中(不会干扰正常编辑)。

/** 折叠区段最后一个 textblock 的末尾 inline 位置。光标落此处 = 输入即
 * "追加"到折叠部分最后(而非顶到 header 之后)。position 取区间内所有
 * textblock 中最大的 end(= 文档序最后的 textblock),保证嵌套结构也能落到
 * 最深的叶子段落末尾;极端无 textblock 的情形回退到 range[1]-1。 */
function endOfRangeInsertPos(doc: PMNode, range: [number, number]): number {
  let best = -1
  doc.nodesBetween(range[0], range[1], (node, p) => {
    if (node.isTextblock) {
      const end = p + node.nodeSize - 1
      if (end > best) best = end
    }
  })
  return best > range[0] ? best : range[1] - 1
}

/**
 * 检测"光标紧贴折叠态 `...` 之后"场景。命中返回折叠点 contentStart 与
 * 折叠区段 range,否则 null。仅当:选区为空 + 光标前一节点是 fold_placeholder
 * + 该 placeholder 的 foldable 祖先处于 collapsedSet。
 */
function placeholderAfterCursor(
  state: EditorState,
): { contentStart: number, range: [number, number] } | null {
  const sel = state.selection
  if (!sel.empty) return null
  const $from = state.doc.resolve(sel.from)
  const before = $from.nodeBefore
  if (!before || before.type.name !== 'fold_placeholder') return null
  const $ph = state.doc.resolve(sel.from - 1)
  for (let depth = $ph.depth; depth > 0; depth--) {
    const ancestor = $ph.node(depth)
    if (isFoldable(ancestor)) {
      const contentStart = $ph.start(depth)
      const s = foldKey.getState(state)
      if (!s || !s.collapsedSet.has(contentStart)) return null
      const range = computeFoldRange(ancestor, contentStart, state.doc)
      if (!range || range[1] <= range[0]) return null
      return { contentStart, range }
    }
  }
  return null
}

// ============================================================
//  Plugin
// ============================================================

/**
 * Plugin state apply。
 *  - setMeta `initCollapsed: number[]` → 覆盖整个 set(file 切换 / 启动时灌入)
 *  - setMeta `initCollapsedKeys: string[]`(C2)→ 传入稳定 key 集合,apply 内部
 *    经 collectFoldableKeys 翻译为当前 doc 的 contentStart(复用 scanDoc 缓存,
 *    确保 key→pos 翻译用的是正确的 doc)
 *  - setMeta `toggle: number` → 单点 toggle
 *  - setMeta `remove: number[]`(v0.7.2)→ 从 set 批量移除(选区删除折叠内容时
 *    清理折叠点,避免部分选中 heading 后留下指向已删内容的 stale 折叠)
 *  - docChanged → tr.mapping.map(pos, -1) 跟住,失效 pos 丢
 */
const foldDecoPlugin = new Plugin<FoldState>({
  key: foldKey,
  state: {
    init: () => initialState(),
    apply(tr, prev, _oldState, newState) {
      const meta = tr.getMeta(foldKey) as
        | { initCollapsed?: number[], initCollapsedKeys?: string[], toggle?: number, remove?: number[] }
        | undefined
      // selection-only:如果文档中有 fold_placeholder,is-selected 高亮依赖选区,需重建;
      // 没有 fold_placeholder 时可以安全跳过(返回同一引用)。
      if (!meta && !tr.docChanged) {
        if (tr.getMeta(LOCALE_CHANGED_META)) return { ...prev, decoSet: null }
        // viewport 变化:fold 始终全量(velo-folded 不能因滚出视口而丢失),跳过重建
        if (tr.getMeta(viewportKey)) return prev
        if (scanDoc(tr.doc).foldPlaceholders.length === 0) return prev
        // 有 fold_placeholder:需要重建(选区变化影响 is-selected)
        return { ...prev, decoSet: null }
      }
      let collapsedSet = prev.collapsedSet
      let setMutated = false
      if (meta?.initCollapsed) {
        collapsedSet = new Set(meta.initCollapsed)
        setMutated = true
      }
      // C2: initCollapsedKeys — 传入稳定 key 集合,在 apply 内部翻译为 pos。
      // 这比 EditorInner 预先翻译更高效:1) 复用 scanDoc 缓存(scanDoc 在
      // decoration 插件首次 buildDecorations 时已预热);2) 确保翻译用的是
      // 正确的 newState.doc(而非 watch 时序下可能 stale 的 view.state.doc)。
      else if (meta?.initCollapsedKeys && meta.initCollapsedKeys.length > 0) {
        collapsedSet = keysToContentStarts(newState.doc, meta.initCollapsedKeys)
        setMutated = true
      }
      else if (typeof meta?.toggle === 'number') {
        const next = new Set(prev.collapsedSet)
        if (next.has(meta.toggle)) next.delete(meta.toggle)
        else next.add(meta.toggle)
        collapsedSet = next
        setMutated = true
      }
      // v0.7.2:批量移除折叠点(选区删除折叠内容时清理 stale 折叠)
      else if (meta?.remove && meta.remove.length > 0) {
        const next = new Set(prev.collapsedSet)
        for (const r of meta.remove) next.delete(r)
        if (next.size !== prev.collapsedSet.size) {
          collapsedSet = next
          setMutated = true
        }
      }
      // doc 变化跟住折叠点(用 assoc=-1 防止 contentStart 在 insertText
      // 之后跑到文本末尾 —— mermaid 同坑)
      if (tr.docChanged && collapsedSet.size > 0) {
        const mapped = new Set<number>()
        for (const pos of collapsedSet) {
          const m = tr.mapping.map(pos, -1)
          if (m == null) continue
          // **深度处理**:折叠点落到 doc 起点(deleted block 后剩 0,或 fold
          // trigger 被删除),`$pos.before($pos.depth)` 会抛
          // "no position before top-level node"。直接丢(折叠点失效)。
          if (m <= 0) continue
          const $pos = newState.doc.resolve(m)
          if ($pos.depth === 0) continue
          // 折叠点失效(node 已被删 / node 类型变了)→ 丢
          const node = newState.doc.nodeAt($pos.before($pos.depth))
          if (!node) continue
          if (isFoldable(node)) {
            mapped.add(m)
          }
        }
        collapsedSet = mapped
        setMutated = true
      }
      // **同步模块级折叠 → code_block 集合**(给 codeLineNumberPlugin
      // 读用)。必须在 apply 阶段跑 —— PM 渲染顺序是 reducer chain →
      // plugin.decorations(state) → DOM 渲染 → view.update(view),
      // lineNumberPlugin.decorations 要看到最新 set 才能在 fold 区段
      // 内的 code_block 上跳过 gutter widget(否则 pre 被 display:none
      // 时 gutter 飞到 (0,0);展开帧 stale set 仍带本折叠的 code_block,
      // gutter 被误跳,行号消失)。
      if (setMutated || tr.docChanged) {
        recomputeFoldedCodeBlockPos(newState.doc, collapsedSet)
      }

      // meta(initCollapsed / toggle / remove / nodeSync)→ 全量重建
      if (meta) {
        return { collapsedSet, decoSet: null }
      }

      // docChanged only → 增量更新
      if (!prev.decoSet) {
        return { collapsedSet, decoSet: null }
      }

      // 检查 dirty range 是否落在折叠区段内,或折叠触发点是否在 dirty range 内。
      // 这两种情况需要全量重建(fold range 可能已变化,增量无法保证正确性)。
      const dirtyRanges: Array<{ from: number; to: number }> = []
      for (const step of tr.steps) {
        step.getMap().forEach((_os, _oe, ns, ne) => {
          dirtyRanges.push({ from: ns, to: ne })
        })
      }

      let needsFullRebuild = false
      for (const triggerContentStart of collapsedSet) {
        const triggerPos = triggerContentStart - 1
        if (triggerPos < 0 || triggerPos >= newState.doc.content.size) continue

        // 折叠触发点在 dirty range 内 → 全量重建
        for (const dr of dirtyRanges) {
          if (triggerPos >= dr.from && triggerPos < dr.to) {
            needsFullRebuild = true
            break
          }
        }
        if (needsFullRebuild) break

        // dirty range 落在折叠区段内 → 全量重建
        const triggerNode = newState.doc.resolve(triggerContentStart).parent
        if (triggerNode.type.name === 'heading' || triggerNode.type.name === 'list_item') {
          const blockNode = newState.doc.nodeAt(triggerPos)
          if (!blockNode) continue
          const range = computeFoldRange(blockNode, triggerContentStart, newState.doc)
          if (!range) continue
          for (const dr of dirtyRanges) {
            if (dr.from >= range[0] && dr.to <= range[1]) {
              needsFullRebuild = true
              break
            }
          }
          if (needsFullRebuild) break
        }
      }

      if (needsFullRebuild) {
        return { collapsedSet, decoSet: null }
      }

      // 增量:map 旧 set → 只重建 dirty range 内 heading / list_item 的 toggle widget。
      // 折叠触发点不在 dirty range 内(上面已检查),所以 addHeadingDecos /
      // addListItemDecos 对这些节点只加 toggle widget(isCollapsed=false 时不
      // 调 applyFoldRange),不会产生重复 velo-folded。
      let newSet = prev.decoSet.map(tr.mapping, tr.doc)
      const scan = scanDoc(tr.doc)

      const affectedHeadings: Array<{ pos: number; node: PMNode }> = []
      const affectedListItems: Array<{ pos: number; node: PMNode }> = []
      for (const dr of dirtyRanges) {
        for (const { node, pos } of scan.headings) {
          if (pos + node.nodeSize >= dr.from && pos <= dr.to) {
            if (!affectedHeadings.some(a => a.pos === pos)) affectedHeadings.push({ pos, node })
          }
        }
        for (const { node, pos } of scan.listItems) {
          if (pos + node.nodeSize >= dr.from && pos <= dr.to) {
            if (!affectedListItems.some(a => a.pos === pos)) affectedListItems.push({ pos, node })
          }
        }
      }

      if (affectedHeadings.length === 0 && affectedListItems.length === 0) {
        return { collapsedSet, decoSet: newSet }
      }

      // 移除受影响节点的旧 decoration,重建
      for (const { pos, node } of [...affectedHeadings, ...affectedListItems]) {
        const found = newSet.find(pos, pos + node.nodeSize)
        newSet = newSet.remove(found)
      }
      const newDecos: Decoration[] = []
      const foldState: FoldState = { collapsedSet, decoSet: null }
      for (const { node, pos } of affectedHeadings) {
        addHeadingDecos(newState.doc, node, pos, foldState, newDecos)
      }
      for (const { node, pos } of affectedListItems) {
        addListItemDecos(newState.doc, node, pos, foldState, newDecos)
      }
      if (newDecos.length > 0) {
        newSet = newSet.add(tr.doc, newDecos)
      }

      return { collapsedSet, decoSet: newSet }
    },
  },
  props: {
    decorations(state) {
      const s = foldKey.getState(state)
      if (!s) return null
      if (!s.decoSet) {
        return buildDecorations(state, s)
      }
      return s.decoSet
    },
    // 复制 / 剪切 / 拖拽经过 serializeForClipboard 时统一剥除 fold_placeholder
    // 视觉节点,防止粘贴回编辑器或外部应用时残留 `...` 占位符。
    transformCopied(slice) {
      return stripFoldPlaceholders(slice)
    },
    handleDOMEvents: {
      copy(view, event) {
        return handleFoldClipboard(view, event as ClipboardEvent, false)
      },
      cut(view, event) {
        return handleFoldClipboard(view, event as ClipboardEvent, true)
      },
    },
    // v0.7.2:点击 fold_placeholder 节点 → 展开(与 chevron toggle 等效)
    // 注意:不要在 handleDOMEvents.mousedown 里对 fold_placeholder 后方位置
    // 调用 event.preventDefault() —— PM 的 runCustomHandler 把 defaultPrevented
    // 视为已消费并跳过 handlers.mousedown,导致点击 `...` 右半侧(posAtCoords
    // 吸附到 phPos+1)时 MouseDown 未创建、mouseup 不触发 handleClickOn。
    // prosemirror-view >= 1.43 自身的 handlers.mousedown 已在 mousedown 同步
    // setSelection + preventDefault,无需插件重复接管。
    handleClickOn(view, _pos, node, nodePos, _event, _direct) {
      if (node.type.name !== 'fold_placeholder') return false
      // 拖选结束后 click 也会触发 —— 只在选区为空(纯点击)时展开
      if (!view.state.selection.empty) return false
      const $pos = view.state.doc.resolve(nodePos)
      for (let depth = $pos.depth; depth > 0; depth--) {
        const ancestor = $pos.node(depth)
        if (isFoldable(ancestor)) {
          const contentStart = $pos.start(depth)
          toggleFoldWithAnimation(view, contentStart)
          return true
        }
      }
      return false
    },
    // v0.7.3:光标正紧贴折叠态 `...` 后输入字符 → 先展开折叠,再把新字符
    // 重定向到折叠区段末尾(语义:在 `...` 后输入 = 在折叠内容末尾追加)。
    // insertText 与 toggle 同 tr 一起 dispatch;appendTransaction 随后删除
    // placeholder 节点,tr.mapping 自动把插入位置同步到正确偏移。
    handleTextInput(view, from, to, text) {
      if (from !== to) return false
      const info = placeholderAfterCursor(view.state)
      if (!info) return false
      const endPos = endOfRangeInsertPos(view.state.doc, info.range)
      const tr = view.state.tr
      tr.setMeta(foldKey, { toggle: info.contentStart })
      tr.insertText(text, endPos, endPos)
      // 关键:insertText 仅当"插入点 == 当前选区"时才会把选区移到插入点之后
      // (见 prosemirror-state insertText:只有 !selection.empty && selection.to ==
      // from+text.length 才 setSelection)。这里当前选区在折叠态 `...`(placeholder),
      // 并非插入点 endPos,所以 insertText 不会移动选区 —— 选区会停在 `...` 原位置
      // (标题之后),表现为"光标卡在标题后"。必须显式把光标重定向到折叠内容末尾
      // (插入点之后);appendTransaction 随后删除 placeholder 会把该位置 map 到
      // 插入文本之内,最终落在折叠内容末尾。
      tr.setSelection(TextSelection.create(tr.doc, endPos + text.length))
      view.dispatch(tr)
      // 程序化重定向光标后立即让自绘 caret 重算/隐藏,避免 overlay 停在旧的 `...`
      // 位置闪一帧(下一帧 rAF 也会重算,这里只是消除首帧残影)。
      resetCustomCaret(view)
      return true
    },
  },
  // v0.7.2:appendTransaction 同步 fold_placeholder 真实节点与 collapsedSet。
  // 折叠(toggle / initCollapsed)→ 插入节点;展开 → 删除节点。
  // 用 nodeSync meta 防无限循环(自己的 transaction 不再触发)。
  appendTransaction(trs, _oldState, newState) {
    const lastTr = trs[trs.length - 1]
    if (lastTr.getMeta(foldKey)?.nodeSync) return null

    const s = foldKey.getState(newState)
    if (!s) return null
    const set = s.collapsedSet
    const doc = newState.doc

    // 扫描 fold_placeholder 节点,找到其父 foldable 的 contentStart
    const placeholders = new Map<number, number>() // contentStart → pos
    const orphaned: number[] = []
    for (const { pos } of scanDoc(doc).foldPlaceholders) {
      const $pos = doc.resolve(pos)
      let found = false
      for (let depth = $pos.depth; depth > 0; depth--) {
        const ancestor = $pos.node(depth)
        if (isFoldable(ancestor)) {
          placeholders.set($pos.start(depth), pos)
          found = true
          break
        }
      }
      if (!found) orphaned.push(pos)
    }

    // 检查是否已同步
    const setArr = [...set].sort((a, b) => a - b)
    const phArr = [...placeholders.keys()].sort((a, b) => a - b)
    const inSync = setArr.length === phArr.length && setArr.every((v, i) => v === phArr[i])
    if (inSync && orphaned.length === 0) return null

    const tr = newState.tr
    let modified = false

    // 删除孤儿节点(foldable 父节点已不存在,如 heading→paragraph)
    for (const pos of orphaned.sort((a, b) => b - a)) {
      tr.delete(pos, pos + 1)
      modified = true
    }
    // 删除不在 set 中的 placeholder(逆序删以保持位置)
    const toRemove = [...placeholders.entries()]
      .filter(([cs]) => !set.has(cs))
      .sort((a, b) => b[1] - a[1])
    for (const [, pos] of toRemove) {
      tr.delete(pos, pos + 1)
      modified = true
    }
    // 插入 set 中没有 placeholder 的折叠点(逆序插以保持位置)
    const toInsert = [...set]
      .filter(cs => !placeholders.has(cs))
      .sort((a, b) => b - a)
    for (const contentStart of toInsert) {
      const node = doc.nodeAt(contentStart - 1)
      if (!node) continue
      // code_block / frontmatter 不需要 placeholder(header 即摘要)
      if (node.type.name !== 'heading' && node.type.name !== 'list_item') continue
      const range = computeFoldRange(node, contentStart, doc)
      if (!range) continue
      tr.insert(range[0] - 1, schema.nodes.fold_placeholder.create())
      modified = true
    }

    if (!modified) return null
    tr.setMeta(foldKey, { nodeSync: true })
    tr.setMeta('addToHistory', false)
    return tr
  },
  view: (view) => {
    currentView = view
    // 折叠集 diff 同步到 store:每次 state.apply 后比 prevCollapsed,新加
    // 的 pos 写 store.setKey(path, key, true),移除的 pos 写 setKey(_, _, false)。
    // 这样不管折叠由 user 手动 toggle / doc 变化 tr.mapping 跟住 / file 切换
    // 灌入 哪条路径触发,store 始终保持最新稳定 key 集合 —— 关掉应用也
    // 不丢(配合 App.vue watch → debounceSave 落盘)。
    let prevCollapsed = new Set<number>()
    return {
      update(updatedView, prevState) {
        if (updatedView.isDestroyed) return
        const s = foldKey.getState(updatedView.state)
        if (!s) return
        // 用户在动画期间产生真实内容编辑（排除折叠自身插删 fold_placeholder 的 nodeSync）时，立即结束幕布动画
        if (prevState && prevState.doc !== updatedView.state.doc) {
          const prevFold = foldKey.getState(prevState)
          const sameSet = prevFold
            && prevFold.collapsedSet.size === s.collapsedSet.size
            && Array.from(s.collapsedSet).every(p => prevFold.collapsedSet.has(p))
          if (sameSet) {
            cancelFoldAnimations(updatedView)
          }
        }
        // 同步 toggle 按钮的 data-fold-state 属性:toggle widget key 不含折叠状态,
        // PM 复用旧 DOM → factory 不重跑 → 属性停在初值。handleClickOn(点 `...` 展开)
        // 只 dispatch toggle meta,不像 chevron click handler 那样手动 setAttribute。
        // 这里统一同步:每帧扫描所有 toggle,按 collapsedSet 更新属性 + title。
        syncToggleState(updatedView, s)
        // 切标签守卫:view.updateState(cachedState) 整体替换 state,prevCollapsed
        // 仍持有上一个标签的折叠 pos。检测到越界 pos 时说明是跨标签 state swap,
        // 直接重置 prevCollapsed 并跳过 diff(避免拿旧标签 pos 在新标签 doc 上
        // 算 stable key → 误写 store / crash)。
        if (prevCollapsed.size > 0) {
          const docSize = updatedView.state.doc.content.size
          let stale = false
          for (const pos of prevCollapsed) {
            if (pos < 0 || pos > docSize) { stale = true; break }
          }
          if (stale) {
            prevCollapsed = new Set(s.collapsedSet)
            return
          }
        }
        // 同步 store:只在 collapsedSet 实际变化时跑
        if (
          s.collapsedSet.size === prevCollapsed.size
          && Array.from(s.collapsedSet).every(p => prevCollapsed.has(p))
        ) {
          return
        }
        // lazy 取 store:pinia 必须在 component setup 后才活跃
        let foldStore
        let filePath: string | null
        try {
          foldStore = useFoldStore()
          filePath = useDocumentStore().currentFilePath
        }
        catch {
          return // pinia 还没好 / dev web 端,本帧同步放弃
        }
        if (!foldStore || !filePath) {
          prevCollapsed = new Set(s.collapsedSet)
          return
        }
        // diff 应用到 store
        for (const pos of prevCollapsed) {
          if (!s.collapsedSet.has(pos)) {
            const key = makeStableKeyForPos(updatedView.state.doc, pos)
            if (key) foldStore.setKey(filePath, key, false)
          }
        }
        for (const pos of s.collapsedSet) {
          if (!prevCollapsed.has(pos)) {
            const key = makeStableKeyForPos(updatedView.state.doc, pos)
            if (key) foldStore.setKey(filePath, key, true)
          }
        }
        prevCollapsed = new Set(s.collapsedSet)
        // foldedCodeBlockPosSet 的同步已挪到 apply 阶段(见 apply
        // 末尾)—— view.update 太晚,lineNumberPlugin.decorations 已经
        // 按 stale set 渲染,gutter 飞左上角 / 展开后不重现。
      },
      destroy() {
        cancelFoldAnimations(view)
        if (currentView === view) currentView = null
      },
    }
  },
})

export const foldDecoration = foldDecoPlugin

// ============================================================
//  Auto-expand helper(给 findreplace 等用)
// ============================================================

/**
 * 搜索命中折叠区段时,幂等展开。
 * mirror mermaid 的 `ensureMermaidSourceVisibleAt`:返回 true 表示"展开过",
 * false 表示"无折叠 / 已展开",调用方据此决定要不要 scrollIntoView。
 *
 * pos 任意 doc 位置,resolve 到最近的 heading / list_item / code_block
 * 祖先节点;若该节点处于折叠态 → setMeta(toggle) 展开。
 */
export function ensureFoldExpandedAt(view: EditorView, pos: number): boolean {
  if (view.isDestroyed) return false
  const $pos = view.state.doc.resolve(pos)
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth)
    if (!isFoldable(node)) {
      continue
    }
    const start = $pos.start(depth)
    const s = foldKey.getState(view.state)
    if (!s) return false
    if (!s.collapsedSet.has(start)) return false
    view.dispatch(view.state.tr.setMeta(foldKey, { toggle: start }))
    return true
  }
  return false
}

// ============================================================
//  Exposed helpers(给 EditorInner / 测试用)
// ============================================================

/** 收集 doc 里所有 foldable node(contentStart, stableKey)对,用于把
 *  store 里的稳定 key 翻译成当前 doc 的 contentStart。 */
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

/** C2: 把 store 里的稳定 key 集合翻译成当前 doc 的 contentStart 数组。
 *  在 apply 内部调用,确保翻译用的是正确的 newState.doc + 复用 scanDoc 缓存。
 *  翻译失败的 key(用户改了 block 内容,key 变了)直接丢。 */
function keysToContentStarts(doc: PMNode, keys: string[]): Set<number> {
  if (keys.length === 0) return new Set()
  const set = new Set(keys)
  const positions = new Set<number>()
  for (const { contentStart, stableKey } of collectFoldableKeys(doc)) {
    if (set.has(stableKey)) positions.add(contentStart)
  }
  return positions
}

// ============================================================
//  foldDeleteCommand(给 EditorInner keymap 链首用)
// ============================================================

/**
 * v0.7.2:选区覆盖 fold_placeholder 节点时,把删除范围扩展到折叠内容末
 * 尾 range[1],并从 collapsedSet 移除该折叠点。
 *
 * 排在 Backspace/Delete keymap 链首,先于 baseKeymap['Backspace'] 执行。
 * 不覆盖任何 fold_placeholder → return false,走正常删除链。
 *
 * 删除意图区分(关键,v0.7.3 修复):
 *  - 选区仅覆盖 `...`(sel.from >= placeholderPos)→ 只删占位符 + 折叠内容,
 *    **保留 header**;deleteFrom 停在 placeholder 位置,不越过 header 起点。
 *  - 选区从 header 文本开始(覆盖 header,sel.from < placeholderPos)→ 连同
 *    header 一起删,deleteFrom 推到 contentStart-1(header 起点)~
 *    range[1](整块删除)。
 * 旧实现把 deleteFrom 无条件推到 header 起点,导致"只选中 `...` 也删掉
 * 前面标题"的 bug。
 */
function stripFoldPlaceholdersFromFragment(fragment: Fragment): Fragment {
  let changed = false
  const children: PMNode[] = []
  fragment.forEach((child) => {
    if (child.type.name === 'fold_placeholder') {
      changed = true
      return
    }
    if (child.childCount > 0) {
      const nextContent = stripFoldPlaceholdersFromFragment(child.content)
      if (nextContent !== child.content) {
        changed = true
        children.push(child.copy(nextContent))
        return
      }
    }
    children.push(child)
  })
  return changed ? Fragment.fromArray(children) : fragment
}

function stripFoldPlaceholders(slice: Slice): Slice {
  const next = stripFoldPlaceholdersFromFragment(slice.content)
  return next === slice.content ? slice : new Slice(next, slice.openStart, slice.openEnd)
}

interface FoldSelectionRange {
  copyFrom: number
  copyTo: number
  deleteFrom: number
  deleteTo: number
  toRemove: number[]
}

/**
 * 计算选区覆盖 fold_placeholder 时的扩展范围,供删除 / 复制 / 剪切共用:
 *  - 选区覆盖 header + `...` (sel.from < nodePos):整块扩展到 header 起点 ~ 折叠区段末尾
 *  - 选区仅覆盖 `...` (sel.from >= nodePos):复制仅取折叠区段 [range[0], range[1]),
 *    避免产出空 header 壳;删除从 nodePos 开始以同步清理 `...` 占位符并保留 header。
 */
function computeFoldSelectionRange(state: EditorState): FoldSelectionRange | null {
  const s = foldKey.getState(state)
  if (!s || s.collapsedSet.size === 0) return null
  const sel = state.selection
  if (sel.empty) return null

  const doc = state.doc
  let deleteFrom = sel.from
  let deleteTo = sel.to
  let copyFrom = sel.from
  let copyTo = sel.to
  const toRemove: number[] = []
  let firstPhPos = -1
  let firstPhRangeStart = -1

  doc.nodesBetween(sel.from, sel.to, (node, nodePos) => {
    if (node.type.name !== 'fold_placeholder') return
    const $pos = doc.resolve(nodePos)
    for (let depth = $pos.depth; depth > 0; depth--) {
      const ancestor = $pos.node(depth)
      if (isFoldable(ancestor)) {
        const contentStart = $pos.start(depth)
        const range = computeFoldRange(ancestor, contentStart, doc)
        if (range) {
          if (firstPhPos < 0) {
            firstPhPos = nodePos
            firstPhRangeStart = range[0]
          }
          const headerStart = contentStart - 1
          const coversHeader = sel.from < nodePos
          // list_item 整块包含尾闭合 token (range[1] = listItemEnd = contentEnd,+1 即节点外沿)
          const blockEnd = (coversHeader && ancestor.type.name === 'list_item')
            ? range[1] + 1
            : range[1]
          if (coversHeader) {
            if (headerStart < deleteFrom) deleteFrom = headerStart
            if (headerStart < copyFrom) copyFrom = headerStart
          }
          if (blockEnd > deleteTo) deleteTo = blockEnd
          if (blockEnd > copyTo) copyTo = blockEnd
          if (!toRemove.includes(contentStart)) toRemove.push(contentStart)
        }
        break
      }
    }
  })

  if (toRemove.length === 0) return null

  if (firstPhPos >= 0 && sel.from >= firstPhPos && copyFrom === sel.from && sel.from < firstPhRangeStart) {
    copyFrom = firstPhRangeStart
  }

  return { copyFrom, copyTo, deleteFrom, deleteTo, toRemove }
}

/**
 * 拦截覆盖 fold_placeholder 的 copy / cut 事件,将折叠内容连同写入剪贴板
 * (cut 时同步删除扩展范围并清理折叠点),与 foldDeleteCommand 语义一致。
 */
function handleFoldClipboard(
  view: EditorView,
  event: ClipboardEvent,
  isCut: boolean,
): boolean {
  if (isCut && !view.editable) return false
  if (!event.clipboardData) return false
  const range = computeFoldSelectionRange(view.state)
  if (!range) return false

  // serializeForClipboard 内部会经过 transformCopied 剥除所有 fold_placeholder
  const slice = view.state.doc.slice(range.copyFrom, range.copyTo)
  const { dom, text } = view.serializeForClipboard(slice)
  event.preventDefault()
  event.clipboardData.clearData()
  event.clipboardData.setData('text/html', dom.innerHTML)
  event.clipboardData.setData('text/plain', text)

  if (isCut) {
    view.dispatch(
      view.state.tr
        .delete(range.deleteFrom, range.deleteTo)
        .setMeta(foldKey, { remove: range.toRemove })
        .setMeta('uiEvent', 'cut')
        .scrollIntoView(),
    )
  }
  return true
}

export function foldDeleteCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const range = computeFoldSelectionRange(state)
  if (!range) return false

  if (dispatch) {
    dispatch(state.tr.delete(range.deleteFrom, range.deleteTo).setMeta(foldKey, { remove: range.toRemove }))
  }
  return true
}

/**
 * v0.7.3:光标紧贴折叠态 `...` 后按 Enter → 展开折叠,在折叠内容
 * 末尾后插入空段落,光标移进空段落。语义与在 `...` 后输入字符一致。
 *
 * 排在 Enter keymap 链首,先于 codeBlockEnter / splitBlock 等执行。
 * 不命中 fold_placeholder → return false,走正常 Enter 链。
 */
export function foldEnterCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const info = placeholderAfterCursor(state)
  if (!info) return false
  if (!dispatch) return true
  const endPos = endOfRangeInsertPos(state.doc, info.range)
  const tr = state.tr
  tr.setMeta(foldKey, { toggle: info.contentStart })
  // endPos 是折叠内容最后一个 textblock 的 content 末尾(close tag 前);
  // +1 跨过 close tag 到达该 textblock 节点末尾,即父 content 区域的
  // 下一个子节点插入点。在此插入空段落,光标落到新段落 content 起点。
  const insertPos = endPos + 1
  const para = schema.nodes.paragraph.create()
  tr.insert(insertPos, para)
  tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
  dispatch(tr)
  return true
}
