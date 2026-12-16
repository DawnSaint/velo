<script setup lang="ts">
// 源代码模式 —— CodeMirror 6 编辑器 + shiki 高亮 + 行号。
//
// 从 pre+textarea overlay 换成 CM6。软换行 + 行号让 overlay 必须手搓
// 像素测量层(textarea 拿不到第 N 行折到哪个像素 Y),CM6 的 lineNumbers 免费
// 覆盖。shiki 高亮走 shikiCmPlugin(ViewPlugin → Decoration.mark),与 WYSIWYG
// 的 CodeHighlightWidget 同形(token hex 写局部 CSS 变量 --shiki-light/dark)。
//
// 保留旧版行为:Tab 插 2 空格、Esc 退出源码模式、外部 modelValue 同步、
// documentStore.content 唯一数据源、自动保存/草稿/fs:watch 透明穿透。
//
// 主题镜像 + ensureTheme 串行 + 不全黑:机制等价于旧版(见 shikiCmPlugin.ts
// 文件头),dispatch target 从 Vue ref 改 CM6 state effect(setShikiTheme)。

import { ref, watch, onMounted, onBeforeUnmount, shallowRef } from 'vue'
import { useDocumentStore } from '@/stores/document'
import { useEditorStore } from '@/stores/editor'
import { useShortcutsStore } from '@/stores/shortcuts'
import { EditorView, keymap, lineNumbers, drawSelection, highlightSpecialChars, highlightActiveLine, highlightActiveLineGutter, Decoration, type DecorationSet } from '@codemirror/view'
import { Compartment, EditorState, EditorSelection, StateEffect, StateField, type Range } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import {
  ensureTheme,
  ensureMarkdownGrammar,
} from '@/lib/codeHighlight/codeBlockLangs'
import {
  shikiExtensions,
  setShikiTheme,
} from '@/components/editor/shikiCmPlugin'
import { cmMarkdownFoldExtensions, cmFoldLocaleEffect } from '@/components/editor/cmMarkdownFold'
import { currentLocale } from '@/i18n'
import { buildCmMarkdownKeymap } from '@/components/editor/cmMarkdownCommands'
import FindReplace from '@/components/editor/findreplace/FindReplace.vue'
import ScrollEdgeFade from '@/components/editor/ScrollEdgeFade.vue'
import { computeEditorScrollMargins } from '@/components/editor/scrollMargins'
import { useScrollEdgeFade } from '@/composables/useScrollEdgeFade'
import { createCmBackend } from '@/components/editor/findreplace/cmBackend'
import { cmFindHighlightField } from '@/components/editor/findreplace/cmFindHighlight'
import { cmLineHighlightField, cmLineHighlightDeco } from '@/components/editor/findreplace/cmLineHighlight'
import { handleTreePathDrop, pickImageFile, escapeMdAlt, escapeMdUrl, parseAssetImageMime } from '@/components/editor/treeDrop'
import { saveImageAsset } from '@/utils/imageStorage'
import type { CursorPosition } from '@/utils/editorCursor'
import { headingChainFromMarkdown, type HeadingBreadcrumb } from '@/utils/breadcrumbs'
import { attachVeloScroll, detachVeloScroll } from '@/directives/veloScroll'
import { measureSync } from '@/utils/perf'
import { cmDocChangeExtension } from '@/components/editor/findreplace/cmDocChange'
import TableSizePicker from '@/components/editor/TableSizePicker.vue'
import { buildMarkdownTable } from '@/components/editor/tableInsert'
import { useContextMenu } from '@/composables/useContextMenu'

