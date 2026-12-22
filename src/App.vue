<script setup lang="ts">
import { onBeforeUnmount, computed, nextTick, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from '@/i18n'
import { useEditorStore } from '@/stores/editor'
import { useDocumentStore } from '@/stores/document'
import { useExportStore } from '@/stores/export'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRecentFilesStore } from '@/stores/recentFiles'
import { useVersionHistoryStore } from '@/stores/versionHistory'
import {
  getHighlighter,
  ensureTheme,
  BASELINE_LANGS,
  DEFAULT_LIGHT_THEME,
  DEFAULT_DARK_THEME,
} from '@/lib/codeHighlight/codeBlockLangs'
import { extractLangsFromDoc } from '@/lib/markdown/extractLangs'
import ProseMirrorEditor from '@/components/ProseMirrorEditor/index.vue'
import SourceModeEditor from '@/components/SourceModeEditor.vue'
import type { WysiwygEditorHandle, ReorganizeAssetPayload } from '@/components/editor/types'
import { useWorkspaceWatch } from '@/composables/useWorkspaceWatch'
import { useCommandPaletteItems } from '@/composables/useCommandPaletteItems'
import { useWorkspaceSearch } from '@/composables/useWorkspaceSearch'
import { useGlobalKeybindings } from '@/composables/useGlobalKeybindings'
import { useCrossModeSync } from '@/composables/useCrossModeSync'
import { useUpdater } from '@/composables/useUpdater'
import { useZoom } from '@/composables/useZoom'
import { useStaleEntry, probeExistingPath } from '@/composables/useStaleEntry'
import { useSidebarShell } from '@/composables/useSidebarShell'
import { useThemeSync } from '@/composables/useThemeSync'
import { useFindState } from '@/composables/useFindState'
import { useAppPersistence } from '@/composables/useAppPersistence'
import { useAppBootstrap } from '@/composables/useAppBootstrap'
import Sidebar from '@/components/Sidebar/Sidebar.vue'
import WelcomeDialog from '@/components/WelcomeDialog.vue'
import QuickCommandPanel from '@/components/QuickCommandPanel.vue'
import TabBar from '@/components/TabBar.vue'
import Breadcrumbs from '@/components/Breadcrumbs.vue'
import FileMenuButton from '@/components/FileMenuButton.vue'
import { Menu, ChevronRight, PanelLeftClose, PanelLeftOpen } from '@lucide/vue'
import WindowControls from '@/components/WindowControls.vue'
import StatusCapsule from '@/components/StatusCapsule.vue'
import ToastContainer from '@/components/ToastContainer.vue'
import VeloConfirmDialog from '@/components/VeloConfirmDialog.vue'
import ImagePreviewLightbox from '@/components/ImagePreviewLightbox.vue'
import ExportPreviewPanel from '@/components/ExportPreviewPanel.vue'
import ZoomIndicator from '@/components/ZoomIndicator.vue'
import type { HeadingBreadcrumb } from '@/utils/breadcrumbs'
import { mark, measure, report } from '@/utils/perf'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { isTauri } from '@tauri-apps/api/core'
import {
  newAppWindow,
  showMainWindow,
  type CliArgsPayload,
} from '@/tauri/window'

import { isMacOS as isMacOSPlatform } from '@/utils/platform'
import { basenameOfPath, relativePathWithinRoot } from '@/utils/statusPath'
const tauri = isTauri()
// macOS 检测:仅桌面端生效,浏览器 dev 模式不走此分支。
// UA 比 navigator.platform 更稳定(platform 已 deprecated)。
const isMacOS = tauri && isMacOSPlatform

const { t } = useI18n()
const store = useEditorStore()
const documentStore = useDocumentStore()
const exportStore = useExportStore()
const workspaceStore = useWorkspaceStore()
const recentFilesStore = useRecentFilesStore()
const versionHistoryStore = useVersionHistoryStore()
const staleEntry = useStaleEntry()

// store hydrate + shiki highlighter ready 必须在 ProseMirrorEditor 子组件
// mount **之前**完成,否则首屏代码块会闪两遍:
//
//  1) PM mount → code_block 节点进入 DOM → plugin `decorations(state)` 第一
//     次跑,此时 plugin state.highlighter 还是 null(因为 view 工厂里的
//     `await getHighlighter()` 还在异步路上)→ buildDecorations 走
//     `if (!lang || !hl) return`,**不写任何 token inline style**。
//     此时 pre/span 只继承 SCSS 默认 `color: var(--shiki-light)` = #24292e
//     (近黑) → 用户看到"先黑色"。
//  2) `await getHighlighter()` resolve → `dispatch setMeta({ highlighter: hl })`
//     → plugin state apply → `decorations(state)` 第二次跑,这次 hl 非空 →
//     写出正确 token inline style → 颜色变 → **闪烁**。
//
// 解法:在 `settingsReady` 之上再叠一层 `codeBlockReady`,**等 highlighter
// 装好再翻**。`PM v-if="codeBlockReady"` → PM mount 时 shiki 已就绪,plugin
// view 工厂 attach 后 `getHighlighter(light, dark)` 走 cached promise 同步
// resolve → `dispatch setMeta` 同步发生 → plugin state.highlighter 立刻
// ready → `decorations(state)` 第一次跑就有 token style → 零闪烁。
//
// 失败一律不抛(首次启动 / 文件被删 / 解析错 → settingsReady 立即 true,
// store 走 DEFAULT,继续往后等 getHighlighter resolve → codeBlockReady 翻
// true → PM mount,行为一致,不会卡白屏)。
const settingsReady = ref(false)
const codeBlockReady = ref(false)
// 侧栏过渡动画守门:settings hydrate 写入保存的 sidebarWidth 并完成首帧布局后才启用
// CSS transition,避免启动期侧栏从默认宽度向持久化宽度滑移产生可见位移。
const sidebarTransitionsReady = ref(false)
let sidebarReadyRaf1: number | null = null
let sidebarReadyRaf2: number | null = null
// 标签恢复完成标志:Phase 1(createTabsFromPaths)或 fallback init 后置 true。
// 守门编辑器/WelcomeDialog,避免启动期先显示“未命名”Tab 再跳变为恢复的 Tab。
const tabsReady = ref(false)
watch(tabsReady, (ready) => {
  documentStore.setTabsHydrating(!ready)
}, { immediate: true })
const { initSettings, attachWatchers: attachPersistenceWatchers } = useAppPersistence()
const { watchCodeThemes } = useThemeSync()

