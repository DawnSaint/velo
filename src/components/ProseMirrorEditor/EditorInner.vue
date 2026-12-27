<script setup lang="ts">

// 装配策略:
// - schema / markdownIO 来自 ./editor/
// - 历史 / dropCursor / gapCursor 走 prosemirror-* 官方插件
// - 修上游 markRule bug 的 fixedXxx 规则保留(markRule 仍来自 prosemirror-inputrules)
// - 各自定义 NodeView / Decoration / InputRule 走本地 nodes/* + image/* + findreplace/*
// - 写入时 toMarkdown(doc) → emit update:modelValue(走 markdownIO)
// - modelValue 外部变化时(切文件 / CLI 打开 / fs:watch 同步)→ 直接 view.updateState
//   重置 EditorState,无需销毁重建整个 EditorView(等价语义,plugin state 自然清零)

import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorState } from 'prosemirror-state'
import { schema, type VeloSchema } from './editor/schema'
import type { EditorView } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { fromMarkdown } from './editor/markdownIO'
import {
  clearIncrementalBlockCache,
  parseMarkdownForDoc,
  parseMarkdownForDocAsync,
  serializeDocIncremental,
  serializeDocTransient,
} from './editor/blockSerializer'
import { decideOpenFocus } from './editor/openFocus'
import { createEditorPlugins } from './editor/createEditorPlugins'
import { useProseMirror } from './composables/useProseMirror'
import { useEditorMenus } from './composables/useEditorMenus'
import { findScrollAncestor } from './composables/scrollUtils'
import {
  registerTableEditorView,
  unregisterTableEditorView,
  registerTableSizePickerTrigger,
} from './editor/tableEditor'
import { currentLocale } from '@/i18n'
import { LOCALE_CHANGED_META } from './editor/transactionMeta'

const {
  showTableMenu,
  tableMenuX,
  tableMenuY,
  tableMenuAnchorPos,
  tableMenuInHeader,
  tableMenuIsCellSelection,
  tableMenuHideMoveRow,
  tableMenuHideMoveColumn,
  tableMenuHasManualWidths,
  onTableMenuAction,
  computeTableMenuHideMoveColumn,
  computeTableMenuHasManualWidths,
  showMermaidMenu,
  mermaidMenuCtx,
  onMermaidContextMenu,
  onMermaidMenuAction,
  showImageMenu,
  imageMenuCtx,
  resolveImageAbsPath,
  onImageContextMenu,
  onImageMenuAction,
  showEditorMenu,
  editorMenuCtx,
  showTablePicker,
  tablePickerX,
  tablePickerY,
  slashState,
  slashCommandPlugin,
  onSlashSelect,
  onSlashHover,
  closeAllEditorMenus,
  openTableSizePickerAtCursor,
  onInsertTableWithSize,
  onCloseTablePicker,
  onEditorContextMenu,
  onEditorMenuAction,
} = useEditorMenus(() => getView(), () => focusEditor())

import { foldKey } from './nodes/FoldDecoration'
import { setInitialViewportHint, refreshViewport } from './nodes/viewportPlugin'
import { focusModeKey, setFocusModeEnabled } from './plugins/focusMode'
import { typewriterModeKey, setTypewriterModeEnabled } from './plugins/typewriterMode'
import { useFoldStore } from '@/stores/folding'
import './syntax'
import './editor/shortcuts'
import TableContextMenu from './TableContextMenu.vue'
import MermaidContextMenu from './MermaidContextMenu.vue'
import ImageContextMenu from './ImageContextMenu.vue'
import EditorContextMenu from './EditorContextMenu.vue'
import SlashCommandMenu from './SlashCommandMenu.vue'
import TableSizePicker from '../editor/TableSizePicker.vue'
import { useDocumentStore } from '@/stores/document'
import { useContextMenu } from '../../composables/useContextMenu'
import { resolveImageSrc } from '@/utils/imageSrc'
import { isTauri } from '@tauri-apps/api/core'
import { cursorFromTextBefore, type CursorPosition } from '@/utils/editorCursor'
import { headingChainFromDoc, type HeadingBreadcrumb } from '@/utils/breadcrumbs'
import { getSourceEditRanges } from './editor/sourceEditSession'
const imageSrcProxy = (url: string) => resolveImageSrc(url, useDocumentStore().currentFilePath)