const props = withDefaults(defineProps<{
  modelValue?: string
  darkMode?: boolean
  /** 字号(px 字符串,如 '16px')。注入 --md-font-size,跟随设置面板的字号。 */
  fontSize?: string
  /** 查找面板开关。v-model:find-open 双绑,App.vue 持有(与 ProseMirrorEditor 对仗)。 */
  findOpen?: boolean
  /** 只读模式：禁用编辑器输入。 */
  readOnly?: boolean
  /** 专注模式：当前段落外内容降透明度。 */
  focusMode?: boolean
  /** 打字机模式：光标锁定在视口中线（文档在光标下滚动）。 */
  typewriterMode?: boolean
}>(), {
  modelValue: '',
  darkMode: false,
  fontSize: '14px',
  findOpen: false,
  readOnly: false,
  focusMode: false,
  typewriterMode: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** v-model:find-open 的 update 端。FindReplace 关闭时触发,父级翻成 false。 */
  'update:findOpen': [open: boolean]
  'cursor-position-change': [position: CursorPosition]
  'heading-context-change': [chain: HeadingBreadcrumb[]]
  /** FindReplace 内按 Ctrl+Shift:F → 切全局搜索,App.vue 关本面板 + 开侧栏 search tab */
  'open-global-search': []
}>()

const documentStore = useDocumentStore()
const editorStore = useEditorStore()
const shortcutsStore = useShortcutsStore()

const hostRef = ref<HTMLDivElement | null>(null)
const viewRef = shallowRef<EditorView | null>(null)
const scrollElRef = shallowRef<HTMLElement | null>(null)
const contentElRef = shallowRef<HTMLElement | null>(null)
const { canScrollUp, canScrollDown } = useScrollEdgeFade(scrollElRef, contentElRef)

// ============================================================
//  主题镜像 —— 初值取自 store(App.vue codeBlockReady 已 ensure 过 bootstrap
//  主题,等价于已装)。watch 只管"用户在 settings 面板后续改"。
// ============================================================
const lightTheme = ref(editorStore.codeLightTheme)
const darkTheme = ref(editorStore.codeDarkTheme)

// shiki extensions 初值用本地镜像;后续主题切换走 setShikiTheme effect。
// 空字符串(NO_THEME)直接透传,shikiCmPlugin build 时据此跳过渲染。
const shikiExts = shikiExtensions({
  lightTheme: lightTheme.value,
  darkTheme: darkTheme.value,
})

// echo 哨兵:自身 emit 的回写不要再当外部 modelValue 处理(对照 documentStore
// 的 lastSelfEmitted 语义)。CM6 docChanged 时记下本次发出去的串,外部 watch
// 拿到 modelValue 若等于它,跳过同步。
let lastSelfEmitted: string | null = null
// 切标签恢复期间(tabSwitchToken watch 调 view.setState(cachedState) 后)置 true,
// 让同 tick 的 modelValue watch 跳过全量替换 dispatch —— 否则缓存恢复的 undo
// 历史被一次全量 tr 污染(undo 会跨标签回退)。
let pendingTabRestore = false
// 跟踪上一个活动标签 id,切标签时据此把旧标签的 CM6 state + scrollTop
// 同步写回 store(flush:'sync' watch 里,view 仍持有旧标签的 state)。
let prevActiveId = ''

// ---- 回写 debounce(对齐 EditorInner.vue 的 150ms 语义)----
// 源码模式本身不需要序列化,但 content 是唯一数据源:每次按键同步回写会让
// 状态栏统计(全文 5 次扫描)/ 大纲 parseHeadings / autoSave / 草稿 / props
// 回传整条 Vue 链路跟着抖。连续打字期间只排 timer,不物化整篇 doc ——
// flush 时才取一次 doc.toString(),顺带重算面包屑标题链。
// - 切标签 / 卸载 / 切模式前 flush,防止最后一次编辑丢失
// - 外部 modelValue 变化 cancel,防止旧串覆盖新文档
// - pendingContentDocId 记录发出编辑的标签,flush 时按 id 写,不串标签
let contentTimer: ReturnType<typeof setTimeout> | null = null
let pendingContentDocId: string | null = null
const CONTENT_DEBOUNCE_MS = 150

function cancelPendingContent(): void {
  if (contentTimer !== null) {
    clearTimeout(contentTimer)
    contentTimer = null
  }
  pendingContentDocId = null
}

function flushPendingContent(): void {
  if (contentTimer === null) return
  clearTimeout(contentTimer)
  contentTimer = null
  const view = viewRef.value
  const docId = pendingContentDocId ?? documentStore.activeId
  pendingContentDocId = null
  if (!view) return
  const next = view.state.doc.toString()
  if (docId === documentStore.activeId) {
    lastSelfEmitted = next
    emit('update:modelValue', next)
    emitHeadingContext(view, next)
  }
  else {
    documentStore.setContentForDoc(docId, next)
  }
}

function scheduleContentEmit(): void {
  cancelPendingContent()
  pendingContentDocId = documentStore.activeId
  contentTimer = setTimeout(flushPendingContent, CONTENT_DEBOUNCE_MS)
}

// 打字机模式开关镜像(组件级,不进 CM6 state —— typewriter 无 decoration,
// updateListener 闭包读这个布尔即可,无需 focusMode 那种 StateField)。
// v-if 重挂时从 props 初值起;运行时翻转走下方 watch。
let cmTypewriterEnabled = props.typewriterMode

function emitCursorPosition(view: EditorView) {
  const head = view.state.selection.main.head
  const line = view.state.doc.lineAt(head)
  emit('cursor-position-change', {
    line: line.number,
    column: head - line.from + 1,
  })
}

function emitHeadingContext(view: EditorView, content?: string) {
  const head = view.state.selection.main.head
  const line = view.state.doc.lineAt(head)
  emit('heading-context-change', headingChainFromMarkdown(content ?? view.state.doc.toString(), line.number))
}

/** 把光标所在行滚到 scrollDOM(cm-scroller)垂直中线 —— 镜像 PM 侧
 *  typewriterMode.centerCursor 的数学。直接 scrollBy 不 dispatch → 无重入循环。
 *
 *  **不在 updateListener 里同步调**:CM6 的 updateListener 跑在 CM6 更新周期内,
 *  CM6 自身对带 scrollIntoView 的 transaction 的滚动处理在此之后跑,会覆盖我们的
 *  scrollBy → 光标被顶到边缘 / 消失。同 PM 侧,defer 到 requestAnimationFrame:
 *  在 CM6 整个 update 之后、paint 之前跑,scrollBy 是最终结果。 */
function centerCursorCm(view: EditorView): void {
  const scroller = view.scrollDOM
  const coords = view.coordsAtPos(view.state.selection.main.head)
  if (!coords) return
  const scrollerRect = scroller.getBoundingClientRect()
  const cursorCenter = (coords.top + coords.bottom) / 2
  const containerCenter = scrollerRect.top + scroller.clientHeight / 2
  const delta = cursorCenter - containerCenter
  if (Math.abs(delta) > 4) scroller.scrollBy({ top: delta })
}

// 同帧多次更新只排一个 rAF;回调里读最新 view + flag 一次性居中。null = 无 pending。
let cmRafId: number | null = null
function scheduleCenterCm(view: EditorView): void {
  if (cmRafId !== null) return
  cmRafId = requestAnimationFrame(() => {
    cmRafId = null
    if (cmTypewriterEnabled) centerCursorCm(view)
  })
}

// ============================================================
//  Tab → 插 2 空格(保留旧 textarea 行为),覆盖 indentWithTab
// ============================================================
const tabKeymap = keymap.of([{
  key: 'Tab',
  preventDefault: true,
  run(view: EditorView): boolean {
    const { from, to } = view.state.selection.main
    // 有选区时不插空格,返回 false 让 indentWithTab 接管;无选区插 2 空格
    if (from !== to) return false
    view.dispatch(view.state.changeByRange((range) => {
      const insert = '  '
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      }
    }))
    return true
  },
}])