// 守门 FileTree / 侧栏底栏：工作区从磁盘 / CLI 参数恢复完成前直接显示骨架屏，
// 避免冷启动先闪「无工作区」/ 空态按钮再跳到文件树。
workspaceStore.setHydrating(true)
void initSettings()
  .finally(() => {
    settingsReady.value = true
    mark('settings-ready')
    // 窗口是 visible(false) 创建的：主题 hydrate 完、Vue 首帧落地后再显示。
    void revealMainWindow()
    sidebarReadyRaf1 = requestAnimationFrame(() => {
      sidebarReadyRaf1 = null
      sidebarReadyRaf2 = requestAnimationFrame(() => {
        sidebarReadyRaf2 = null
        sidebarTransitionsReady.value = true
      })
    })
  })
  .then(async () => {
    // 等 settings hydrate 完再读 store 主题(此时是用户值,可能不是 DEFAULT)
    // 空字符串(NO_THEME) → 用 DEFAULT 装 highlighter(shiki createHighlighter
    // 需要至少一个合法主题),渲染时 getTokensSync 会据此跳过。
    const light = store.codeLightTheme || DEFAULT_LIGHT_THEME
    const dark = store.codeDarkTheme || DEFAULT_DARK_THEME
    // createHighlighter 是 singleton,本次调用的 lang 集合决定终身装哪些 grammar
    // (ensureLanguage 只能 append,不能改这次 freeze 的集合)。首屏 ~11 项
    // BASELINE × ~200KB ≈ 2.2MB,远小于旧版"30 个 lang 全装" ~6MB。
    // 注意冷启动时 documentStore.content 还是空白/首屏示例,extractLangsFromDoc
    // 扫不出真实文件 —— 首屏零闪烁全靠 BASELINE 兜底,这是 baseline 的根本意义。
    // doc 里没出现 / 用户后续切换的 lang 由 plugin getTokensSync 走
    // ensureLanguage 异步追加(该语言代码块首帧闪黑一次,之后缓存不再闪)。
    const usedLangs = extractLangsFromDoc(documentStore.content)
    const bootstrapLangs = [...new Set([...usedLangs, ...BASELINE_LANGS])]
    // 装用户主题 + 预扫 lang;singleton 若已被占,这里 getHighlighter 拿到旧
    // hl,ensureTheme 补装用户主题。两条路都确保 highlighter 装好用户主题 +
    // 预扫 lang。
    await getHighlighter(bootstrapLangs, light, dark)
    await ensureTheme(light)
    await ensureTheme(dark)
    // markdown grammar 已纳入 BASELINE_LANGS,随 getHighlighter(bootstrapLangs,...)
    // 同步装好(即使用户秒切源码模式也命中缓存无需等待),无需再 fire-and-forget 预装。
    codeBlockReady.value = true
    mark('code-block-ready')
  })
  .catch((err) => {
    // shiki 加载失败也别卡白屏,翻 ready 让 PM mount,plugin 内置 catch 会
    // 输出 warn,代码块走 SCSS 默认色(降级)
    console.warn('[App] shiki highlighter 预加载失败,降级到默认色:', err)
    codeBlockReady.value = true
    mark('code-block-ready')
  })

// 非首屏重组件懒加载:不阻塞启动期主包解析,首次打开从本地内存 chunk 毫秒级加载。
const SettingsPage = defineAsyncComponent(() => import('@/components/settings/SettingsPage.vue'))
const DiffView = defineAsyncComponent(() => import('@/components/DiffView.vue'))

// 设置面板改为独立居中浮层(Teleport to body),不占左侧栏也不占编辑器主区。
const {
  leftPanelView,
  isZen,
  zenEdgePeek,
  sidebarVisible,
  sidebarRendered,
  sidebarSplitter,
  sidebarSnapActive,
  displaySidebarWidth,
  sidebarInnerWidth,
  zenPinnedSidebar,
  clearZenPeekTimers,
  onZenEdgeEnter,
  onZenEdgeLeave,
  onSidebarMouseEnter,
  onSidebarMouseLeave,
  dismissZenEdgePeek,
  onSplitterMouseDown,
  onSplitterDoubleClick,
  showSidebarTab: shellShowSidebarTab,
  toggleSidebar,
  onWorkspaceSearchClose,
} = useSidebarShell(sidebarTransitionsReady)

// 设置浮层状态:settingsOpen 控制显隐,settingsMounted 懒加载守门(首次打开后常驻以保留开关 Transition)。
const settingsOpen = ref(false)
const settingsMounted = ref(false)
const settingsActiveGroupId = ref<string>('general')
const sidebarRef = ref<InstanceType<typeof Sidebar> | null>(null)