const allPlugins = createEditorPlugins({
  getView: () => getView(),
  imageSrcProxy,
  resolveImageAbsPath,
  slashCommandPlugin,
  showTablePicker,
  onCloseTablePicker,
  closeAllEditorMenus,
  tableMenuAnchorPos,
  tableMenuInHeader,
  tableMenuIsCellSelection,
  tableMenuX,
  tableMenuY,
  tableMenuHideMoveRow,
  tableMenuHideMoveColumn,
  tableMenuHasManualWidths,
  showTableMenu,
  computeTableMenuHideMoveColumn,
  computeTableMenuHasManualWidths,
  onEditorContextMenu,
  onMermaidContextMenu,
  onImageContextMenu,
})

// ============================================================
//  Vue 组件壳
// ============================================================

const props = withDefaults(defineProps<{
  modelValue: string
  /** 只读模式：禁用编辑器输入，用于示例文档等不允许直接修改的场景。 */
  readOnly?: boolean
  /** 专注模式：当前段落外内容降透明度。 */
  focusMode?: boolean
  /** 打字机模式：光标锁定在视口中线（文档在光标下滚动）。 */
  typewriterMode?: boolean
}>(), {
  readOnly: false,
  focusMode: false,
  typewriterMode: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'cursor-position-change': [position: CursorPosition]
  'heading-context-change': [chain: HeadingBreadcrumb[]]
  /** 大文档异步加载状态变化。父级在滚动容器外渲染遮罩，
   *  避免遮罩随内容滚动出可视区。 */
  'loading-change': [loading: boolean]
}>()

// 区分 self-emit echo vs 外部 modelValue 变化。值匹配 → echo,跳过;
// 否则 → 直接 view.updateState 替换内部状态,plugin state 因 init 跑而归零
// (等价于"销毁重建 EditorView",但不动 view 实例,不重挂 NodeView 容器)。
let lastSelfEmitted: string | null = null
// echo 只对"发出它的那个标签 + 那份 doc"成立。多标签下 lastSelfEmitted 是全局
// 单例,若不记 docId,切回旧标签时会把外部替换误判成 echo 而跳过 view 重建。
let lastSelfEmittedDocId: string | null = null
// 切标签恢复期间(tabSwitchToken watch 调 view.updateState(cachedState) 后)
// 置 true,让同 tick 的 modelValue watch 跳过重建 —— 否则缓存恢复的 undo 历史被
// EditorState.create 重置掉。flush:'sync' 的 tabSwitchToken watch 先跑置位,
// pre-flush 的 modelValue watch 读到后清位跳过。
let pendingTabRestore = false
// 首次挂载完成 = onReady 跑过 = mounted。后续 watch 触发的都是"外部 modelValue
// 切换",这时拉焦点回编辑区(切文件 / CLI 打开 / 外部同步的明确意图)。
// 启动期(mounted=false)不抢焦点,避免把 DraftRecoveryDialog 等启动期弹窗的
// 焦点踢走。
let mounted = false
// 跟踪上一个活动标签 id,切标签时据此把旧标签的 PM state + scrollTop
// 同步写回 store(flush:'sync' watch 里,view 仍持有旧标签的 state)。
let prevActiveId = ''
// C2: 折叠恢复 rAF 句柄,切文件 / 首挂时延迟 dispatch initCollapsedKeys,让编辑器先渲染未折叠内容
// C3: 大文档 loading 遮罩 —— fromMarkdownAsync 在 Worker 后台解析,遮罩让用户看到即时反馈
const docLoading = ref(false)
// C1: parse 取消令牌。modelValue 快速连续变化(切 tab)时,旧 Worker 请求的结果应丢弃。
// 每次 watch 递增 token,await 返回后检查 token 是否仍是最新,否则放弃结果。
let parseToken = 0

// ---- 回写 debounce ----
// 序列化已走块级增量(亚毫秒),这里保留 150ms 不是为了省 toMarkdown,
// 而是给下游(content watcher / 大纲 / 状态栏统计 / 自动保存 / 版本快照)节流:
// 每次按键都回写会让整条 UI 链路跟着抖。
// debounce 150ms:连续打字期间不回写,停顿后才触发。
// - lastSelfEmitted 仍在 emit 时设置(与 modelValue watch 的 echo 检测同步)
// - 组件卸载 / 切标签时 flush,防止丢失最后一次编辑
// - 外部 modelValue 变化(切文件 / fs:watch)时 cancel,防止旧 doc 序列化结果覆盖新内容
// pendingDocId 记录这份待回写 doc 属于哪个标签:切标签时 activeId 已指向新标签,
// 若仍走 emit,旧标签的编辑会被写进新标签,而旧标签 content 永远停在删除前。
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingDoc: PMNode | null = null
let pendingDocId: string | null = null
const DEBOUNCE_MS = 150

function cancelPendingEmit(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  pendingDoc = null
  pendingDocId = null
}

function flushPendingEmit(): void {
  if (debounceTimer && pendingDoc) {
    clearTimeout(debounceTimer)
    debounceTimer = null
    const doc = pendingDoc
    const docId = pendingDocId ?? documentStore.activeId
    pendingDoc = null
    pendingDocId = null
    commitDoc(doc, docId)
  }
}

/**
 * 序列化当前 doc。
 * - 常规路径走块级增量(脏块重序列化 + 净块缓存拼回),与 toMarkdown 字节级等价。
 * - 源码编辑 session 活跃时占位符补偿发生在全文档坐标系(tr.doc 与 view doc 不同),
 *   必须走全量 toMarkdown 并让缓存失效,否则占位符还原后的串会污染净块缓存。
 */
function serializeDoc(doc: PMNode, docId: string): string {
  const view = getView()
  if (!view) return serializeDocIncremental(doc, docId)
  const ranges = getSourceEditRanges(view.state)
  if (ranges.length === 0) return serializeDocIncremental(doc, docId)
  // 只清增量缓存，保留原文切片基线（rawBaseline）：会话期间编辑某块不应导致整篇其它净块丢失原始格式。
  clearIncrementalBlockCache(docId)
  // 源码编辑 session 活跃时,doc 中是纯文本源码(`![alt](src)` 等),
  // toMarkdown 会转义语法字符(`![` → `\![`)。用纯字母占位符替换源码文本,
  // toMarkdown 不会转义字母,输出后再把占位符还原为原始文本。
  const schema_ = doc.type.schema
  let tr = view.state.tr
  const restores: { placeholder: string; original: string }[] = []
  for (let i = ranges.length - 1; i >= 0; i--) {
    const { from, to } = ranges[i]
    const original = doc.textBetween(from, to, '\n', '\n')
    if (!original) continue
    const placeholder = `veloRaw${i}Placeholder`
    tr = tr.replaceWith(from, to, schema_.text(placeholder))
    restores.unshift({ placeholder, original })
  }
  let md = serializeDocTransient(tr.doc, docId)
  for (const { placeholder, original } of restores) {
    md = md.replace(placeholder, original)
  }
  return md
}

/** 回写 content。切标签后才 flush 的编辑属于旧标签,按 id 写入而不是 emit。 */
function commitDoc(doc: PMNode, docId: string): void {
  const md = serializeDoc(doc, docId)
  lastSelfEmitted = md
  lastSelfEmittedDocId = docId
  if (docId === documentStore.activeId) emit('update:modelValue', md)
  else documentStore.setContentForDoc(docId, md)
}

// 折叠状态持久化 store —— scheduleFoldRestore 读取当前文件的稳定 key 集合
const foldStore = useFoldStore()
let pendingFoldRestoreRAF: number | null = null

function emitCursorPosition() {
  const view = getView()
  if (!view) return
  const pos = view.state.selection.head
  const textBefore = view.state.doc.textBetween(0, pos, '\n', '\n')
  emit('cursor-position-change', cursorFromTextBefore(textBefore))
}

function emitHeadingContext() {
  const view = getView()
  if (!view) return
  emit('heading-context-change', headingChainFromDoc(view.state.doc, view.state.selection.head))
}

watch(() => props.modelValue, async (newVal) => {
  if (pendingTabRestore) {
    // 切标签恢复已由 tabSwitchToken watch 调 view.updateState(cachedState) 处理,
    // 这里不能再 EditorState.create 重建(会丢 undo)。清 flag 跳过。
    pendingTabRestore = false
    return
  }
  // self-emit echo:content 已与 view 里的这份 doc 一致,无需重建。
  // 不能在这里 cancelPendingEmit —— echo 回环若晚于下一笔编辑到达,会连那笔
  // 编辑的 pendingDoc 一起丢掉:view 已是新内容、content 永远停在旧值,
  // 大纲保留被删掉的标题且点击找不到 DOM。让 debounce 自己把更新后的 doc 回写。
  if (newVal === lastSelfEmitted && lastSelfEmittedDocId === documentStore.activeId) return
  // 外部 modelValue 变化(切文件 / fs:watch / CLI 打开):cancel pending debounce,
  // 防止旧 doc 的序列化结果在 150ms 后覆盖新内容。
  // 注意:若 loadContentInto 已同步解析并设置 pendingPmDoc,此处不能清掉刚建好的 rawBaseline;
  // 无 pendingPmDoc 的回退路径(如源码模式编辑后切回 / 大文档延迟解析)在下方 parseMarkdownForDoc* 内更新基线。
  cancelPendingEmit()
  const view = getView()
  if (!view) return

  // parseToken 在分支前 bump：无论大 / 小文档路径，只要 modelValue 变了就
  // 让此前的大文档异步链（双 rAF + Worker parse）失效，防止旧异步结果
  // 覆盖新内容（大文件 → 快速切小文件竞态根因）。
  const myToken = ++parseToken
  const activeDocId = documentStore.activeId

  // C1+C3: 大文档(> 2000 行)loading 遮罩 + Worker 异步 parse。
  // loadContentInto 已跳过同步 fromMarkdown(C3),pendingPmDoc 为 null →
  // fallback 走 parseMarkdownForDocAsync(newVal)。双 rAF 确保浏览器先 paint 遮罩:
  // 第一帧 Vue 更新 DOM 加遮罩;第二帧浏览器 paint 遮罩 → Worker parse(不阻塞)
  // 或同步降级(阻塞,但遮罩已可见)。
  const isLargeDoc = newVal.split('\n').length > 2000
  if (isLargeDoc) {
    docLoading.value = true
    emit('loading-change', true)
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    // rAF 期间可能已切到另一个 tab(modelValue 再变),token 失效 → 放弃。
    // 必须关 loading 遮罩：本次异步链放弃了，如果不重置，遮罩会永久卡住。
    // 后续触发的 modelValue watch 会重新设 loading=true 并接管加载。
    if (myToken !== parseToken) {
      docLoading.value = false
      emit('loading-change', false)
      return
    }
    // C0: 优先消费 pendingPmDoc(延迟期间 loadContentInto 可能已存入)。
    const pendingDoc = documentStore.consumePendingPmDoc() as PMNode | null
    const doc = pendingDoc ?? await parseMarkdownForDocAsync(newVal, schema as VeloSchema, activeDocId)
    // Worker 解析期间可能又切了 tab,token 失效 → 放弃（同上，必须关 loading）
    if (myToken !== parseToken) {
      docLoading.value = false
      emit('loading-change', false)
      return
    }
    const openFocus = decideOpenFocus(doc)
    // C1: 预设窄 viewport hint，让 decoration 插件只为首屏节点构建装饰，
    // 避免为整个大文档同步跑 shiki tokenization + 创建 header widget DOM。
    // updateState 后 rAF 调 refreshViewport 计算真实 viewport 触发重建。
    setInitialViewportHint({ from: 0, to: 5000 })
    const newState = EditorState.create({
      schema,
      doc,
      plugins: allPlugins,
      selection: openFocus.selection,
    })
    setInitialViewportHint(null) // 立即清除，防泄漏到后续 state 创建
    view.updateState(newState)
    docLoading.value = false
    emit('loading-change', false)
    resetScrollToTop()
    // view factory 的 rAF 只在首次 mount 时跑一次；文件切换走 updateState
    // 后需手动刷新 viewport，让 decoration 插件为真实可见区域重建装饰。
    requestAnimationFrame(() => refreshViewport(view))
    documentStore.captureActivePmState(view.state, 0)
    scheduleFoldRestore(view)
    await nextTick()
    if (mounted && openFocus.shouldFocus) {
      try { view.focus() } catch { /* 销毁期忽略 */ }
    }
    emitCursorPosition()
    emitHeadingContext()
    return
  }

  // 小文档:同步路径(无遮罩,无 Worker)
  // C0: 优先消费 loadContentInto 存入的 pendingPmDoc,跳过冗余 fromMarkdown。
  const pendingDoc = documentStore.consumePendingPmDoc() as PMNode | null
  const doc = pendingDoc ?? parseMarkdownForDoc(newVal, schema as VeloSchema, activeDocId)
  const openFocus = decideOpenFocus(doc)
  view.updateState(EditorState.create({
    schema,
    doc,
    plugins: allPlugins,
    selection: openFocus.selection,
  }))
  docLoading.value = false
  emit('loading-change', false)
  // 切换文档时把视口滚动位置归零 —— PM updateState 会尽量保留旧视口
  // 位置(尤其旧文档短、视口足以装下新文档时),即便 selection 已经在
  // doc 顶部,viewport 仍可能停在旧位置。
  // view.dom 自身不带 overflow(PM 的 .ProseMirror 只是 contentEditable),
  // 真实滚动容器是上层 overflow:auto 的 wrapper —— useProseMirror 的
  // resetScrollToTop() 沿祖先链 walk 找最近的可滚祖先并 scrollTop=0。
  resetScrollToTop()
  // 装载后立即缓存初始 PM state + scrollTop=0:文件装载走 view.updateState
  // 而非 dispatchTransaction,onSelectionChange 不跑 → pmState 为 undefined。
  // 切回时 peekActivePmStateForRestore 返回 null → 走重建 + resetScrollToTop,
  // 滚动位置丢失。这里在装载后立即缓存。
  documentStore.captureActivePmState(view.state, 0)
  // C2: 延迟折叠恢复到下一帧 —— view.updateState 已完成,单 rAF 即可
  scheduleFoldRestore(view)
  // 等同 tick 的 props 副作用跑完(典型:从只读 sample 切到新建文件时,
  // readOnly watch 在同一 tick 内把 view.editable 从 false 翻 true)。
  // 否则 view.focus() 在 editable=false 状态下调用,PM 拒键盘事件,
  // 用户感知"焦点没拉进编辑器"。
  await nextTick()
  // 打开文件:按 doc 形态决定是否抢焦点。
  // 决策见 editor/openFocus.ts —— 默认不抢焦点,避免屏幕顶部高亮(TOC / 首段)
  // 抢占用户注意力;唯一例外是整个文档只有一个空段落(典型:新建空白文档),
  // 这种情况下把 selection 移到末尾并 focus,免去用户点一下编辑器再打字的步骤。
  // (非空内容 + 尾空段不在此列 —— atEnd 会被打字机居中、视口跳末行)
  if (mounted && openFocus.shouldFocus) {
    try { view.focus() } catch { /* 销毁期忽略 */ }
  }
  emitCursorPosition()
emitHeadingContext()
})

const documentStore = useDocumentStore()

/**
 * C2: 延迟折叠恢复 —— 通过 rAF 把 initCollapsedKeys dispatch 推迟到下一帧,
 * 让编辑器先以未折叠状态渲染(paint),再在下一帧应用折叠。大文档下折叠区段
 * display:none 的 Decoration.node 构建开销可观,延后一帧可显著降低首屏 TTI。
 *
 * key→pos 翻译在 foldDecoration.apply 内部完成(经 initCollapsedKeys meta),
 * 复用 scanDoc 缓存 + 确保翻译用的是 view.updateState 后的正确 doc。
 *
 * @param delay onReady 路径传 true:大文档 useProseMirror 在 rAF 里才
 *   view.updateState 真实 doc,双 rAF 确保折叠恢复在真实 doc 就绪后执行。
 *   modelValue watch 路径传 false:view.updateState 已同步完成,单 rAF 足够。
 */
function scheduleFoldRestore(view: EditorView, delay = false) {
  if (pendingFoldRestoreRAF != null) cancelAnimationFrame(pendingFoldRestoreRAF)
  const path = documentStore.currentFilePath
  if (!path) return
  const keys = foldStore.getKeysFor(path)
  if (keys.length === 0) return
  const fire = () => {
    pendingFoldRestoreRAF = null
    if (view.isDestroyed) return
    view.dispatch(view.state.tr.setMeta(foldKey, { initCollapsedKeys: keys }))
  }
  if (delay) {
    pendingFoldRestoreRAF = requestAnimationFrame(() => {
      if (view.isDestroyed) return
      pendingFoldRestoreRAF = requestAnimationFrame(fire)
    })
  } else {
    pendingFoldRestoreRAF = requestAnimationFrame(fire)
  }
}

// 切标签:恢复该标签缓存的 PM state(保 undo 历史 / 光标),而非 modelValue watch 的重建路径。
// flush:'sync' 确保 tabSwitchToken 自增后立即恢复,先于 modelValue(pre-flush)watch 跑;
// 后者看到 pendingTabRestore=true 跳过重建。
//
// 滚动位置保留:PM 不像 CM6 有 viewportChanged 信号,滚动不产生 transaction →
// onSelectionChange 不跑 → store 里的 scrollTop 停在上次选区变更时的值。
// 解法:在此 watch(同步)里,restore 新标签**之前**先把旧标签的 view.state +
// scrollTop 写回 store。此时 activeId 已指向新标签,但 view 仍持有旧标签的
// EditorState、滚动容器仍是旧标签的位置 —— 原子保存,无 rAF 竞态。
watch(() => documentStore.tabSwitchToken, () => {
  if (!mounted) return
  const view = getView()
  if (!view) return
  // debounce 未到期就切标签:先把旧标签的编辑按 id 回写。否则随后 modelValue
  // watch 会 cancel 掉 pending emit,旧标签 content 永远停在删除前 —— 大纲留着
  // 已删标题、切回时缓存的 pmState 与 content 对不上。
  flushPendingEmit()
  // echo 哨兵是全局单例,跨标签失效:不清会在切回旧标签时把外部替换误判成 echo。
  lastSelfEmitted = null
  lastSelfEmittedDocId = null
  // 同步捕获即将离开的标签的 state + 滚动位
  if (prevActiveId && prevActiveId !== documentStore.activeId) {
    const scroller = findScrollAncestor(view.dom)
    const scrollTop = scroller ? scroller.scrollTop : 0
    documentStore.capturePmStateForDoc(prevActiveId, view.state, scrollTop)
  }
  const cached = documentStore.peekActivePmStateForRestore()
  prevActiveId = documentStore.activeId // 无论 cache 命中与否都更新
  if (!cached) return // 无缓存 / 内容已外部改 → 走 modelValue watch 重建
  pendingTabRestore = true
  view.updateState(cached.state as EditorState)
  if (cached.scrollTop != null) restoreScrollTop(cached.scrollTop)
}, { flush: 'sync' })

// 用户明确意图切换文件(目前只 newDoc 走这条)的独立 hint 通道。
// 解决"content 已是 '' 时再点 Ctrl+N,Vue modelValue watch 不触发"的死锁——
// focusRequestToken 在 stores/document.ts 的 newDoc() 内 ++,
// 任一 Vue watch 触发(token watch 独立于 modelValue watch)。
watch(() => useDocumentStore().focusRequestToken, async (n, prev) => {
  // 初始化那一次:prev === undefined,跳过(初始 focus 走 mount 路径,不在这里管)
  if (prev === undefined) return
  if (n === prev) return
  if (!mounted) return
  // 等 modelValue watch(同 tick 内 dispatch)+ readOnly watch + 其它 props 翻转完成
  await nextTick()
  const view = getView()
  if (!view) return
  try { view.focus() } catch { /* 销毁期忽略 */ }
})

// useProseMirror 返回的 containerRef 直接绑到 template ref。TS 看不到
// template ref 的隐式 binding 会误报未使用变量,这里通过 defineExpose
// 把它暴露出去 —— TS 看到暴露对象消费过 ref 就不再报。
const { containerRef, getView, setReadOnly, resetScrollToTop, restoreScrollTop } = useProseMirror({
  schema: schema as VeloSchema,
  initialDoc: props.modelValue,
  fromMarkdown: (md, s) => {
    // C0: useProseMirror onMounted / rAF 回调中优先消费 pendingPmDoc,
    //     跳过冗余 fromMarkdown(初始装载路径,loadContentInto 已建立 rawBaseline)。
    const pending = documentStore.consumePendingPmDoc() as PMNode | null
    if (pending) return pending
    const docId = documentStore.activeId
    if (!docId) return fromMarkdown(md, s as VeloSchema)
    // C1: 大文档走 Worker 异步 parse,小文档走同步;均同时建立原文切片基线
    if (md.split('\n').length > 2000) {
      return parseMarkdownForDocAsync(md, s as VeloSchema, docId)
    }
    return parseMarkdownForDoc(md, s as VeloSchema, docId)
  },
  plugins: allPlugins,
  editable: !props.readOnly,
  onChange: (doc) => {
    // debounce toMarkdown:存储最新 doc,延迟序列化。
    // 连续打字期间 cancel 旧 timer 重设,停顿 DEBOUNCE_MS 后才执行 toMarkdown。
    // 注意:cancelPendingEmit 必须在 pendingDoc 赋值之前调,它会清 pendingDoc=null。
    cancelPendingEmit()
    pendingDoc = doc
    pendingDocId = documentStore.activeId
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      const d = pendingDoc
      const docId = pendingDocId ?? documentStore.activeId
      pendingDoc = null
      pendingDocId = null
      if (d) commitDoc(d, docId)
    }, DEBOUNCE_MS)
    // state 缓存走 onSelectionChange(它覆盖 docChanged + selectionSet,更全)
  },
onSelectionChange: (view) => {
emitCursorPosition()
emitHeadingContext()
    // Step 3: 选区变化(含光标移动)也缓存,切回时恢复光标位 —— 不只编辑才记
    const scroller = (findScrollAncestor(view.dom) ?? view.dom)
    documentStore.captureActivePmState(view.state, scroller.scrollTop)
  },
onReady: () => {
mounted = true
prevActiveId = documentStore.activeId
emitCursorPosition()
emitHeadingContext()
    const view = getView()
    if (view) {
      registerTableEditorView(view)
      registerTableSizePickerTrigger(openTableSizePickerAtCursor)
      // 首挂时也缓存初始 PM state,覆盖「组件首挂 + modelValue watch 不 fire」的场景
      documentStore.captureActivePmState(view.state, 0)
      // C2: 首挂折叠恢复 —— delay=true(双 rAF)应对大文档 useProseMirror rAF 异步加载真实 doc
      scheduleFoldRestore(view, true)
    }
    // C3: 大文档冷启动 —— useProseMirror 在双 rAF 后才 fromMarkdown + view.updateState,
    // 期间显示 loading 遮罩,onLargeDocReady 回调关闭
    if (props.modelValue.split('\n').length > 2000) {
      docLoading.value = true
      emit('loading-change', true)
    }
  },
onLargeDocReady: () => {
docLoading.value = false
  emit('loading-change', false)
  },
})