// Escape → 退出源码模式(保留旧 textarea 行为)
const escKeymap = keymap.of([{
  key: 'Escape',
  preventDefault: true,
  run(): boolean {
    documentStore.toggleSourceMode()
    return true
  },
}])

// ============================================================
//  Mod-t → 打开表格尺寸选择器，插入标准 GFM 表格文本
// ============================================================
const showTablePicker = ref(false)
const tablePickerX = ref(0)
const tablePickerY = ref(0)
const tablePickerRef = ref<InstanceType<typeof TableSizePicker> | null>(null)

function openTablePickerFromCm(view: EditorView): boolean {
  if (props.readOnly) return false
  const coords = view.coordsAtPos(view.state.selection.main.head)
  if (coords) {
    tablePickerX.value = coords.left
    tablePickerY.value = coords.bottom + 4
  }
  else {
    const rect = view.dom.getBoundingClientRect()
    tablePickerX.value = rect.left + 24
    tablePickerY.value = rect.top + 24
  }
  showTablePicker.value = true
  return true
}

function closeTablePicker() {
  showTablePicker.value = false
  viewRef.value?.focus()
}

function onInsertMarkdownTable(rows: number, cols: number) {
  showTablePicker.value = false
  const view = viewRef.value
  if (!view || props.readOnly) return

  const { from, to } = view.state.selection.main
  const doc = view.state.doc
  const startLine = doc.lineAt(from)
  const endLine = doc.lineAt(to)

  const beforeOnLine = doc.sliceString(startLine.from, from)
  let prefix = ''
  if (beforeOnLine.trim().length > 0) {
    prefix = '\n\n'
  }
  else if (startLine.number > 1 && doc.line(startLine.number - 1).text.trim().length > 0) {
    prefix = '\n'
  }

  const afterOnLine = doc.sliceString(to, endLine.to)
  let suffix = ''
  if (afterOnLine.trim().length > 0) {
    suffix = '\n\n'
  }
  else if (endLine.number < doc.lines && doc.line(endLine.number + 1).text.trim().length > 0) {
    suffix = '\n'
  }

  const { markdown, firstCellOffset } = buildMarkdownTable(rows, cols)
  const insert = `${prefix}${markdown}${suffix}`
  const cursorPos = from + prefix.length + firstCellOffset

  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(cursorPos),
    scrollIntoView: true,
  })
  view.focus()
}

