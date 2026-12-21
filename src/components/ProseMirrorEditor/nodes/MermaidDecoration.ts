// Mermaid SVG 渲染走 ProseMirror Decoration.widget(老教训:atom NodeView 内部改
// innerHTML 会被 DOMObserver 当外部突变 → 全量 remount + loader 闪烁)。
//
// v0.4.6 改造:```mermaid 改走 `code_block { language: 'mermaid' }`(与其他 fenced
// code 同管线)。本 plugin 的职责:
//   - 默认态:在 pre 之前挂 widget(side: -1,SVG 在上 / pre 在下)
//   - widget 内部:SVG 容器 + 自管 toolbar(切换源码 / 复制 / 删除 / 关闭)
//   - 隐藏态:Decoration.node 改 pre `data-mermaid-source="hidden"` → SCSS display:none
//   - 切换"看源码"态:点击 SVG 派发 setMeta(toggleEditAt) → state 翻转 →
//     派发 setSelection 把光标放进 pre 内部(focus 进 pre);关闭时把
//     selection 移出(blur)
//   - 源码编辑:用户在 doc 中直接编辑 code_block(pre 一直存在,只是 CSS 隐藏)
//   - SVG 主题切换:pele 颜色全部走 --pele-* CSS 变量(_mermaid.scss 里
//     .dark 翻变量),light/dark 切换纯 CSS cascade,**零重渲染零 JS**
//
// 关键设计取舍:
//   - 不再用 textarea + 自管 commit/cancel(source 全程在 doc.textContent 里)
//   - widget 在 side: -1(在 pre 之前)→ codeHighlight 在 mermaid 上**不**挂 toolbar
//     (我们 widget 自带 toolbar 接管),避免同 pos 同 side 多 widget 冲突
//   - widget 传懒工厂 + key 只含内容身份(编辑态 + source):PM 按 key 复用
//     DOM,toggle/fold/viewport 全量重建不再销毁重建所有 widget;只有 source
//     变化才重建对应块并重渲染(详见 buildDecosForMermaidBlock 注释)
//   - focus 走 view.focus() + TextSelection 进 pre 内部;blur 走 view.dispatch
//     把 selection 移到 doc 顶层
//
// 范式对标:findreplace/findHighlight.ts(Decoration + DecorationSet + tr.setMeta)。

import { Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { EditorState } from 'prosemirror-state'
import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { useNotifyStore } from '@/stores/notify'
import { useImagePreviewStore } from '@/stores/imagePreview'
import {
  codeXmlSvg,
  checkSvg,
  copySvg,
  maximizeSvg,
  trashSvg,
} from '@/components/icons/widgetIcons'
import { createLangPicker } from './codeLangPicker'
import { setCodeBlockLanguage } from './CodeHighlightWidget'
import { isMermaidFolded, foldKey } from './FoldDecoration'
import { runMermaidSourceAnimation } from './foldAnimation'
import { scanDoc } from './docScanCache'
import { getViewport, isInViewport, viewportKey } from './viewportPlugin'
import { currentLocale, t } from '@/i18n'
import { LOCALE_CHANGED_META } from '../editor/transactionMeta'

// ========== pele 懒加载 ==========
//
// 渲染库用 pele(Obsidian 出品,mermaid 语法兼容):~230KB gzip 零依赖,
// render() 同步、无 initialize 副作用、默认安全(转义文本/过滤链接)。
// 仍保持懒加载:首屏 doc 不含 ```mermaid 时无需加载 chunk。
// 用模块级 lazy getter 把 `import pele` 推迟到第一次 render 时才执行,
// Vite/rolldown 据此把 pele 拆出独立 chunk(沿用原 mermaid 的拆包策略)。
//
// plugin view attach 后 buildDecorations 会扫描 doc,如果含 mermaid 节点
// 会自然触发 getPele() → 异步加载 → 加载完渲染 SVG(已有 loader 占位)。

let peleMod: typeof import('pele') | null = null
let pelePromise: Promise<typeof import('pele')> | null = null

function getPele(): Promise<typeof import('pele')> {
  if (peleMod) return Promise.resolve(peleMod)
  if (!pelePromise) {
    pelePromise = import('pele').then((m) => {
      peleMod = m
      return m
    })
  }
  return pelePromise
}

// ========== ID 生成 ==========

let nextId = 1
function uid(): string {
  return `mermaid-${nextId++}`
}

// ========== HTML 转义(用于 error UI) ==========

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

// ========== 同步渲染(包加载仍是异步) ==========

interface RenderOutcome {
  svg: string
  error: string | null
}

async function renderMermaid(code: string, id: string): Promise<RenderOutcome> {
  const trimmed = code.trim()
  if (!trimmed) return { svg: '', error: null }

  const pele = await getPele()
  try {
    // idPrefix:pele 用它前缀 SVG 内部 id(无障碍 title/description 等),
    // 同页多 mermaid 块不共享 id(仅允许字母数字 - _,uid() 满足)。
    // 主题不走这里 —— pele 颜色全部是 --pele-* CSS 变量,light/dark 切换
    // 由 _mermaid.scss 的 .dark 规则接管,零重渲染。
    const { svg } = pele.render(trimmed, { idPrefix: id })
    return { svg, error: null }
  }
  catch (e: unknown) {
    // PeleError(unsupported-diagram / syntax / semantic / limit)→ 用户可读
    // message;非 PeleError 的意外异常也降级为 error 展示,不向上抛。
    if (e instanceof pele.PeleError) {
      return { svg: '', error: e.message || 'Render error' }
    }
    const msg = (e instanceof Error ? e.message : String(e)) || 'Render error'
    return { svg: '', error: msg }
  }
}

// ========== Plugin state ==========

/** svgCache 值:渲染产物 + 实测高度(px)。height 在 SVG 渲染完成后由 rAF
 *  量 svgArea 实际高度回写,用于任何 widget 重建(主题切换 / fold / 全量
 *  rebuild)时垫 min-height —— loader→SVG 不再塌缩弹开(修高度闪烁)。 */
interface CachedSvg {
  svg: string
  height: number
}

interface MermaidDecoState {
svgCache: Map<string, CachedSvg>
errorCache: Map<string, string>
pending: Map<string, Promise<RenderOutcome>>
/**
* 哪些 pos 正在编辑(多个 mermaid 可同时展开;v0.4.6+ 互斥单数 → set 多 pos,
* 避免点第二个 toggle 时把第一个自动收起)。
* set 的元素是 `$from.start()` 风格的绝对 pos(经过 tr.mapping 跟住 doc 变化)。
*/
editNodeSet: Set<number>
/**
* 一次性 focus 标记:set of pos,plugin view 的 `update` 钩子见到非空就
* focus 每个 pos 一次,然后 dispatch 把它清掉。允许多 mermaid 同时 focus
* (用户连续点多个 toggle)。
*/
pendingFocusSet: Set<number>
/**
* 已装饰过的 mermaid 块(absolutePos)粘性集合:滚出视口后 decoration
* 保留(SVG widget 不销毁),滚回零重建零闪烁。docChanged 时随 tr.mapping
* 平移。build 时原地 add。
*/
seenSet: Set<number>
/** 缓存的 DecorationSet;null 表示需要全量重建。 */
decoSet: DecorationSet | null
}

function initialState(): MermaidDecoState {
return {
svgCache: new Map(),
errorCache: new Map(),
pending: new Map(),
editNodeSet: new Set(),
pendingFocusSet: new Set(),
seenSet: new Set(),
decoSet: null,
}
}

// ========== Plugin key ==========

export const mermaidDecoKey = new PluginKey<MermaidDecoState>('mermaidDecoration')

const MERMAID_WIDGET_KEY_PREFIX = 'mermaid-widget:'

/** 清掉已失效的 mermaid 装饰（删除、撤销或修改语言离开 mermaid 时）：
 *  本插件的所有 decoration（node 隐藏属性与 side:-1 widget）均以 code_block 起点 pos 为 from，
 *  过滤不在当前活 mermaid pos 集合中的装饰即可一并清理。 */
function pruneStaleMermaidDecos(set: DecorationSet, doc: PMNode): DecorationSet {
  const livePos = new Set<number>()
  for (const { node, pos } of scanDoc(doc).codeBlocks) {
    if ((node.attrs.language as string) === 'mermaid') livePos.add(pos)
  }
  const stale = set.find().filter(deco => !livePos.has(deco.from))
  return stale.length ? set.remove(stale) : set
}

/** 当前选区完全落在某个 mermaid code_block 内时返回其 contentStart(= blockStart + 1)，否则 null。 */
function findMermaidContentStartAtSelection(state: EditorState): number | null {
  const { $from, $to } = state.selection
  if (
    $from.parent.type.name === 'code_block'
    && ($from.parent.attrs.language as string) === 'mermaid'
    && $from.sameParent($to)
  ) {
    return $from.start($from.depth)
  }
  return null
}

export function ensureMermaidSourceVisibleAt(view: EditorView, pos: number): boolean {
  const $pos = view.state.doc.resolve(pos)
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth)
    if (node.type.name !== 'code_block') continue
    if ((node.attrs.language as string) !== 'mermaid') continue

    const sourcePos = $pos.start(depth)
    const deco = mermaidDecoKey.getState(view.state)
    if (!deco || deco.editNodeSet.has(sourcePos)) return false

    view.dispatch(view.state.tr.setMeta(mermaidDecoKey, {
      toggleEditAt: sourcePos,
      consumeFocus: sourcePos,
    }))
    return true
  }
  return false
}

let currentView: EditorView | null = null

// ========== buildDecorations ==========
//
// 每个 code_block lang='mermaid' 挂两件 decoration:
//   1) Decoration.node 在 pre 上加 inline style(display:none <-> 可见),控制是否"看源码"
//   2) Decoration.widget 在 pre **之前**挂 SVG(side: -1),点击切到"看源码"态
//      pre 在上 / SVG 在下 ← 用户要求

/** 为单个 mermaid code_block 构建 Decoration.node(data-mermaid-source) +
 *  Decoration.widget(SVG)。全量构建和增量构建共用此函数。
 *  fold 范围内 mermaid 不渲染 widget(见 isMermaidFolded 注释)。 */