// 动态切换只读:首次 mount 时 editable 已由 useProseMirror 的初值覆盖,此 watch
// 只管"挂载后 readOnly 翻转"(示例文档 → 切回普通文档)。卸载后 setReadOnly
// 内部 view 为 null 自动 no-op,无需判 unmounted。
watch(() => props.readOnly, (readOnly) => {
  setReadOnly(readOnly)
})

// 专注模式 toggle → 同步模块级镜像(切文件重建 state 时 init 读它)+ dispatch setMeta
// 让当前 view 立即生效。首挂时模块级镜像已在 setup 顶层设过(props 初值),
// state.init 读它拿到正确初值;本 watch 只管"用户后续改"。
setFocusModeEnabled(props.focusMode)
watch(() => props.focusMode, (enabled) => {
  setFocusModeEnabled(enabled)
  const view = getView()
  if (!view || view.isDestroyed) return
  view.dispatch(view.state.tr.setMeta(focusModeKey, { enabled }))
})

// 打字机模式 toggle → 同 focusMode 同款范式(模块级镜像 + setMeta)。
// 居中由 plugin 的 view.update() 在 justEnabled / sel/doc 变化时做,watch 不显式调。
setTypewriterModeEnabled(props.typewriterMode)
watch(() => props.typewriterMode, (enabled) => {
  setTypewriterModeEnabled(enabled)
  const view = getView()
  if (!view || view.isDestroyed) return
  view.dispatch(view.state.tr.setMeta(typewriterModeKey, { enabled }))
})