useContextMenu({
  isOpen: () => showTablePicker.value,
  getMenuEl: () => tablePickerRef.value?.rootEl ?? null,
  close: () => {
    closeTablePicker()
  },
})

/**
 * OS 拖入的 image/* File → 落盘 → 在光标处插 ![](src) markdown 文本。
 * 与富文本 imageUploadPlugin 对仗:落盘走同一 saveImageAsset(去重 + resolveImagePath),
 * 区别仅在"插什么"——源码模式插 markdown 文本,富文本插 image 节点。
 */
async function insertImageFromOsFile(view: EditorView, file: File): Promise<void> {
  try {
    const result = await saveImageAsset({
      currentFilePath: documentStore.currentFilePath,
      file,
    })
    const md = `![${escapeMdAlt(file.name)}](${escapeMdUrl(result.srcForMarkdown)})\n`
    view.dispatch(view.state.changeByRange((range) => ({
      changes: { from: range.from, to: range.to, insert: md },
      range: EditorSelection.cursor(range.from + md.length),
    })))
  }
  catch (e) {
    console.error('源码模式拖入图片落盘失败', e)
  }
}

// 源代码模式的 drop / paste 处理(对齐 Typora 源码模式设计 + v0.5.1 文件树拖入)。
//
// drop 分流(返回 true = 已接管,CM6 不再处理;false = 放行给 CM6):
//   1. 文件树拖入(application/x-velo-tree-path):
//        - .md → confirmDiscardIfDirty + openPath(与富文本同路径)
//        - 图片 → saveImageAssetFromPath 落盘 → 在光标处插 ![](src) markdown 文本
//      镜像富文本行为(imageUploadPlugin),保证两模式一致。
//   2. OS 文件型 drop(Files):preventDefault 避免 webview(dragDropEnabled:false
//      下拿到原生 drag 事件)把文件当"打开"导航掉、整页跳走。
//      v0.5.1 起同样插图(不再像 v0.4.6 那样全吞),与"镜像富文本"一致。
//   3. 其它(纯文本 drop):放行给 CM6 默认处理(返回 false)。
//
// paste:image/* paste 吞掉 —— CM6 默认 paste 不处理 File,但浏览器可能把图片
// 当 HTML <img data:...> 塞进来产生垃圾文本。源码模式 paste 无"文件树路径"概念,
// 仍保持吞图。非图片纯文本 paste 放行。
const forbidFileDropPaste = EditorView.domEventHandlers({
  drop(event: DragEvent) {
    const dt = event.dataTransfer

    // 资产面板拖入:图片已在磁盘上 / 是外链 URL,直接插 ![](src) markdown 文本,不落盘。
    const assetData = parseAssetImageMime(dt)
    if (assetData) {
      event.preventDefault()
      const view = viewRef.value
      if (!view) return true
      const md = `![${escapeMdAlt(assetData.alt)}](${escapeMdUrl(assetData.src)})\n`
      view.dispatch(view.state.changeByRange((range) => ({
        changes: { from: range.from, to: range.to, insert: md },
        range: EditorSelection.cursor(range.from + md.length),
      })))
      return true
    }

    // 文件树拖入优先接管
    if (dt?.types && Array.from(dt.types).includes('application/x-velo-tree-path')) {
      const view = viewRef.value
      // 不 await:domEventHandlers 要求同步返回;落盘/打开异步进行。
      // preventDefault 由 handleTreePathDrop 内部完成,在此已确保接管。
      event.preventDefault()
      void handleTreePathDrop(event, (result, alt, capturedCurrentFilePath) => {
        if (!view) return
        // race 守卫:落盘期间用户切了文档 → 相对路径已不再对应,跳过(避免插错路径).
        if (documentStore.currentFilePath !== capturedCurrentFilePath) return
        const md = `![${escapeMdAlt(alt)}](${escapeMdUrl(result.srcForMarkdown)})\n`
        // 在主选区处插入 markdown 图片语法,并把光标移到插入文本末尾
        view.dispatch(view.state.changeByRange((range) => ({
          changes: { from: range.from, to: range.to, insert: md },
          range: EditorSelection.cursor(range.from + md.length),
        })))
      })
      return true
    }

    // OS 文件型 drop:preventDefault 防 webview 导航;图片也走落盘插图
    const isFileDrop = dt?.types && Array.from(dt.types).includes('Files')
    if (!isFileDrop) return false
    event.preventDefault()
    const view = viewRef.value
    if (view && dt) {
      const file = pickImageFile(dt.files)
      if (file) {
        void insertImageFromOsFile(view, file)
        return true
      }
    }
    return true  // 非图片文件:阻止默认(浏览器会打开),但不插图
  },
  paste(event: ClipboardEvent) {
    const files = event.clipboardData?.files
    if (!files || files.length === 0) return false
    for (let i = 0; i < files.length; i++) {
      if (files[i]?.type.startsWith('image/')) {
        event.preventDefault()
        return true
      }
    }
    return false
  },
})