// Zen 单行顶栏文档路径前缀与标题
const zenDocFolderPrefix = computed(() => {
  const filePath = documentStore.currentFilePath
  const root = workspaceStore.activeRoot
  const rel = relativePathWithinRoot(filePath, root)
  if (!rel || !root) return ''
  const dirParts = rel.split('/').slice(0, -1)
  return [basenameOfPath(root), ...dirParts].join(' / ')
})
const zenDocTitle = computed(() => documentStore.fileName.replace(/\.md$/i, ''))

// 窗口由 Rust 以 visible(false) 创建（src-tauri/src/lib.rs），等主题定色 +
// Vue 首帧落地后才显示，避开 WebView2 导航期的默认白底那一帧。
async function revealMainWindow() {
  await nextTick()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  await showMainWindow()
}

// ========== 空状态(无标签)入口 ==========
function onWelcomeBlank() {
  documentStore.newDoc()
}
function onWelcomeOpenFile() {
  documentStore.open()
}

// ========== 查找替换 (v0.3.1) ==========
// 状态全在 App.vue 一份,v-model:find-open 透传到 ProseMirrorEditor 再到 FindReplace。
// 顶栏按钮的 active 样式、Ctrl+F 打开、X / Esc 关闭、按钮再点关闭 —— 全部
// 直接改 findOpen 这一份,不存在 mirror。
const editorRef = ref<WysiwygEditorHandle | null>(null)
const srcRef = ref<InstanceType<typeof SourceModeEditor> | null>(null)
const { findOpen, activeBackend, currentSelectionText, openFind, openReplace } = useFindState({
  editorRef,
  srcRef,
  settingsOpen,
})

const isFullscreen = ref(false)
const isAlwaysOnTop = ref(false)
const focusMode = ref(false)
function toggleFocusMode() {
  focusMode.value = !focusMode.value
}
const typewriterMode = ref(false)
function toggleTypewriterMode() {
  typewriterMode.value = !typewriterMode.value
}

const headingContext = ref<HeadingBreadcrumb[]>([])
function updateHeadingContext(chain: HeadingBreadcrumb[]) {
  headingContext.value = chain
}

// ========== 统一命令面板(v0.6.2)==========
// 合并原 Ctrl+P 查找文件 + Ctrl+Shift+P 命令面板:单一浮层,首字符分发模式
// ('' = file,'>' = command;后续 @ / # / : 各自提交接入)。无工作区时 Ctrl+P
// 仍静默(对齐原 ROADMAP 问答约定),Ctrl+Shift+P 命令面板在无工作区时仍可开
// (workspace 类命令 disabled 保留可见)。
const quickCommandOpen = ref(false)
const quickCommandInitialQuery = ref('')
// 模式切换用 mount key:面板已开时再按 Ctrl+P / Ctrl+Shift+P 切到另一模式,
// 靠 bump key 强制 remount 让新 initialQuery 生效(open watcher 只在 false→true 触发)。
const quickCommandMountKey = ref(0)

function showQuickCommand(prefix: string) {
  quickCommandInitialQuery.value = prefix
  quickCommandMountKey.value++
  quickCommandOpen.value = true
}

function openQuickOpen() {
  if (!workspaceStore.activeRoot) return
  findOpen.value = false
  showQuickCommand('')
}

function openCommandPalette() {
  findOpen.value = false
  showQuickCommand('>')
}




watch([() => documentStore.activeId, () => documentStore.docActivateToken], () => {
  // 切文档或重新激活文档时自动关闭 diff 视图
  if (versionHistoryStore.diffViewActive) {
    versionHistoryStore.closeDiffView()
  }
  // Zen 模式下经 Edge Peek 临时抽屉打开文件后自动收起抽屉
  if (isZen.value && zenEdgePeek.value) {
    dismissZenEdgePeek()
  }
})

const showSidebarTab = shellShowSidebarTab

// 侧栏底栏设置按钮 / 命令面板「打开设置」/ Ctrl+,：打开居中设置浮层。
function showSettingsPanel(groupId?: string) {
  if (groupId) {
    settingsActiveGroupId.value = groupId
  }
  settingsMounted.value = true
  settingsOpen.value = true
  clearZenPeekTimers()
  zenEdgePeek.value = false
}

function closeSettings() {
  settingsOpen.value = false
}

/** 资产面板：点击图片条目 → 交由当前 WYSIWYG 编辑器选中并滚动到第 occurrence 个图片节点。 */
function onLocateImage(src: string, occurrence: number) {
  editorRef.value?.locateImage(src, occurrence)
}

/** 资产面板：复制/移动/删除图片后，交由当前 WYSIWYG 编辑器重写或删除对应图片引用。 */
function onReorganizeAsset(payload: ReorganizeAssetPayload) {
  editorRef.value?.reorganizeAsset(payload)
}

/** TabBar 标签右键菜单「在文件树中显示」:切到 files tab + 展开到该文件 +
 * 短暂蓝高亮。TabBar 不持有 sidebarRef,emit 上来由 App.vue 拼装。 */
function revealFileInTree(filePath: string) {
  if (!filePath) return
  workspaceStore.setSidebarTab('files')
  leftPanelView.value = 'sidebar'
  void sidebarRef.value?.revealFile(filePath)
}

/** 点文档 tab 时:侧栏已显示文件树则自动展开目录 + 定位高亮(active 态由
 *  FileTree 的 activeFile computed 跟 currentFilePath 自动同步,无需额外处理)。
 *  不切 tab 不强制开侧栏 —— 仅在 files 视图已可见时才触发。
 *  不加蓝高亮闪 —— 仅展开目录 + 滚动到该行,active 背景色足够。 */