// 语言热切换:派发空事务通知所有 Decoration 插件原地重建本地化文案(不销毁 view、不丢撤销栈)。
watch(currentLocale, () => {
  const view = getView()
  if (!view || view.isDestroyed) return
  view.dispatch(view.state.tr.setMeta(LOCALE_CHANGED_META, true))
})

function focusEditor() {
  const view = getView()
  if (view && !view.hasFocus()) view.focus()
}

defineExpose({ focusEditor, getEditorView: getView, containerRef })

// 编辑器内右键菜单(表格 / mermaid / 图片 / 常规正文)与 Mod-t 尺寸选择器:
// 点击外部、Escape、滚动时关闭。所有浮层互斥,共用一份 document listener 即可。
const tableMenuRef = ref<InstanceType<typeof TableContextMenu> | null>(null)
const mermaidMenuRef = ref<InstanceType<typeof MermaidContextMenu> | null>(null)
const imageMenuRef = ref<InstanceType<typeof ImageContextMenu> | null>(null)
const editorMenuRef = ref<InstanceType<typeof EditorContextMenu> | null>(null)
const tablePickerRef = ref<InstanceType<typeof TableSizePicker> | null>(null)
const slashMenuRef = ref<InstanceType<typeof SlashCommandMenu> | null>(null)
useContextMenu({
  isOpen: () =>
    showTableMenu.value
    || showMermaidMenu.value
    || showImageMenu.value
    || showEditorMenu.value
    || showTablePicker.value
    || slashState.value.active,
  getMenuEl: () => [
    tableMenuRef.value?.rootEl,
    mermaidMenuRef.value?.rootEl,
    imageMenuRef.value?.rootEl,
    editorMenuRef.value?.rootEl,
    editorMenuRef.value?.submenuEl,
    tablePickerRef.value?.rootEl,
    slashMenuRef.value?.rootEl,
  ],
  close: () => {
    const wasPicker = showTablePicker.value
    closeAllEditorMenus()
    if (wasPicker) focusEditor()
  },
})