// ============================================================
//  只读模式：EditorView.editable(内置 facet) + Compartment 动态切换。
//  比手搓 readOnlyKeymap 更可靠 —— CM6 内部会在 editable=false 时拦截
//  几乎所有 doc-changing dispatch(键入 / 粘贴 / 拖入)。
// ============================================================

const editableCompartment = new Compartment()
const markdownKeymapCompartment = new Compartment()

function currentCmMarkdownKeymap() {
  return buildCmMarkdownKeymap(
    (id) => shortcutsStore.getBindings(id),
    (view) => openTablePickerFromCm(view),
  )
}

// ============================================================
//  专注模式 CM6 StateField —— 镜像 PM 侧 focusModePlugin
//  开启时,光标所在"段落"(空行分隔的连续行块)保持全不透明,前后内容
//  走 mark decoration 降透明度。enabled 由 setCmFocusMode effect 翻转,
//  activeFrom/activeTo 随 selection / doc 变化重算。
// ============================================================

interface CmFocusModeValue {
  enabled: boolean
  activeFrom: number
  activeTo: number
}

const setCmFocusMode = StateEffect.define<boolean>()

/** 算光标所在段落(空行分隔)范围。 */
function computeActiveParagraph(state: EditorState): { from: number, to: number } {
  const doc = state.doc
  const head = state.selection.main.head
  const curLine = doc.lineAt(head)
  let startLine = curLine.number
  while (startLine > 1) {
    if (doc.line(startLine - 1).text.trim() === '') break
    startLine--
  }
  let endLine = curLine.number
  while (endLine < doc.lines) {
    if (doc.line(endLine + 1).text.trim() === '') break
    endLine++
  }
  return { from: doc.line(startLine).from, to: doc.line(endLine).to }
}

const cmFocusModeField = StateField.define<CmFocusModeValue>({
  create(state) {
    const r = computeActiveParagraph(state)
    return { enabled: false, activeFrom: r.from, activeTo: r.to }
  },
  update(value, tr) {
    let enabled = value.enabled
    for (const e of tr.effects) {
      if (e.is(setCmFocusMode)) enabled = e.value
    }
    if (tr.docChanged || tr.selection) {
      const r = computeActiveParagraph(tr.state)
      return { enabled, activeFrom: r.from, activeTo: r.to }
    }
    if (enabled !== value.enabled) return { ...value, enabled }
    return value
  },
  provide: (f) => EditorView.decorations.from(f, (val): DecorationSet => {
    if (!val.enabled) return Decoration.none
    const decos: Range<Decoration>[] = []
    if (val.activeFrom > 0) {
      decos.push(Decoration.mark({ class: 'velo-cm-focus-dim' }).range(0, val.activeFrom))
    }
    return Decoration.set(decos, true)
  }),
})

// 第二段 mark(activeTo→docEnd) 需要 doc.length,provide 的 fn 只有 field value。
// 用 EditorView.decorations.of 额外补一段 —— CM6 合并多个 decoration source。
const cmFocusModeTailDeco = EditorView.decorations.of((view): DecorationSet => {
  const val = view.state.field(cmFocusModeField, false)
  if (!val?.enabled) return Decoration.none
  const docLen = view.state.doc.length
  if (val.activeTo >= docLen) return Decoration.none
  return Decoration.set([
    Decoration.mark({ class: 'velo-cm-focus-dim' }).range(val.activeTo, docLen),
  ], true)
})