function onTabClicked(filePath: string) {
  if (!filePath) return
  if (leftPanelView.value !== 'sidebar' || workspaceStore.sidebarTab !== 'files') return
  void sidebarRef.value?.revealFile(filePath, { flash: false })
}

/** 顶栏"打开文件夹"按钮:弹原生目录选择对话框,选中后切到该工作区。
 *  与 FileTree 内空态按钮共用一个 workspaceStore.pickWorkspace,UI 入口
 *  上提到顶栏后,FileTree 顶部"更换工作区"按钮移除(v0.5.1,避免与本按钮重复)。 */
async function createNewAppWindow(payload?: Partial<CliArgsPayload>) {
  if (!tauri) return
  try {
    await newAppWindow(payload)
  }
  catch (e) {
    console.error('创建新窗口失败', e)
  }
}

async function toggleFullscreen() {
  if (!tauri) return
  try {
    const win = getCurrentWindow()
    const next = !await win.isFullscreen()
    await win.setFullscreen(next)
    isFullscreen.value = next
  }
  catch (e) {
    console.error('切换全屏失败', e)
  }
}

async function toggleAlwaysOnTop() {
  if (!tauri) return
  try {
    const win = getCurrentWindow()
    const next = !await win.isAlwaysOnTop()
    await win.setAlwaysOnTop(next)
    isAlwaysOnTop.value = next
  }
  catch (e) {
    console.error('切换窗口最前失败', e)
  }
}

function openFolderAsWorkspace() {
  void workspaceStore.pickWorkspace()
}

/**
 * 切换历史工作区前校验目录仍在磁盘上。只在「访问记录」时做一次 exists,
 * 不在启动时批量扫全部 known roots(避免开机 IO 风暴)。
 * 判定与弹窗走 useStaleEntry,与「最近文件」各入口共用同一套语义。
 */
async function handleSetActiveRoot(root: string | null) {
  if (!root || !tauri) {
    workspaceStore.setActiveRoot(root)
    return
  }
  if (!(await staleEntry.isMissingPath(root))) {
    workspaceStore.setActiveRoot(root)
    return
  }
  const remove = await staleEntry.confirmRemove(
    t('shell.app.staleWorkspaceTitle'),
    t('shell.app.staleWorkspaceDesc'),
    root,
  )
  if (remove) workspaceStore.removeRoot(root)
}

/**
 * 全局最近文件的统一打开入口 —— ②「文件」下拉「最近文件」子菜单和
 * ③命令面板「打开最近文件」都 emit 到这里(命令面板会先关面板再 await,
 * 自绘弹窗 Teleport 到 body,不受面板关闭影响)。
 *
 * 访问记录前先 exists:明确失效才弹确认框并精确删除该条;exists 抛错或
 * openPathInTab 因其它原因失败都保留记录,避免误删。
 */
async function openRecentFile(path: string) {
  if (tauri && await staleEntry.isMissingPath(path)) {
    const remove = await staleEntry.confirmRemove(
      t('shell.app.staleFileTitle'),
      t('shell.app.staleFileDesc'),
      path,
    )
    if (remove) recentFilesStore.removePaths([path])
    return
  }
  const ok = await documentStore.openPathInTab(path)
  if (!ok) return
  workspaceStore.setLastFile(path)
}

/**
 * ⑤ 启动 'last-file' 恢复:找第一条仍存在的全局最近文件,顺路静默清掉
 * 探测过程中确认已失效的记录(不弹框)。最多探测前 5 条,避免开机 IO 风暴;
 * 剩下的记录留给下次启动或用户点击时再判。失效项合并成一次 removePaths ——
 * 逐条落盘会互相覆盖(读盘 merge patch 竞态)。
 */
const STARTUP_RECENT_PROBE_LIMIT = 5
async function firstExistingRecentPath(): Promise<string | null> {
  const paths = recentFilesStore.entries.map(entry => entry.path)
  if (!tauri) return paths[0] ?? null
  const { found, missing } = await probeExistingPath(paths, STARTUP_RECENT_PROBE_LIMIT)
  if (missing.length) recentFilesStore.removePaths(missing)
  return found
}

// ========== composable: 跨模式同步 + 行号模式 ==========
const { onRevealHeading, onBreadcrumbReveal, onLineEnter, onLinePreview, onLineConfirm, onLineCancel } = useCrossModeSync({
  editorRef,
  srcRef,
  quickCommandOpen,
  getActiveBackend: activeBackend,
})

// ========== 自动更新 ==========
// 启动后静默检查一次,有更新走 Toast 提示(不自动下载)。10s 延迟避开首屏 busy 链路。
const { autoCheck: autoCheckUpdate } = useUpdater()

// ========== 编辑器缩放(v0.7.12) ==========
// watch editorStore.zoomLevel 变化时调 Tauri setWebviewZoom。
// 快捷键(zoomCommands)和设置面板(EditorGroup)只改 store,IPC 出口收敛于此。
// 传入 settingsReady:在 settings hydrate 完成前不 applyZoom,避免启动时
// 先用默认 100% 渲染再跳到用户持久化的 zoom 值(视觉跳变)。
useZoom(settingsReady)