function buildDecosForMermaidBlock(
  node: PMNode,
  pos: number,
  deco: MermaidDecoState,
): Decoration[] {
  const decos: Decoration[] = []
  const source = (node.textContent || '').trim()
  // 计算绝对 pos:doc 顶级子节点 descendants 给 fragment offset,绝对 pos =
  // pos + 1(跳过 child 的 open token,即 $from.start() 风格)。
  const absolutePos = pos + 1
  // **fold 范围内 mermaid 不渲染 widget**:pre 已被 velo-folded
  // display:none 隐藏,但 SVG widget 是 pre 的 sibling(锚 side: 1,
  // 不在 pre 内部,挂 velo-folded 影响不到),不跳过的会在 fold 区间
  // 外浮一个完整 mermaid → "折叠"视觉不成立。跳过整个 widget(pre +
  // SVG + toolbar)跟 fold 区段一起隐,展开帧 isMermaidFolded 翻 false
  // → widget 重建 → mermaid 完整回归(同 foldedCodeBlockPosSet 这条
  // 路径已经在 apply 阶段同步好)。
  if (isMermaidFolded(pos)) return decos
  // 这个 mermaid 是否展开:editNodeSet 包含其绝对 pos(允许多 mermaid 同时展开)。
  const isEditing = deco.editNodeSet.has(absolutePos)
  // 1) pre 隐藏 / 显示
  decos.push(Decoration.node(pos, pos + node.nodeSize, {
    'data-mermaid-source': isEditing ? 'visible' : 'hidden',
  }))
  // 2) widget 锚在 block 起点(pos, side: -1)→ DOM 顺序 SVG(.mermaid-node) → pre
  //    视觉上图表在上 / 源码在下(对齐 Typora v2)：点击展开/收起源码时图表与胶囊按钮
  //    原地锚定不动，源码区在下方平滑展开收起；相邻块各自锚在自身起点，零位置碰撞。
  decos.push(Decoration.widget(
    pos,
    (_view, getPos) => makeMermaidWidget(source, deco, absolutePos, isEditing, getPos),
    {
      block: true,
      side: -1,
      key: `${MERMAID_WIDGET_KEY_PREFIX}${isEditing ? 'edit' : 'view'}:${currentLocale.value}:${source}`,
      ignoreSelection: true,
    },
  ))
  return decos
}

function buildDecorations(state: EditorState, deco: MermaidDecoState): DecorationSet {
  const decos: Decoration[] = []
  const viewport = getViewport(state)
  for (const { node, pos } of scanDoc(state.doc).codeBlocks) {
    if ((node.attrs.language as string) !== 'mermaid') continue
    // 粘性:视口内 **或已装饰过**(seenSet)都构建 —— 滚出视口的 mermaid
    // 保留 SVG widget,滚回不再 code→SVG 重来一遍。
    const absolutePos = pos + 1
    if (!deco.seenSet.has(absolutePos) && !isInViewport(pos, node.nodeSize, viewport)) continue
    deco.seenSet.add(absolutePos)
    decos.push(...buildDecosForMermaidBlock(node, pos, deco))
  }
  return DecorationSet.create(state.doc, decos)
}

/** viewport meta 到达时的粘性增量:只**追加**新进视口且未见过的 mermaid 块的
 *  decoration,已装饰块(含滚出视口的)原样保留。decoSet 为 null 时全量
 *  构建并落盘(与 CodeHighlightWidget.applyViewportSticky 同范式)。 */
function applyViewportSticky(prev: MermaidDecoState, newState: EditorState): MermaidDecoState {
  if (!prev.decoSet) {
    return { ...prev, decoSet: buildDecorations(newState, prev) }
  }
  const viewport = getViewport(newState)
  const newDecos: Decoration[] = []
  for (const { node, pos } of scanDoc(newState.doc).codeBlocks) {
    if ((node.attrs.language as string) !== 'mermaid') continue
    const absolutePos = pos + 1
    if (prev.seenSet.has(absolutePos)) continue
    if (!isInViewport(pos, node.nodeSize, viewport)) continue
    prev.seenSet.add(absolutePos)
    newDecos.push(...buildDecosForMermaidBlock(node, pos, prev))
  }
  if (newDecos.length === 0) return prev
  return { ...prev, decoSet: prev.decoSet.add(newState.doc, newDecos) }
}

// ========== Widget factory ==========
//
// 渲染 SVG + 自管 toolbar(切换源码 / 删除 / 关闭)。
// 源码编辑走 prose code_block 自身(用户直接在 doc 里打字)。
// 注意:语言选择 + 复制由 CodeHighlightPlugin 的 toolbar 提供(同 code_block
// 共享,无重复)— 本 widget 只补 mermaid 特有的"切源码 / 删 / 关"。