// 有非空选区时在 .cm-editor 上挂标记类,CSS 隐藏 .cm-activeLine 底色,
// 避免拖选多行时末尾光标所在行仍拖着一条灰色底条显得杂乱。
const hideActiveLineOnSelection = EditorView.editorAttributes.compute(['selection'], (state): Record<string, string> =>
  state.selection.ranges.some(r => !r.empty) ? { class: 'velo-cm-selecting' } : {},
)

// ============================================================
//  mount CM6
// ============================================================
function createView(): EditorView {
  const state = EditorState.create({
    doc: props.modelValue,
    extensions: [
      lineNumbers(),
      cmMarkdownFoldExtensions(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      hideActiveLineOnSelection,
      EditorView.lineWrapping,
      EditorView.scrollMargins.of((view) => computeEditorScrollMargins(view.scrollDOM.clientHeight)),
      drawSelection(),
      highlightSpecialChars(),
      history(),
      tabKeymap,
      escKeymap,
      markdownKeymapCompartment.of(currentCmMarkdownKeymap()),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      forbidFileDropPaste,
      shikiExts,
      // 查找替换高亮 StateField(与 PM 侧 findHighlight 对仗,FindReplace 经
      // CM6 后端 dispatch cmFindHighlightEffect 驱动)。必须装在 state 里,
      // 后端 setHighlight 才有 effect 接收方。
      cmFindHighlightField,
      // : 行号模式行高亮(App.vue dispatch cmLineHighlightEffect 驱动)
      cmLineHighlightField,
      cmLineHighlightDeco,
      // 专注模式:光标所在段落外内容降透明度
      cmFocusModeField,
      cmFocusModeTailDeco,
      // 只读 facet:editable=false 时 CM6 内部拦截所有 doc-changing dispatch
      editableCompartment.of(EditorView.editable.of(!props.readOnly)),
      // 查找面板打开期间订阅 doc 变化 → 重算 matches(带 debounce,见 cmDocChange.ts)
      cmDocChangeExtension,
      // docChanged → 延迟回写 content;doc/selection 变化 → 上报光标位置
      EditorView.updateListener.of((u) => {
        measureSync('source-input', () => {
          // 输入同步路径只排 timer,不物化整篇 doc、不跑 shiki
          if (u.docChanged) scheduleContentEmit()
          if (u.docChanged || u.selectionSet) {
            emitCursorPosition(u.view)
            // 纯光标移动即时更新标题链;打字期间的全文 split 合并进回写 debounce
            if (!u.docChanged) emitHeadingContext(u.view)
          }
          // Step 3: 缓存活动标签的 CM6 state + 滚动位,切回时 setState 恢复(保 undo / 滚动 / 光标)
          if (u.docChanged || u.selectionSet || u.viewportChanged) {
            const scroller = u.view.scrollDOM
            documentStore.captureActiveCmState(u.view.state, scroller.scrollTop)
          }
          // 打字机模式:选区 / 文档变化后把光标拉回视口中线。defer 到 rAF 跑在
          // CM6 更新之后(见 centerCursorCm 注释),同步调会被 CM6 自身 scrollIntoView 覆盖。
          if (cmTypewriterEnabled && (u.docChanged || u.selectionSet)) {
            scheduleCenterCm(u.view)
          }
        })
      }),
    ],
  })
  const view = new EditorView({ state, parent: hostRef.value! })
  return view
}

// ============================================================
//  外部 modelValue 变化 → 同步进 CM6(非自身 emit)
// ============================================================
watch(
  () => props.modelValue,
  (next) => {
    if (pendingTabRestore) {
      // 切标签恢复已由 tabSwitchToken watch 调 view.setState(cachedState) 处理,
      // 这里不能再全量替换 dispatch(会污染 undo)。清 flag 跳过。
      pendingTabRestore = false
      return
    }
    const view = viewRef.value
    if (!view) return
    // 自身刚 emit 的回写,跳过(避免光标被重置)
    if (next === lastSelfEmitted) return
    // 外部内容变化(切文件 / fs:watch):丢掉尚未回写的本地编辑,避免旧串覆盖新文档
    cancelPendingContent()
    if (next === view.state.doc.toString()) return
    // 替换 doc,尽量保留光标(若越界则夹到末尾)
    const oldSel = view.state.selection.main
    const docLen = next.length
    const head = Math.min(oldSel.head, docLen)
    const anchor = Math.min(oldSel.anchor, docLen)
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      selection: EditorSelection.range(anchor, head),
})
emitCursorPosition(view)
emitHeadingContext(view)
},
)