// ========== composable: 工作区搜索编排 ==========
const {
  workspaceSearchInitialQuery,
  workspaceSearchScopeDir,
  workspaceSearchReplaceStatus,
  workspaceSearchRerunToken,
  workspaceSearchOpenReplaceToken,
  openWorkspaceSearch,
  openWorkspaceReplace,
  openGlobalSearchFromFind,
  openWorkspaceSearchResult,
  onSearchInFolder,
  onWorkspaceSearchClearScope,
  onWorkspaceSearchApplyReplace,
} = useWorkspaceSearch({
  leftPanelView,
  quickCommandOpen,
  findOpen,
  showSidebarTab,
  getActiveBackend: activeBackend,
  currentSelectionText,
})

// ========== CJK 智能排版格式化 ==========
// 通过命令面板(Ctrl+Shift+P)或快捷键(Ctrl+Shift+L)触发,格式化全文。
function formatCJK() {
  editorRef.value?.formatCJK()
}

// ========== composable: 命令面板项 ==========
const commandPaletteItems = useCommandPaletteItems({
  tauri,
  isFullscreen,
  isAlwaysOnTop,
  focusMode,
  typewriterMode,
  createNewAppWindow,
  toggleFullscreen,
  toggleAlwaysOnTop,
  toggleFocusMode,
  toggleTypewriterMode,
  openFind,
  openReplace,
  openVersionHistory: () => void versionHistoryStore.openVersionHistory(),
  showSettingsPanel,
  openFolderAsWorkspace,
  openQuickOpen,
  openWorkspaceSearch,
  showSidebarTab,
  openRecentFile,
  formatCJK,
})

// ========== composable: 全局快捷键 ==========
useGlobalKeybindings({
  tauri,
  quickCommandOpen,
  quickCommandInitialQuery,
  createNewAppWindow,
  openFind,
  openReplace,
  openWorkspaceSearch,
  openWorkspaceReplace,
  openCommandPalette,
  openQuickOpen,
  showSettingsPanel,
  toggleFullscreen,
  toggleFocusMode,
  toggleTypewriterMode,
})

// ========== composable: 工作区 fs.watch ==========
useWorkspaceWatch({
  tauri,
  sidebarRef,
  leftPanelView,
})

// 当前打开文件变化 → 同步到 workspaceStore.lastFile,用户切回工作区时能恢复。
// 无活跃工作区时 setLastFile 内部直接 return,不污染状态。
watch(() => documentStore.currentFilePath, (p) => {
  workspaceStore.setLastFile(p)
})

// 标签集合(openFilePaths)与当前 active 标签路径变化 → 同步到 active workspace
// 的 openTabs + activeTab(v0.6.x)。workspaceStore 内跨 root 自动过滤,App.vue 不需要
// 关心当前 activeRoot 是否仍是 1)。已有 workspaceStore deep watcher 1205-1209 接
// debouncedWorkspaceSave,无需新 debounce。这里不传 currentFilePath 把 active tab
// 标识为绝对路径——当 active 是空白标签或 sample 时,setOpenTabsForActiveWorkspace
// 内部传 null 落盘,与 lastFile 自然分离(后者同样被 setLastFile 写回 active doc 的
// currentFilePath,语义不同)。
watch(
  [() => documentStore.openFilePaths, () => documentStore.currentFilePath] as const,
  ([paths, active]) => {
    workspaceStore.setOpenTabsForActiveWorkspace(
      paths,
      active,
    )
  },
)

  // 草稿定时器与 watch 已由 useAppPersistence 管理


useAppBootstrap({
  tauri,
  isFullscreen,
  isAlwaysOnTop,
  tabsReady,
  leftPanelView,
  isMissingPath: staleEntry.isMissingPath,
  firstExistingRecentPath,
  attachPersistenceWatchers,
  watchCodeThemes,
  autoCheckUpdate,
  showSettingsPanel,
})

onBeforeUnmount(() => {
  if (sidebarReadyRaf1 !== null) {
    cancelAnimationFrame(sidebarReadyRaf1)
    sidebarReadyRaf1 = null
  }
  if (sidebarReadyRaf2 !== null) {
    cancelAnimationFrame(sidebarReadyRaf2)
    sidebarReadyRaf2 = null
  }
})

// ========== 性能打点收口 ==========
// editorRef 首次非 null = ProseMirrorEditor 实际 mount 完成。
// 这是首屏"可交互"的真正终点 —— 在此之前 codeBlockReady 已 ready 但 PM 还没挂。
// 触发点:一次 watch(editorRef) → mark + measure 全链路 + report 一次。
let perfReported = false
watch(editorRef, (v) => {
  if (!v || perfReported) return
  perfReported = true
  mark('editor-mounted')
  measure('settings', 'script-start', 'settings-ready')
  measure('shiki', 'settings-ready', 'code-block-ready')
  measure('app-mount', 'script-start', 'mounted')
  measure('pm-mount', 'code-block-ready', 'editor-mounted')
  measure('total-tti', 'script-start', 'editor-mounted')
  report('editor-ready')
}, { flush: 'post' })
</script>