function makeMermaidWidget(
  source: string,
  deco: MermaidDecoState,
  pos: number,
  isEditing: boolean,
  getPos: () => number | undefined,
): HTMLElement {
  const dom = document.createElement('div')
  dom.className = 'mermaid-node mermaid-widget'
  if (isEditing) dom.classList.add('is-editing')

  // 容器 = svg area + toolbar
  const svgArea = document.createElement('div')
  svgArea.className = 'mermaid-svg-area'
  dom.appendChild(svgArea)

  // 展开态与折叠态共用同一枚右上角悬浮胶囊（对齐代码块胶囊形态，支持切换语言）
  const toolbar = document.createElement('div')
  toolbar.className = 'mermaid-toolbar'
  toolbar.contentEditable = 'false'
  toolbar.addEventListener('mousedown', (e) => { e.stopPropagation() })
  toolbar.addEventListener('click', (e) => { e.stopPropagation() })

  const langPicker = createLangPicker({
    lang: 'mermaid',
    onOpenChange: (open) => {
      if (open) dom.setAttribute('data-menu-open', 'true')
      else dom.removeAttribute('data-menu-open')
    },
    onCommit: (newLang) => {
      const view = currentView
      if (!view || view.isDestroyed || !view.editable) return
      const contentPos = resolveMermaidContentPos(view, getPos)
      if (contentPos == null) return
      setCodeBlockLanguage(view.state, contentPos - 1, newLang, tr => view.dispatch(tr))
    },
    onFocusCode: () => {
      const view = currentView
      if (!view || view.isDestroyed) return
      const start = getPos()
      if (start == null) return
      const node = view.state.doc.nodeAt(start)
      if (!node || node.type.name !== 'code_block') return
      // 若已切换为普通代码块，或仍为已展开的 mermaid 块，则把光标落入代码区
      const isStillMermaid = (node.attrs.language as string) === 'mermaid'
      const curDeco = mermaidDecoKey.getState(view.state)
      if (isStillMermaid && !curDeco?.editNodeSet.has(start + 1)) return
      view.focus()
      const $pos = view.state.doc.resolve(start + 1)
      view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))
    },
  })
  toolbar.appendChild(langPicker.dom)

  const sep = document.createElement('span')
  sep.className = 'velo-code-capsule-sep'
  sep.setAttribute('aria-hidden', 'true')
  toolbar.appendChild(sep)

  toolbar.appendChild(makeToggleBtn(getPos, isEditing))
  toolbar.appendChild(makeZoomBtn(svgArea))
  toolbar.appendChild(makeCopyBtn(svgArea))
  toolbar.appendChild(makeDeleteBtn(getPos))
  dom.appendChild(toolbar)

  // 单击 SVG 不响应(避免误触与跨块选区冲突),双击弹出全屏遮罩预览。
  svgArea.addEventListener('dblclick', (e) => {
    if (!(svgArea.querySelector('svg') instanceof SVGElement)) return
    e.preventDefault()
    e.stopPropagation()
    openMermaidPreview(svgArea)
  })
  //
  // 主题切换(pele):SVG 颜色全部引用 --pele-* CSS 变量,_mermaid.scss 的
  // .dark 规则翻变量即完成 light/dark 切换 —— 不再需要 velo:theme-change
  // listener 重渲染(原 mermaid 需要删缓存 + initialize 换 theme 重渲)。

  // 高度衔接(修 code→loader→SVG 三段跳变):创建时垫住 min-height ——
  //  1. svgCache 命中:用上次渲染实测高度(精确,任何重建都不跳)
  //  2. 首次进入视口:用当前 pre(未装饰态,显示源码)的实测高度,让
  //     pre 隐藏 + loader 出现这一步高度中性
  // 之后 loader→SVG 首次仍有一次过渡(最终高度无法预知),渲染完由
  // measureAndCacheHeight 回写,后续所有重建走 1。
  const cached = deco.svgCache.get(source)
  if (cached && cached.height > 0) {
    svgArea.style.minHeight = `${cached.height}px`
  }
  else if (currentView && !currentView.isDestroyed) {
    const preEl = currentView.nodeDOM(pos - 1)
    if (preEl instanceof HTMLElement && preEl.offsetHeight > 0) {
      svgArea.style.minHeight = `${preEl.offsetHeight}px`
    }
  }

  fillWidget(svgArea, source, deco)

  // **不在 widget 工厂里 focus**:widget 会在每次 decorations 重建时重新创建,
  // 如果在这里 focus → 每次用户尝试移出 pre 都会被 ProseMirror 的 DOMObserver
  // 反推 → 重建 → 再次 focus 进 pre(用户报告"光标被拉回"根因)。
  // 真正的 focus 走 plugin view 的 `update` 钩子,只消费一次 pendingFocus 标记。

  return dom
}

// ========== Toolbar 按钮工厂 ==========

/** 展开 / 收起源码态。pos 是 absolutePos(content 起点),与 editNodeSet 同坐标系。
 *  toolbar 与右键菜单共用;只读模式不响应(见 editor.md 只读模式红线)。 */
export function toggleMermaidSourceAt(view: EditorView, pos: number): void {
  if (!view.editable || view.isDestroyed) return
  const deco = mermaidDecoKey.getState(view.state)
  const nextVisible = !(deco?.editNodeSet.has(pos) ?? false)
  runMermaidSourceAnimation(view, pos - 1, nextVisible, () => {
    view.dispatch(view.state.tr.setMeta(mermaidDecoKey, { toggleEditAt: pos }))
  })
}

/** 删除整段 mermaid code_block。toolbar 与右键菜单共用。
 *  widget 收的 pos = descendant pos + 1(open token 之后、content 起点),删整段
 *  必须回退到 open token 之前:[pos - 1, pos - 1 + node.nodeSize)。直接 delete
 *  (pos, pos + nodeSize) 会跨过 close token 吃进下一个 paragraph 的 open token,
 *  残留的 code_block open token 把后续段落吞进去(表现:清空 code block 且删不掉)。
 *  反向断言见 __tests__/mermaidDecoration.test.ts。 */
export function deleteMermaidBlockAt(view: EditorView, pos: number): void {
  if (!view.editable || view.isDestroyed) return
  const blockStart = pos - 1
  const node = view.state.doc.nodeAt(blockStart)
  if (!node || node.type.name !== 'code_block') return
  const tr = view.state.tr.delete(blockStart, blockStart + node.nodeSize)
  // 顺手清 editNodeSet,避免悬挂状态
  tr.setMeta(mermaidDecoKey, { toggleEditAt: -1 })
  view.dispatch(tr)
  view.focus()
}

/** toolbar 按钮点击时实时解析 content 起点 pos(absolutePos)。
 *  widget 锚在 code_block 起点(pos, side: -1)，getPos() 返回即 blockStart，+1 即 contentStart。 */
function resolveMermaidContentPos(
  view: EditorView,
  getPos: () => number | undefined,
): number | null {
  const start = getPos()
  if (start == null) return null
  const block = view.state.doc.nodeAt(start)
  if (!block || block.type.name !== 'code_block') return null
  if ((block.attrs.language as string) !== 'mermaid') return null
  return start + 1
}