// 切标签:恢复该标签缓存的 CM6 state(保 undo 历史 / 光标),而非 modelValue watch 的全量替换。
// 注意 CM6 的 setState 是整 state 替换(含 history 字段),undo 历史随缓存走。
// flush:'sync' 确保先于 modelValue(pre-flush)watch 跑,后者看到 pendingTabRestore 跳过。
//
// 滚动位置保留:与 PM 侧对称 —— restore 新标签**之前**先把旧标签的 state +
// scrollTop 写回 store。setState 后 updateListener 会用旧 scrollTop 误捕一次,
// 故 restore 后立即 recapture 修正。
watch(
  () => documentStore.tabSwitchToken,
  () => {
    const view = viewRef.value
    if (!view) return
    // debounce 未到期就切标签:先按旧标签 id 回写(此时 view 仍持有旧 state,
    // 晚于 setState 就取不到旧内容了)。echo 哨兵跨标签失效,一并清掉。
    flushPendingContent()
    lastSelfEmitted = null
    // 同步捕获即将离开的标签的 state + 滚动位
    if (prevActiveId && prevActiveId !== documentStore.activeId) {
      documentStore.captureCmStateForDoc(prevActiveId, view.state, view.scrollDOM.scrollTop)
    }
    const cached = documentStore.peekActiveCmStateForRestore()
    prevActiveId = documentStore.activeId // 无论 cache 命中与否都更新
    if (!cached) return // 无缓存 → 走 modelValue watch 重建
    pendingTabRestore = true
    view.setState(cached.state as EditorState)
    if (cached.scrollTop != null) view.scrollDOM.scrollTop = cached.scrollTop
    // setState 触发的 updateListener 用旧 scrollTop 误捕了一次,这里覆写修正
    documentStore.captureActiveCmState(view.state, view.scrollDOM.scrollTop)
  },
  { flush: 'sync' },
)

// ============================================================
//  代码块主题切换 → ensureTheme 串行 → dispatch setShikiTheme 触发 rebuild
// ============================================================
//
// 跟 App.vue 第 4.5 段 PM 路径对仗:主题变了先把 theme hex 装进 hl
// (ensureTheme 是 async,主题未装时 shiki 会让 token.variants.light.color
// 静默返回 undefined → 全黑),resolve 后才 dispatch setShikiTheme effect
// 让 ViewPlugin 用新主题名 rebuild。store mutate 本身不触发 rebuild,只有
// effect dispatch 后(= ensureTheme 已完成 = shiki 已拿到真 hex)才 rebuild。
watch(
  () => [editorStore.codeLightTheme, editorStore.codeDarkTheme] as const,
  async ([light, dark]) => {
    await ensureTheme(light)
    await ensureTheme(dark)
    lightTheme.value = light
    darkTheme.value = dark
    const view = viewRef.value
    if (!view) return
    view.dispatch({
      effects: setShikiTheme.of({ lightTheme: light, darkTheme: dark }),
    })
  },
)

// ============================================================
//  只读模式切换 → dispatch Compartment.reconfigure 动态更新 editable facet。
//  初值由 createView 通过 compartment.of(...) 注入,这里只管"挂载后 readOnly 翻转"。
//  view 为 null 时(view 尚未挂载 / 已销毁)no-op —— 创建时已用 props.readOnly 覆盖。
// ============================================================
watch(
  () => shortcutsStore.version,
  () => {
    const view = viewRef.value
    if (!view) return
    view.dispatch({
      effects: markdownKeymapCompartment.reconfigure(currentCmMarkdownKeymap()),
    })
  },
)

watch(
  () => props.readOnly,
  (readOnly) => {
    const view = viewRef.value
    if (!view) return
    view.dispatch({
      effects: editableCompartment.reconfigure(EditorView.editable.of(!readOnly)),
    })
  },
)

// ============================================================
//  专注模式切换 → dispatch setCmFocusMode effect
// ============================================================
watch(
  () => props.focusMode,
  (enabled) => {
    const view = viewRef.value
    if (!view) return
    view.dispatch({ effects: setCmFocusMode.of(enabled) })
  },
)