// 滚动/滚轮时关闭菜单(避免菜单与节点脱节)
function closeEditorMenusOnScroll() {
  closeAllEditorMenus()
}
onMounted(() => {
  // 监听编辑器根容器的 wheel/scroll 事件,滚动时关闭菜单
  const el = containerRef.value
  if (el) {
    el.addEventListener('wheel', closeEditorMenusOnScroll, { passive: true })
    el.addEventListener('scroll', closeEditorMenusOnScroll, { passive: true })
  }
})
onBeforeUnmount(() => {
  // flush pending toMarkdown:防止最后一次编辑丢失
  flushPendingEmit()
  cancelPendingEmit()
  if (pendingFoldRestoreRAF != null) cancelAnimationFrame(pendingFoldRestoreRAF)
  const el = containerRef.value
  if (el) {
    el.removeEventListener('wheel', closeEditorMenusOnScroll)
    el.removeEventListener('scroll', closeEditorMenusOnScroll)
  }
  unregisterTableEditorView()
  // useProseMirror 内部已 destroy
})
</script>

<template>
  <!-- 挂载容器:ref 拿给 useProseMirror 内部 EditorView 挂 contentDOM 用 -->
  <div ref="containerRef" class="velo-editor-mount h-full w-full" />
  <TableContextMenu
    v-if="showTableMenu"
    ref="tableMenuRef"
    :x="tableMenuX"
    :y="tableMenuY"
    :hide-delete-row="tableMenuInHeader && !tableMenuIsCellSelection"
    :hide-move-row="tableMenuHideMoveRow"
    :hide-move-column="tableMenuHideMoveColumn"
    :has-manual-widths="tableMenuHasManualWidths"
    @action="onTableMenuAction"
    @close="showTableMenu = false"
  />
  <MermaidContextMenu
    v-if="showMermaidMenu && mermaidMenuCtx"
    ref="mermaidMenuRef"
    :x="mermaidMenuCtx.x"
    :y="mermaidMenuCtx.y"
    :is-editing="mermaidMenuCtx.isEditing"
    :editable="mermaidMenuCtx.editable"
    @action="onMermaidMenuAction"
    @close="showMermaidMenu = false"
  />
  <ImageContextMenu
    v-if="showImageMenu && imageMenuCtx"
    ref="imageMenuRef"
    :x="imageMenuCtx.x"
    :y="imageMenuCtx.y"
    :editable="imageMenuCtx.editable"
    :has-abs-path="imageMenuCtx.absPath !== null"
    :is-tauri="isTauri()"
    @action="onImageMenuAction"
    @close="showImageMenu = false"
  />
  <EditorContextMenu
    v-if="showEditorMenu && editorMenuCtx"
    ref="editorMenuRef"
    :x="editorMenuCtx.x"
    :y="editorMenuCtx.y"
    :editable="editorMenuCtx.editable"
    :has-selection="editorMenuCtx.hasSelection"
    :can-insert-table="editorMenuCtx.canInsertTable"
    @action="onEditorMenuAction"
    @insert-table="onInsertTableWithSize"
    @close="showEditorMenu = false"
  />
  <TableSizePicker
    v-if="showTablePicker"
    ref="tablePickerRef"
    :x="tablePickerX"
    :y="tablePickerY"
    @select="onInsertTableWithSize"
    @close="onCloseTablePicker"
  />
  <SlashCommandMenu
    v-if="slashState.active"
    ref="slashMenuRef"
    :x="slashState.x"
    :y="slashState.y"
    :anchor-top="slashState.anchorTop"
    :items="slashState.items"
    :highlight-index="slashState.highlightIndex"
    @select="onSlashSelect"
    @hover="onSlashHover"
  />
</template>