function makeToggleBtn(getPos: () => number | undefined, isEditing: boolean): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = isEditing
    ? 'velo-icon-btn mermaid-btn mermaid-btn-toggle is-active'
    : 'velo-icon-btn mermaid-btn mermaid-btn-toggle'
  const title = isEditing ? t('editor.mermaid.collapseSource') : t('editor.mermaid.expandSource')
  btn.title = title
  btn.setAttribute('aria-label', title)
  btn.setAttribute('aria-pressed', String(isEditing))
  btn.innerHTML = codeXmlSvg(14)
  btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const view = currentView
    if (!view || view.isDestroyed) return
    const pos = resolveMermaidContentPos(view, getPos)
    if (pos == null) return
    toggleMermaidSourceAt(view, pos)
  })
  return btn
}

/** 打开 Mermaid 全屏遮罩预览(toolbar 按钮 + 双击 SVG 共用)。
 *  直接传递内联主题变量后的透明底矢量 SVG，融入 lightbox 毛玻璃底幕避免双层框感。 */
function openMermaidPreview(svgArea: HTMLElement): boolean {
  const svg = svgArea.querySelector('svg')
  if (!(svg instanceof SVGElement)) return false
  try {
    const computed = getComputedStyle(svg)
    const markup = serializeStandaloneSvg(svg, computed)
    const { width, height } = getSvgDimensions(svg)
    useImagePreviewStore().openSvg({ markup, width, height }, t('editor.mermaid.diagramLabel'))
    return true
  }
  catch {
    return false
  }
}

function makeZoomBtn(svgArea: HTMLElement): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-icon-btn mermaid-btn mermaid-btn-zoom'
  btn.title = t('editor.mermaid.zoomPreview')
  btn.setAttribute('aria-label', t('editor.mermaid.zoomPreview'))
  btn.innerHTML = maximizeSvg(14)
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!openMermaidPreview(svgArea)) {
      useNotifyStore().warning(t('editor.mermaid.notRendered'))
    }
  })
  return btn
}

function makeCopyBtn(svgArea: HTMLElement): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-icon-btn mermaid-btn mermaid-btn-copy'
  btn.title = t('editor.mermaid.copyAsImage')
  btn.setAttribute('aria-label', t('editor.mermaid.copyAsImage'))
  btn.innerHTML = copySvg(14)
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    void copyMermaidAsImage(svgArea)
      .then(() => {
        btn.title = t('editor.mermaid.copiedImage')
        btn.setAttribute('aria-label', t('editor.mermaid.copiedImage'))
        btn.innerHTML = checkSvg(14)
        btn.classList.add('velo-copy-flash-ok')
        window.setTimeout(() => {
          btn.title = t('editor.mermaid.copyAsImage')
          btn.setAttribute('aria-label', t('editor.mermaid.copyAsImage'))
          btn.innerHTML = copySvg(14)
          btn.classList.remove('velo-copy-flash-ok')
        }, 1500)
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        useNotifyStore().error(t('editor.mermaid.copyImageFailed', { error: message }))
      })
  })
  return btn
}

/** 把当前 SVG 序列化为自包含 SVG 源码(CSS 变量已内联),供「复制 SVG 代码」/
 *  「另存为 SVG」与 PNG 光栅化共用。 */
export function mermaidStandaloneSvg(svgArea: HTMLElement): string {
  const svg = svgArea.querySelector('svg')
  if (!(svg instanceof SVGElement)) {
    throw new Error(t('editor.mermaid.notRendered'))
  }
  return serializeStandaloneSvg(svg, getComputedStyle(svg))
}

/** 当前图表 → 2× PNG Blob。CSS 变量内联 + 铺底色,避免脱离编辑器 DOM 后掉色。 */
export async function mermaidPngBlob(svgArea: HTMLElement, scale = 2): Promise<Blob> {
  const svg = svgArea.querySelector('svg')
  if (!(svg instanceof SVGElement)) {
    throw new Error(t('editor.mermaid.notRendered'))
  }
  const computed = getComputedStyle(svg)
  const standaloneSvg = serializeStandaloneSvg(svg, computed)
  const dimensions = getSvgDimensions(svg)
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(dimensions.width * scale)
  canvas.height = Math.ceil(dimensions.height * scale)
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('editor.mermaid.canvasError'))

  const background = computed.getPropertyValue('--pele-bg').trim()
  if (background) {
    context.fillStyle = background
    context.fillRect(0, 0, canvas.width, canvas.height)
  }

  const objectUrl = URL.createObjectURL(
    new Blob([standaloneSvg], {
      type: 'image/svg+xml',
    }),
  )
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error(t('editor.mermaid.readImageError')))
      image.src = objectUrl
    })
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result)
        else reject(new Error(t('editor.mermaid.pngError')))
      }, 'image/png')
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

/** 复制为图片(toolbar 按钮 + 右键菜单共用)。 */
export async function copyMermaidAsImage(svgArea: HTMLElement): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error(t('editor.mermaid.clipboardImageUnsupported'))
  }
  const blob = await mermaidPngBlob(svgArea)
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

function serializeStandaloneSvg(svg: SVGElement, computed: CSSStyleDeclaration): string {
  const variables = new Map<string, string>()
  for (let i = 0; i < computed.length; i++) {
    const name = computed.item(i)
    if (name.startsWith('--')) variables.set(name, computed.getPropertyValue(name).trim())
  }
  let markup = new XMLSerializer().serializeToString(svg)
  markup = markup.replace(
    /var\((--[\w-]+)(?:,\s*([^)]*))?\)/g,
    (match, name: string, fallback?: string) => {
      return variables.get(name) || fallback?.trim() || match
    },
  )
  if (!markup.includes('xmlns=')) {
    markup = markup.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
  }
  return markup
}