<template>
  <div
    :class="{ 'dark': store.darkMode }"
    class="flex h-screen flex-col bg-[var(--surface-0)] text-[var(--chrome-text-active)]"
  >
    <!-- 顶部通栏 header:固定不动,侧栏展开/收起只影响 header 下方区域。
         严禁在根 div 或 header 上创建 stacking context(不加 z-index / transform / isolation / overflow-hidden),
         确保右侧 WindowControls(z-[2000]) 仍可浮在所有 Teleport 全屏遮罩之上。 -->
    <header
      class="flex h-10 shrink-0 items-center text-[var(--chrome-text-primary)]"
      :data-tauri-drag-region="isMacOS || undefined"
    >
      <!-- 左上角固定一套工具按钮:macOS 交通灯避让 + 文件菜单 + 侧栏展开/收起 + 快捷搜索 -->
      <div class="mr-1 flex h-full shrink-0 items-center text-[var(--chrome-text-secondary)]">
        <div
          v-if="isMacOS"
          data-tauri-drag-region
          class="h-full shrink-0"
          style="width: 78px"
        />
        <div class="flex shrink-0 items-center gap-0.5 pl-2.5">
          <FileMenuButton
            :is-tauri="tauri"
            :exporting="exportStore.exporting"
            :recent-entries="recentFilesStore.entries"
            :always-on-top="isAlwaysOnTop"
            :focus-mode="focusMode"
            :typewriter-mode="typewriterMode"
            :has-document="!!documentStore.activeId"
            @new-doc="documentStore.newDoc()"
            @new-window="createNewAppWindow()"
            @open-file="documentStore.open()"
            @open-folder="openFolderAsWorkspace()"
            @save="documentStore.save()"
            @save-as="documentStore.saveAs()"
            @export="exportStore.openExportPanel()"
            @format-cjk="formatCJK()"
            @open-recent="openRecentFile"
            @toggle-always-on-top="toggleAlwaysOnTop()"
            @toggle-focus-mode="toggleFocusMode()"
            @toggle-typewriter-mode="toggleTypewriterMode()"
          >
            <template #trigger="{ open, toggle, registerRef }">
              <button
                :ref="registerRef"
                type="button"
                class="flex size-7 items-center justify-center rounded-lg text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-primary)]"
                :class="{ 'bg-[var(--surface-hover)] text-[var(--chrome-text-primary)]': open }"
                :title="t('shell.app.fileMenuTitle')"
                :aria-label="t('shell.app.fileMenuTitle')"
                aria-haspopup="menu"
                :aria-expanded="open"
                @click="toggle"
              >
                <Menu :size="16" aria-hidden="true" />
              </button>
            </template>
          </FileMenuButton>

          <button
            type="button"
            class="flex size-7 items-center justify-center rounded-lg transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-primary)]"
            :class="{ 'text-[var(--chrome-text-primary)]': isZen && sidebarVisible }"
            :title="sidebarVisible ? t('shell.app.collapseSidebar') : t('shell.app.expandSidebar')"
            :aria-label="sidebarVisible ? t('shell.app.collapseSidebar') : t('shell.app.expandSidebar')"
            :aria-pressed="sidebarVisible"
            @click="toggleSidebar"
          >
            <PanelLeftClose v-if="sidebarVisible" :size="16" aria-hidden="true" />
            <PanelLeftOpen v-else :size="16" aria-hidden="true" />
          </button>
        </div>
      </div>

      <!-- Island 模式:顶栏多标签胶囊条 -->
      <TabBar
        v-if="!isZen"
        @reveal-in-tree="revealFileInTree"
        @tab-clicked="onTabClicked"
      />

      <!-- Zen 模式:无多标签单行顶栏(当前单文档路径与内联标题面包屑 + 拖拽区) -->
      <div v-else class="flex h-full min-w-0 flex-1 items-center pl-1 text-xs">
        <div
          v-if="codeBlockReady && tabsReady && documentStore.activeId"
          class="flex min-w-0 items-center gap-1"
          data-testid="zen-doc-header"
        >
          <button
            v-if="documentStore.dirty && documentStore.saveMode !== 'auto'"
            type="button"
            class="mr-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-amber-500/15"
            :title="t('shell.app.unsavedDiffTitle')"
            :aria-label="t('shell.app.unsavedDiffAria')"
            @click="() => void versionHistoryStore.openUnsavedDiff()"
          >
            <span class="size-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
          </button>
          <span
            v-if="zenDocFolderPrefix"
            class="max-w-44 shrink-0 truncate text-[var(--chrome-text-secondary)]"
          >{{ zenDocFolderPrefix }} /</span>
          <span
            class="max-w-56 shrink-0 truncate font-medium text-[var(--chrome-text-active)]"
            :title="documentStore.fileName"
          >{{ zenDocTitle }}</span>

          <template v-if="!versionHistoryStore.diffViewActive && store.showBreadcrumbs && headingContext.length > 0">
            <template v-for="(h, i) in headingContext" :key="i">
              <ChevronRight class="size-3 shrink-0 text-[var(--chrome-text-secondary)] opacity-50" aria-hidden="true" />
              <button
                type="button"
                class="flex max-w-44 min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-active)]"
                :title="h.text"
                @click="onBreadcrumbReveal(h)"
              >
                <span class="shrink-0 font-mono opacity-65">{{ '#'.repeat(h.level) }}</span>
                <span class="truncate">{{ h.text }}</span>
              </button>
            </template>
          </template>
        </div>

        <span data-tauri-drag-region class="h-full min-w-6 flex-1" />

        <StatusCapsule
          v-if="codeBlockReady && tabsReady && documentStore.activeId"
          variant="zen-header"
          :is-mac-o-s="isMacOS"
          :class="isMacOS || !tauri ? 'mr-3' : 'mr-1.5'"
          :content="documentStore.content"
          :dirty="documentStore.dirty"
          :auto-save-enabled="documentStore.saveMode === 'auto'"
          :source-mode="documentStore.sourceMode"
          :read-only="documentStore.readOnly"
          :read-only-locked="documentStore.readOnlyLocked"
          :diff-view-active="versionHistoryStore.diffViewActive"
          @open-quick-open="openCommandPalette()"
          @toggle-source-mode="documentStore.toggleSourceMode()"
          @toggle-read-only="documentStore.readOnly = !documentStore.readOnly"
          @open-unsaved-diff="() => void versionHistoryStore.openUnsavedDiff()"
        />
      </div>

      <!-- 右侧窗口控制(Windows/Linux)。relative z-[2000] 浮在全屏遮罩之上。 -->
      <div v-if="!isMacOS" class="relative z-[2000] ml-auto flex h-full shrink-0 items-stretch">
        <WindowControls v-if="tauri" />
      </div>
    </header>

    <!-- header 下方工作区:Island 为推挤分栏 + 圆角浮岛;Zen 为全宽无框画布 + 覆盖悬浮抽屉 -->
    <div class="relative flex min-h-0 flex-1 flex-row">
      <!-- Zen 模式左缘 Edge Peek 热区:收起态下覆盖 0..12px 桥接窗口左缘与悬浮卡片(left-3),避免鼠标停留左缘时抽屉滑过引发反复开合 -->
      <div
        v-if="isZen && !leftPanelView"
        ref="zenEdgeStripRef"
        class="absolute inset-y-0 left-0 z-20 w-3"
        aria-hidden="true"
        @mouseenter="onZenEdgeEnter"
        @mouseleave="onZenEdgeLeave"
      />

      <!-- 侧栏容器(单一 DOM 节点切换 Island 推挤分栏 / Zen 圆角卡片侧栏，Sidebar 与 FileTree 零卸载):
           注意 Zen 模式下毛玻璃放在内部独立兄弟层，避免在 aside 上设 backdrop-filter / transform 破坏 v-velo-scroll 的 fixed 坐标；
           Zen 模式下 overflow-hidden 下沉到内层容器，让 .velo-splitter--zen 横跨右边框中心而不被裁切。 -->
      <aside
        ref="sidebarAsideRef"
        :class="[
          isZen
            ? [
              'absolute top-1 bottom-3 z-30 rounded-2xl border border-[var(--surface-border)] shadow-[var(--shadow-popover)]',
              sidebarSplitter.isDragging.value ? 'pointer-events-none' : '',
              sidebarSnapActive
                ? 'transition-[left,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'
                : 'transition-none',
              sidebarVisible ? 'left-3 opacity-100' : '-left-3 pointer-events-none opacity-0',
            ]
            : [
              'shrink-0 overflow-hidden bg-[var(--surface-0)]',
              sidebarSplitter.isDragging.value ? 'pointer-events-none' : '',
              sidebarSnapActive
                ? 'transition-[width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'
                : 'transition-none',
              sidebarVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
            ],
        ]"
        :style="{ width: `${displaySidebarWidth}px` }"
        @mouseenter="onSidebarMouseEnter"
        @mouseleave="onSidebarMouseLeave"
      >
        <div
          v-if="isZen"
          class="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--surface-1)]/92 backdrop-blur-md"
          aria-hidden="true"
        />
        <div
          class="relative h-full"
          :class="isZen ? 'w-full overflow-hidden rounded-2xl' : ''"
          :style="isZen ? undefined : { width: `${sidebarInnerWidth}px` }"
        >
          <KeepAlive>
            <Sidebar
              v-if="sidebarRendered"
              ref="sidebarRef"
              :model-value="documentStore.content"
              :file-path="documentStore.currentFilePath"
              :workspace-search-initial-query="workspaceSearchInitialQuery"
              :workspace-search-scope-dir="workspaceSearchScopeDir"
              :workspace-search-replace-status="workspaceSearchReplaceStatus"
              :workspace-search-rerun-token="workspaceSearchRerunToken"
              :workspace-search-open-replace-token="workspaceSearchOpenReplaceToken"
              @workspace-search-close="onWorkspaceSearchClose"
              @workspace-search-open-result="openWorkspaceSearchResult"
              @workspace-search-clear-scope="onWorkspaceSearchClearScope"
              @workspace-search-apply-replace="onWorkspaceSearchApplyReplace"
              @search-in-folder="onSearchInFolder"
              @locate-image="onLocateImage"
              @reorganize-asset="onReorganizeAsset"
              @select-settings="showSettingsPanel"
              @pick-workspace="() => void workspaceStore.pickWorkspace()"
              @set-active-root="handleSetActiveRoot"
            />
          </KeepAlive>
        </div>
        <div
          v-if="isZen && sidebarVisible"
          class="velo-splitter velo-splitter--zen cursor-col-resize bg-transparent"
          :class="{ 'velo-splitter-dragging': sidebarSplitter.isDragging.value }"
          @mousedown="onSplitterMouseDown"
          @dblclick="onSplitterDoubleClick"
        />
      </aside>

      <!-- 右侧主区:Island 模式下外层留白包裹画布浮岛;Zen 模式下固定展开侧栏时同步右移推挤正文,Edge Peek 临时预览不推挤 -->
      <div
        class="flex min-w-0 flex-1 flex-col pr-2 pb-2 layout-zen:p-0"
        :class="[
          { 'pl-2': !leftPanelView && !isZen },
          sidebarSnapActive
            ? 'transition-[padding-left] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'
            : 'transition-none',
        ]"
        :style="zenPinnedSidebar ? { paddingLeft: `${displaySidebarWidth + 12}px` } : undefined"
        @pointerdown="dismissZenEdgePeek"
      >
        <div class="relative flex min-h-0 min-w-0 flex-1">
          <!-- Island 侧栏拖拽热区:贴合在编辑器左边框线上,不占额外布局宽度,双击收起 -->
          <div
            v-if="leftPanelView && !isZen"
            class="velo-splitter cursor-col-resize bg-transparent"
            :class="{ 'velo-splitter-dragging': sidebarSplitter.isDragging.value }"
            @mousedown="onSplitterMouseDown"
            @dblclick="onSplitterDoubleClick"
          />

          <!-- 右侧纯白圆角画布浮岛(Island: rounded-2xl + 微描边 + 轻阴影; Zen: 无边铺满) -->
          <div
            class="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-2)] shadow-[var(--shadow-card)] layout-zen:rounded-none layout-zen:border-0 layout-zen:shadow-none"
          >
            <DiffView
              v-if="versionHistoryStore.diffViewActive"
              @restore="(snap) => void documentStore.restoreVersionContent(snap.filePath, snap.content ?? '')"
              @revert="(filePath) => void documentStore.revertUnsavedChanges(filePath)"
            />
            <template v-else>
              <Breadcrumbs
                v-if="!isZen && codeBlockReady && tabsReady && documentStore.activeId && store.showBreadcrumbs"
                :file-name="documentStore.fileName"
                :headings="headingContext"
                @reveal-heading="onBreadcrumbReveal"
              />
              <div class="flex flex-1 overflow-hidden">
                <template v-if="codeBlockReady && tabsReady && documentStore.activeId">
                  <ProseMirrorEditor
                    v-if="!documentStore.sourceMode"
                    ref="editorRef"
                    v-model:find-open="findOpen"
                    :model-value="documentStore.content"
                    :font-family="store.fontFamily"
                    :font-size="store.fontSize"
                    :dark-mode="store.darkMode"
                    :read-only="documentStore.readOnly"
                    :focus-mode="focusMode"
                    :typewriter-mode="typewriterMode"
                    @update:model-value="documentStore.setContent"
                    @heading-context-change="updateHeadingContext"
                    @open-global-search="openGlobalSearchFromFind"
                  />
                  <SourceModeEditor
                    v-else
                    ref="srcRef"
                    v-model:find-open="findOpen"
                    :model-value="documentStore.content"
                    :font-size="store.fontSize"
                    :dark-mode="store.darkMode"
                    :read-only="documentStore.readOnly"
                    :focus-mode="focusMode"
                    :typewriter-mode="typewriterMode"
                    @update:model-value="documentStore.setContent"
                    @heading-context-change="updateHeadingContext"
                    @open-global-search="openGlobalSearchFromFind"
                  />
                </template>
                <!-- 无标签空状态:WelcomeDialog 作为内联占位,提供新建 / 打开 / 最近文档入口 -->
                <WelcomeDialog
                  v-else-if="codeBlockReady && tabsReady && !documentStore.activeId"
                  :recent-files="recentFilesStore.entries"
                  :workspace-root="workspaceStore.activeRoot"
                  @create-blank="onWelcomeBlank"
                  @open-file="onWelcomeOpenFile"
                  @open-folder="openFolderAsWorkspace()"
                  @open-recent="openRecentFile"
                  @open-quick-open="openQuickOpen()"
                />
              </div>
            </template>

            <!-- Island 模式:右下悬浮状态胶囊(Zen 模式已精简迁至顶栏右上) -->
            <StatusCapsule
              v-if="!isZen && codeBlockReady && tabsReady && documentStore.activeId"
              :content="documentStore.content"
              :dirty="documentStore.dirty"
              :auto-save-enabled="documentStore.saveMode === 'auto'"
              :source-mode="documentStore.sourceMode"
              :read-only="documentStore.readOnly"
              :read-only-locked="documentStore.readOnlyLocked"
              :diff-view-active="versionHistoryStore.diffViewActive"
              @toggle-source-mode="documentStore.toggleSourceMode()"
              @toggle-read-only="documentStore.readOnly = !documentStore.readOnly"
              @open-unsaved-diff="() => void versionHistoryStore.openUnsavedDiff()"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- 统一命令面板(v0.6.2):合并原 Ctrl+P 查找文件 + Ctrl+Shift+P 命令面板。 -->
    <QuickCommandPanel
      v-if="quickCommandOpen"
      :key="quickCommandMountKey"
      :open="quickCommandOpen"
      :items="commandPaletteItems"
      :initial-query="quickCommandInitialQuery"
      @update:open="(v) => quickCommandOpen = v"
      @reveal-heading="onRevealHeading"
      @line-enter="onLineEnter"
      @line-preview="onLinePreview"
      @line-confirm="onLineConfirm"
      @line-cancel="onLineCancel"
    />

    <!-- 居中设置浮层：懒加载挂载，Teleport 到 body，Island / Zen 共用 -->
    <SettingsPage
      v-if="settingsMounted"
      :open="settingsOpen"
      :active-group-id="settingsActiveGroupId"
      @update:active-group-id="settingsActiveGroupId = $event"
      @close="closeSettings"
    />

    <!-- Toast 通知容器：右上角浮层，Teleport 到 body，不占文档流 -->
    <ToastContainer />

    <!-- 通用确认弹窗：Teleport 到 body，承载全站二选一确认 -->
    <VeloConfirmDialog />

    <!-- 图片预览 lightbox：文件树点击图片 / 资产面板右键预览共用 -->
    <ImagePreviewLightbox />

    <!-- 统一导出预览面板：内置格式切换、按格式展示独立参数与实时预览 -->
    <ExportPreviewPanel />

    <!-- Zoom 指示器：快捷键缩放时底部居中弹出，显示百分比 + 滑块 + 重置按钮 -->
    <ZoomIndicator />
  </div>
</template>