// ============================================================
//  打字机模式切换 → 同步组件级 flag + 开启时立即居中
//  (CM6 无 plugin justEnabled 路径,watch 显式补居中;后续跟随由 updateListener 接管)
// ============================================================
watch(
  () => props.typewriterMode,
  (enabled) => {
    cmTypewriterEnabled = enabled
    const view = viewRef.value
    if (!view) return
    // 开启时居中也走 rAF(同 updateListener 路径),保证在 CM6 当前更新之后跑。
    if (enabled) scheduleCenterCm(view)
  },
)

// 语言热切换:通知 CM6 折叠扩展重建占位符文案与 gutter tooltip(不丢失折叠态与撤销栈)。
watch(currentLocale, (loc) => {
  const view = viewRef.value
  if (!view) return
  view.dispatch({ effects: cmFoldLocaleEffect.of(loc) })
})

// ============================================================
//  挂载 / 销毁
// ============================================================
onMounted(async () => {
  if (!hostRef.value) return
  const view = createView()
  viewRef.value = view
  prevActiveId = documentStore.activeId
  attachVeloScroll(view.scrollDOM)
  scrollElRef.value = view.scrollDOM
  contentElRef.value = view.contentDOM
view.focus()
emitCursorPosition(view)
emitHeadingContext(view)
// 首挂时若专注模式已开,dispatch effect 让 StateField 翻 enabled
  // (create() 初值固定 false,watch 只管后续变化)
  if (props.focusMode) {
    view.dispatch({ effects: setCmFocusMode.of(true) })
  }
  // 确保 markdown grammar 已注册(启动期 baseline 已兜底,此处为防御性),
  // 并触发首帧 rebuild 出 token(await 期间组件可能已卸载,下方守卫)。
  await ensureMarkdownGrammar()
  // await 期间组件可能已卸载(用户切走),守卫后再 dispatch
  if (viewRef.value !== view) return
  view.dispatch({ effects: setShikiTheme.of({ lightTheme: lightTheme.value, darkTheme: darkTheme.value }) })
})

onBeforeUnmount(() => {
  // flush 最后一次编辑:切模式 / 切标签 / 关闭窗口都不能丢 debounce 里的尾字
  flushPendingContent()
  if (cmRafId !== null) {
    cancelAnimationFrame(cmRafId)
    cmRafId = null
  }
  if (viewRef.value) detachVeloScroll(viewRef.value.scrollDOM)
  scrollElRef.value = null
  contentElRef.value = null
  viewRef.value?.destroy()
  viewRef.value = null
})

// ============================================================
//  对外暴露 view(后续阶段 FindReplace / 跨模式同步要用)
// ============================================================
defineExpose({
  get view() { return viewRef.value },
})
</script>

<template>
  <div
    class="velo-cm-source relative flex-1 min-w-0 bg-[var(--surface-2)]"
    :class="{ 'dark': props.darkMode, 'focus-mode': props.focusMode }"
    :style="{ '--md-font-size': props.fontSize }">

    <div ref="hostRef" class="velo-cm-host" />
    <ScrollEdgeFade :top="canScrollUp" :bottom="canScrollDown" />
    <!-- 查找替换面板:与 ProseMirrorEditor 共用同一份 FindReplace.vue,
         仅后端不同(CM6)。findOpen 由 App.vue 透传;用户意图(query / 选项)经
         App.vue provide → FindReplace inject 共享,切模式时面板保持打开、query 保留。 -->
    <FindReplace
      :open="props.findOpen"
      :backend-getter="() => viewRef ? createCmBackend(viewRef) : null"
      @close="emit('update:findOpen', false)"
      @open-global-search="emit('open-global-search')"
    />
    <TableSizePicker
      v-if="showTablePicker"
      ref="tablePickerRef"
      :x="tablePickerX"
      :y="tablePickerY"
      @select="onInsertMarkdownTable"
      @close="closeTablePicker"
    />
  </div>
</template>

<style>
/* 源代码模式 CodeMirror 6 —— 跟 ProseMirror 编辑器同套排版。
   细节配色(行号 / token / 选区 / 暗色翻面)走 _editor-code.scss 的
   .velo-cm-source 规则,这里只放 CM6 容器占满高度的骨架。 */

.velo-cm-host {
  height: 100%;
}

.velo-cm-host .cm-editor {
  height: 100%;
}

.velo-cm-host .cm-scroller {
  overflow: auto;
}
</style>