function getSvgDimensions(svg: SVGElement): { width: number; height: number } {
  const viewBox = svg.getAttribute('viewBox')?.trim().split(/\s+/).map(Number)
  if (viewBox && viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) {
    return { width: viewBox[2], height: viewBox[3] }
  }
  const width = Number.parseFloat(svg.getAttribute('width') ?? '')
  const height = Number.parseFloat(svg.getAttribute('height') ?? '')
  if (width > 0 && height > 0) return { width, height }
  const rect = svg.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) return { width: rect.width, height: rect.height }
  throw new Error(t('editor.mermaid.dimensionError'))
}

function makeDeleteBtn(getPos: () => number | undefined): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'velo-icon-btn velo-icon-btn--danger mermaid-btn mermaid-btn-delete'
  btn.title = t('editor.mermaid.deleteBlock')
  btn.setAttribute('aria-label', t('editor.mermaid.deleteBlock'))
  btn.innerHTML = trashSvg(14)
  btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const view = currentView
    if (!view || view.isDestroyed) return
    const pos = resolveMermaidContentPos(view, getPos)
    if (pos == null) return
    deleteMermaidBlockAt(view, pos)
  })
  return btn
}

function fillWidget(
  dom: HTMLElement,
  source: string,
  deco: MermaidDecoState,
): void {
  const hasOldSvg = !!dom.querySelector('svg')

  if (!source) {
    renderPlaceholder(dom)
    return
  }
  const cached = deco.svgCache.get(source)
  if (cached) {
    renderSvg(dom, cached.svg)
    return
  }
  const cachedError = deco.errorCache.get(source)
  if (cachedError) {
    renderError(dom, cachedError)
    return
  }
  if (!hasOldSvg) {
    renderLoader(dom)
  }

  let p = deco.pending.get(source)
  if (!p) {
    p = renderMermaid(source, uid())
    deco.pending.set(source, p)
  }

  p.then((outcome) => {
    deco.pending.delete(source)
    if (outcome.error) {
      deco.errorCache.set(source, outcome.error)
      renderError(dom, outcome.error)
    }
    else {
      deco.svgCache.set(source, { svg: outcome.svg, height: 0 })
      deco.errorCache.delete(source)
      const svgEl = dom.querySelector('svg')
      if (svgEl) {
        svgEl.outerHTML = outcome.svg
      }
      else {
        dom.innerHTML = outcome.svg
      }
      const newSvg = dom.querySelector('svg')
      if (newSvg) newSvg.style.height = 'auto'
      measureAndCacheHeight(dom, source, deco)
    }
  }).catch(() => deco.pending.delete(source))
}

/** SVG 渲染完成后量 svgArea 实际高度回写 svgCache + 对齐 min-height。
 *  rAF 等 PM 把 widget 挂进文档(工厂/build 阶段尚未 attach,offsetHeight
 *  恒 0)。jsdom 下量出 0 → 跳过(高度缓存保持 0,重建时不垫)。 */
function measureAndCacheHeight(
  svgArea: HTMLElement,
  source: string,
  deco: MermaidDecoState,
): void {
  requestAnimationFrame(() => {
    const h = svgArea.offsetHeight
    if (h <= 0) return
    const entry = deco.svgCache.get(source)
    if (entry) entry.height = h
    svgArea.style.minHeight = `${h}px`
  })
}

function renderPlaceholder(dom: HTMLElement): void {
  dom.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mermaid-placeholder'
  el.textContent = t('editor.mermaid.emptyContent')
  dom.appendChild(el)
}

function renderLoader(dom: HTMLElement): void {
  dom.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mermaid-loading'
  el.textContent = t('editor.mermaid.rendering')
  dom.appendChild(el)
}

function renderError(dom: HTMLElement, msg: string): void {
  dom.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mermaid-error'
  el.innerHTML = `<span class="mermaid-error-icon">!</span>
    <span class="mermaid-error-msg">${escapeHtml(msg)}</span>`
  dom.appendChild(el)
}

function renderSvg(dom: HTMLElement, svg: string): void {
  dom.innerHTML = svg
  const svgEl = dom.querySelector('svg')
  if (svgEl) {
    svgEl.style.height = 'auto'
    // 本函数只走缓存命中路径(widget 重建时重插已渲染产物)。fade-in 只服务
    // 首渲染 loader→SVG 过渡(走 fillWidget 的 p.then 分支);重插重播动画
    // 会让展开/收起等重建操作看起来像"重绘"。
    svgEl.style.animation = 'none'
  }
}
// ========== Plugin ==========

const mermaidDecoPlugin = new Plugin<MermaidDecoState>({
  key: mermaidDecoKey,
  state: {
    init: () => initialState(),
    apply(tr, prev, _oldState, newState) {
      const meta = tr.getMeta(mermaidDecoKey)
      // selection-only:返回同一引用,PM 跳过 decoration diff
      if (!meta && !tr.docChanged) {
        if (tr.getMeta(LOCALE_CHANGED_META)) return { ...prev, decoSet: null }
        // viewport 变化(滚动)→ 粘性增量:只追加新进视口块的 decoration,
        // 已装饰块(含滚出视口的)原样保留(同 CodeHighlightWidget 范式)
        if (tr.getMeta(viewportKey)) return applyViewportSticky(prev, newState)
        return prev
      }

      // 不可变:set 新对象,apply 是纯函数
      const { svgCache, errorCache, pending } = prev
      let editNodeSet = new Set(prev.editNodeSet)
      let pendingFocusSet = new Set(prev.pendingFocusSet)
      // docChanged:seenSet 平移到新 doc 坐标(同 editNodeSet 的 assoc=-1 语义,
      // 块删除自然失效)
      let seenSet = prev.seenSet
      if (tr.docChanged && seenSet.size > 0) {
        const mappedSeen = new Set<number>()
        for (const pos of seenSet) mappedSeen.add(tr.mapping.map(pos, -1))
        seenSet = mappedSeen
      }

      if (meta) {
        // toggle:同 pos 再次点击 → 退出;否则进入(add 到 set)。
        // toggleEditAt === -1 是 delete 路径,清空整个 set(整段被删)。
        if (meta.toggleEditAt !== undefined) {
          if (meta.toggleEditAt === -1) {
            editNodeSet = new Set()
            pendingFocusSet = new Set()
          }
          else {
            const pos = meta.toggleEditAt
            if (editNodeSet.has(pos)) {
              // 同 pos 再次 → 退出
              editNodeSet.delete(pos)
              pendingFocusSet.delete(pos)
            }
            else {
              // 不同 pos → 加入 set(允许多 mermaid 同时展开)
              editNodeSet.add(pos)
              pendingFocusSet.add(pos)
            }
          }
        }
        // consumeFocus:update 钩子处理完一次 focus 后回报,清标记
        if (meta.consumeFocus !== undefined) {
          if (pendingFocusSet.has(meta.consumeFocus)) {
            pendingFocusSet.delete(meta.consumeFocus)
          }
        }
      }

      // doc 变化跟住 editNodeSet(每个 pos 都映射,失效的删掉)
      //
      // **坑**:tr.mapping.map(pos) 默认 assoc=+1(关联"变更之后")。
      // 我们的 pos 是 absolutePos = descendant_pos + 1 = content 起点(在 open
      // token 之后、第一个 content 字符之前)。当用户在这个位置 insertText
      // 时,assoc=+1 会把"content 起点"映射到"插入文本末尾"(pos + insertSize),
      // 导致 set 里的 pos 跑到 code_block content 尾部,下次 buildDecorations
      // 用 descendants 重新找到的 absolutePos(还是 content 起点)跟 set 对不上
      // → pre 被误判为 hidden。必须用 assoc=-1 保留"在变更之前"的语义:
      // content 起点在 insertText 之前/之后都不变,只在被删时才丢。
      const isLiveMermaidContentPos = (contentPos: number): boolean => {
        const blockStart = contentPos - 1
        if (blockStart < 0 || blockStart >= newState.doc.content.size) return false
        const n = newState.doc.nodeAt(blockStart)
        return Boolean(n && n.type.name === 'code_block' && (n.attrs.language as string) === 'mermaid')
      }
      if (editNodeSet.size > 0) {
        const mapped = new Set<number>()
        for (const pos of editNodeSet) {
          const m = tr.mapping.map(pos, -1)
          if (m != null && isLiveMermaidContentPos(m)) mapped.add(m)
        }
        editNodeSet = mapped
      }
      // pendingFocusSet 也跟 doc 变化映射(同坑,同样 fix)
      if (pendingFocusSet.size > 0) {
        const mapped = new Set<number>()
        for (const pos of pendingFocusSet) {
          const m = tr.mapping.map(pos, -1)
          if (m != null && isLiveMermaidContentPos(m)) mapped.add(m)
        }
        pendingFocusSet = mapped
      }

      // consumeFocus 仅清理一次性聚焦标记、不改变 editNodeSet 或任何 decoration：
      // 保留 prev.decoSet，避免展开瞬间在 queueMicrotask 触发第二次全文档装饰重建导致卡顿。
      if (meta && meta.toggleEditAt === undefined && !tr.docChanged && !tr.getMeta(foldKey) && !tr.getMeta(viewportKey)) {
        return { ...prev, editNodeSet, pendingFocusSet, seenSet }
      }

      // toggleEditAt 立即构建并落盘 decoSet，使紧随其后的 consumeFocus 微任务直接复用缓存，
      // 消除展开 Mermaid 源码时的双次全文档装饰重建。
      if (meta?.toggleEditAt !== undefined) {
        const next: MermaidDecoState = {
          svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: null,
        }
        return { ...next, decoSet: buildDecorations(newState, next) }
      }

      // fold / viewport 变化 → 全量重建
      // (isMermaidFolded 依赖 fold 插件的 module-level set,fold meta 变化时需重建;
      //  全量重建带 seenSet,已访问块的装饰不回退)
      if (meta || tr.getMeta(foldKey) || tr.getMeta(viewportKey)) {
        return { svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: null }
      }

      // docChanged only → 增量更新
      if (!prev.decoSet) {
        return { svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: null }
      }

      // map 旧 set 平移 pos，并清掉已删或语言切换离开 mermaid 的旧装饰（含 data-mermaid-source 与 widget）
      let newSet = pruneStaleMermaidDecos(prev.decoSet.map(tr.mapping, tr.doc), tr.doc)

      // 提取 dirty ranges（含 setNodeAttribute 生成的 AttrStep，其 getMap() 恒为空，
      // 必须单独取 AttrStep.pos 才能在 普通代码块 ↔ mermaid 切换与 undo/redo 时同步重建装饰）
      const dirtyRanges: Array<{ from: number; to: number }> = []
      for (let i = 0; i < tr.steps.length; i++) {
        const step = tr.steps[i]
        const mapAfter = tr.mapping.slice(i + 1)
        let hasMapRange = false
        step.getMap().forEach((_os, _oe, ns, ne) => {
          hasMapRange = true
          dirtyRanges.push({ from: mapAfter.map(ns, -1), to: mapAfter.map(ne, 1) })
        })
        if (!hasMapRange && 'pos' in step && typeof (step as { pos?: unknown }).pos === 'number') {
          const mappedPos = mapAfter.map((step as { pos: number }).pos, -1)
          dirtyRanges.push({ from: mappedPos, to: mappedPos })
        }
      }

      // 找到 dirty range 内的 mermaid code_block,只重建它们的 decoration
      const scan = scanDoc(tr.doc)
      const affected: Array<{ pos: number; node: PMNode }> = []
      for (const dr of dirtyRanges) {
        for (const { node, pos } of scan.codeBlocks) {
          if ((node.attrs.language as string) !== 'mermaid') continue
          if (pos + node.nodeSize >= dr.from && pos <= dr.to) {
            if (!affected.some(a => a.pos === pos)) affected.push({ pos, node })
          }
        }
      }
      if (affected.length === 0) {
        return { svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: newSet }
      }

      // 移除受影响 mermaid code_block 的旧 decoration,重建
      const mermaidState: MermaidDecoState = {
        svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: null,
      }
      for (const { pos, node } of affected) {
        const found = newSet.find(pos, pos + node.nodeSize)
        newSet = newSet.remove(found)
      }
      const newDecos: Decoration[] = []
      const viewport = getViewport(newState)
      for (const { node, pos } of affected) {
        // 粘性:已装饰过的块即使此刻在视口外也重建(seen 优先于 viewport)
        const absolutePos = pos + 1
        if (!seenSet.has(absolutePos) && !isInViewport(pos, node.nodeSize, viewport)) continue
        seenSet.add(absolutePos)
        newDecos.push(...buildDecosForMermaidBlock(node, pos, mermaidState))
      }
      if (newDecos.length > 0) {
        newSet = newSet.add(tr.doc, newDecos)
      }

      return { svgCache, errorCache, pending, editNodeSet, pendingFocusSet, seenSet, decoSet: newSet }
    },
  },
  props: {
    decorations(state) {
      const deco = mermaidDecoKey.getState(state)
      if (!deco) return null
      if (!deco.decoSet) {
        return buildDecorations(state, deco)
      }
      return deco.decoSet
    },
  },
  view: (view: EditorView) => {
    currentView = view
    // 一次性 focus 防重入标志:在 dispatch 之后,DOMObserver 会因 selection 变化
    // 触发新一轮 update,我们靠这个标志识别"我们自己造成的 selection 变化",
    // 避免再排一次 focus(否则会循环)。
    let focusing = false
    return {
      update(updatedView, prevState) {
        const curDeco = mermaidDecoKey.getState(updatedView.state) as MermaidDecoState | undefined
        if (!curDeco) return

        // 光标离开已展开的 mermaid 代码块（如点到其他段落、方向键移出、Shift-Enter 跳出）时自动收起源码；
        // 切窗口 / 打开查找面板 / 点击胶囊语言输入框或工具按钮不移动 PM 选区，因此不会误收。
        if (prevState && curDeco.editNodeSet.size > 0 && !focusing) {
          const prevMermaidPos = findMermaidContentStartAtSelection(prevState)
          const curMermaidPos = findMermaidContentStartAtSelection(updatedView.state)
          if (prevMermaidPos !== null && prevMermaidPos !== curMermaidPos) {
            const toCollapse = prevState.doc === updatedView.state.doc
              ? (curDeco.editNodeSet.has(prevMermaidPos) && !curDeco.pendingFocusSet.has(prevMermaidPos) ? [prevMermaidPos] : [])
              : Array.from(curDeco.editNodeSet).filter(p => p !== curMermaidPos && !curDeco.pendingFocusSet.has(p))
            if (toCollapse.length > 0) {
              queueMicrotask(() => {
                if (updatedView.isDestroyed) return
                const latest = mermaidDecoKey.getState(updatedView.state)
                if (!latest) return
                for (const targetPos of toCollapse) {
                  if (latest.editNodeSet.has(targetPos) && findMermaidContentStartAtSelection(updatedView.state) !== targetPos) {
                    toggleMermaidSourceAt(updatedView, targetPos)
                  }
                }
              })
            }
          }
        }

        if (curDeco.pendingFocusSet.size === 0) return
        if (focusing) return
        // 取一个 set 副本作为本次要消费的(避免边迭代边删)
        const focusPositions = Array.from(curDeco.pendingFocusSet)
        if (focusPositions.length === 0) return
        focusing = true
        // 用微任务放到当前事务落幕之后,再操作 DOM / dispatch
        queueMicrotask(() => {
          try {
            if (updatedView.isDestroyed) return
            // 走 prose setSelection + view.focus:让 prose 自己把 selection 写进 DOM,
            // observer 见到 `currentSelection.eq(sel)` 立刻 true → 不会再 dispatch 一次。
            // (原 DOM Selection API 路径会触发 observer 反推 tr.setSelection → 死循环)。
            // 多 mermaid 同时展开时:选**最后一个**展开的作为光标目标(用户最后一次
            // 操作的),前面已经展开的保留展开态不抢光标(用户阅读/复制更顺)。
            const focusPos = focusPositions[focusPositions.length - 1]
            const node = updatedView.state.doc.nodeAt(focusPos)
            const insidePos = node
              ? Math.min(focusPos + node.content.size, updatedView.state.doc.content.size)
              : focusPos
            const $end = updatedView.state.doc.resolve(insidePos)
            const tr = updatedView.state.tr
              .setSelection(TextSelection.near($end, -1))
              .setMeta(mermaidDecoKey, { consumeFocus: focusPos })
            updatedView.dispatch(tr)
            updatedView.focus()
          }
          catch { /* swallow */ }
          finally {
            focusing = false
          }
        })
      },
      destroy() {
        if (currentView === view) currentView = null
      },
    }
  },
})

export const mermaidDecoration = mermaidDecoPlugin
