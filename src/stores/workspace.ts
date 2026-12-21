// 工作区状态 store(v0.5.0):
//
// 从"单文件编辑器"跃迁到"目录级工作区"——一个工作区根 = 一个目录,
// 用户可在多个工作区间切换。store 持有:
//   - 当前活跃的工作区根路径(null = 没打开工作区,沿用 v0.4.x 单文件模式)
//   - 历史工作区列表(用于"切换工作区"下拉)
//   - 每个工作区的局部状态(展开的目录、上次打开的文件、上次的 sidebar tab)
//   - 当前侧边栏 tab('outline' | 'files')
//
// 持久化走 `persistence.ts:loadWorkspaces/saveWorkspaces`,本 store 内
// 落盘交给 App.vue 的 debounce watch(与 settings / outline 同款)。
// sidebarWidth 走 `editorStore` → velo-settings.json(全局粒度)。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { open as openDialog } from '@/tauri/dialog'
import { useEditorStore } from './editor'
import { WORKSPACES_VERSION } from './persistence'
import type { PersistedWorkspaces, SidebarTab, WorkspaceState, WorkspacePatch } from './persistence'
import { readSidebarTabMirror, writeSidebarTabMirror } from '@/utils/themeBoot'

// re-export 侧栏宽度边界常量,保持 App.vue 的 import 路径不变。
// canonical home 在 editorStore(全局 UI 偏好)。
export { SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX } from './editor'

function isPathInRoot(path: string, root: string): boolean {
  return path === root || path.startsWith(root + '/') || path.startsWith(root + '\\')
}

function emptyWorkspaceState(): WorkspaceState {
  // openTabs 不给默认:不持久化"未开任何标签"和"开过标签已全部关闭"是两种状态,
  // 让 normalize 时回退到 [] 已足够,这里不显式写入,保持 mock 数据紧凑。
  // sidebarWidth 走全局 editorStore(velo-settings.json),不 per-workspace 持久化。
  return { expandedDirs: [], lastFile: null, sidebarTab: 'outline', recentFiles: [] }
}

/** 最近打开文件列表上限。VSCode 同款体量,够 Ctrl+P 面板用又不至于把"其他"区挤掉。 */
const RECENT_FILES_CAP = 10

export const useWorkspaceStore = defineStore('workspace', () => {
  /** 当前活跃的工作区根路径(null = 无工作区) */
  const activeRoot = ref<string | null>(null)

  /** 启动期工作区恢复中：App.vue 在 setup 置 true、loadWorkspaces / CLI 解析完成后置 false。
   *  默认 false，避免未走 App 启动链的单测误落入骨架屏。 */
  const hydrating = ref(false)

  function setHydrating(value: boolean) {
    hydrating.value = value
  }

  /** rootPath → 局部状态。reactive 形式,深层访问触发依赖追踪。 */
  const workspaces = ref<Record<string, WorkspaceState>>({})

  /** 当前侧边栏看的 tab。初值读首帧镜像，避免启动期先闪大纲再跳回上次面板。 */
  const sidebarTab = ref<SidebarTab>(readSidebarTabMirror() ?? 'outline')

  /** editorStore 引用:sidebarWidth 现在是全局 UI 偏好,委托 editorStore。 */
  const editorStore = useEditorStore()

  /** 当前侧栏宽度(px)。全局 UI 偏好,委托 editorStore(velo-settings.json)。 */
  const sidebarWidth = computed(() => editorStore.sidebarWidth)

  /** 用户是否显式关闭了工作区(closeWorkspace)。
   *  用于区分 activeRoot=null 的两种场景:
   *  - true = 用户主动关闭,snapshotActiveForPersistence 返回 active=null(覆盖磁盘)
   *  - false = 动态窗口 / watcher 误触发,返回 active=undefined(不覆盖磁盘)
   *  setActiveRoot(非 null) 时重置为 false。 */
  let activeExplicitlyCleared = false

  /** 历史工作区根路径列表，按最近打开时间降序排序；无时间戳的旧记录按原插入逆序兜底。 */
  const knownRoots = computed<string[]>(() => {
    const entries = Object.entries(workspaces.value)
    return entries
      .map(([root, state], index) => ({
        root,
        lastOpenedAt: typeof state.lastOpenedAt === 'number' && Number.isFinite(state.lastOpenedAt)
          ? state.lastOpenedAt
          : 0,
        index,
      }))
      .sort((a, b) => {
        if (b.lastOpenedAt !== a.lastOpenedAt) return b.lastOpenedAt - a.lastOpenedAt
        return b.index - a.index
      })
      .map(item => item.root)
  })

  /** 单调递增时间戳，避免同一毫秒内连续切工作区时排序平局。 */
  let lastOpenTimestamp = 0
  function nextOpenedAt(): number {
    const now = Date.now()
    lastOpenTimestamp = now > lastOpenTimestamp ? now : lastOpenTimestamp + 1
    return lastOpenTimestamp
  }

  /** 本窗口已判定失效并移除的 root。patch merge 会按它从磁盘删 key,
   *  一直带着(不清空)以防 debounce save 与 pagehide save 竞态把死路径复活。 */
  let removedRoots: string[] = []

  /** 取当前工作区的局部状态;无活跃工作区返回空对象。 */
  const activeWorkspace = computed<WorkspaceState>(() => {
    if (!activeRoot.value) return emptyWorkspaceState()
    return workspaces.value[activeRoot.value] ?? emptyWorkspaceState()
  })

  function ensureWorkspace(root: string): WorkspaceState {
    if (!workspaces.value[root]) {
      workspaces.value[root] = emptyWorkspaceState()
    }
    return workspaces.value[root]
  }

  /**
   * 切换到指定工作区根。如果该 root 没记录过,初始化空状态。
   *
   * **sidebarTab 行为(沿用旧语义)**:用户主动切工作区时,保留当前 UI tab,
   * 同步写到新 workspace —— 用户在哪个 tab 是他当下的偏好,新工作区继承。
   * 启动期持久化 tab 由 `loadFrom` 应用,见下方。
   *
   * **sidebarWidth 行为**:全局粒度,不再随工作区切换变化。切换 root
   * 时 sidebarWidth 保持当前值(所有工作区/窗口共享一个值)。
   *
   * root=null(关闭工作区)时同样保留当前 tab —— FileTree / WorkspaceSearchPanel
   * 均有各自的无工作区空态展示，不再强行切回大纲。
   */
  function setActiveRoot(root: string | null) {
    activeRoot.value = root
    if (root) {
      activeExplicitlyCleared = false
      // 允许用户从最近列表移除后，在同一会话里重新打开同一目录而不被 patch merge 误删
      removedRoots = removedRoots.filter(r => r !== root)
      const ws = ensureWorkspace(root)
      ws.sidebarTab = sidebarTab.value
      ws.lastOpenedAt = nextOpenedAt()
    }
  }

  /** 弹原生目录选择对话框,选中后切到该工作区。取消返回 null。 */
  async function pickWorkspace(): Promise<string | null> {
    const selected = await openDialog({ directory: true, multiple: false, recursive: true })
    if (typeof selected !== 'string') return null
    setActiveRoot(selected)
    return selected
  }

  /** 关闭当前工作区,回到"无工作区"模式(仍可用单文件 open/saveAs)。 */
  function closeWorkspace() {
    setActiveRoot(null)
    // 标记为显式关闭:让 snapshotActiveForPersistence 返回 active=null(覆盖磁盘),
    // 而非 active=undefined(watcher 误触发不覆盖)。
    activeExplicitlyCleared = true
  }

  /**
   * 移除一个磁盘上已不存在的历史工作区。
   *
   * 与 closeWorkspace 的区别:后者只清 runtime active,历史记录仍留在下拉里;
   * 这里要把 workspaces 的 key 一并删掉,并让每次 patch 都从磁盘移除该 key ——
   * 多窗口 patch merge 是 merge 语义,少带一次就会把死路径复活。
   * 移除的正好是 active root 时顺带清掉磁盘 active hint,避免下次冷启动恢复死路径。
   */
  function removeRoot(root: string) {
    if (!workspaces.value[root]) return
    if (activeRoot.value === root) {
      setActiveRoot(null)
      activeExplicitlyCleared = true
    }
    delete workspaces.value[root]
    if (!removedRoots.includes(root)) removedRoots.push(root)
  }

  /**
   * 把一个目录标记为展开 / 折叠。pathSet 只为当前活跃工作区维护。
   * 无活跃工作区时静默丢弃 —— 没工作区也就没文件树展开状态。
   */
  function setDirExpanded(dirPath: string, expanded: boolean) {
    if (!activeRoot.value) return
    const ws = ensureWorkspace(activeRoot.value)
    const set = new Set(ws.expandedDirs)
    if (expanded) set.add(dirPath)
    else set.delete(dirPath)
    ws.expandedDirs = Array.from(set)
  }

  function isDirExpanded(dirPath: string): boolean {
    if (!activeRoot.value) return false
    return workspaces.value[activeRoot.value]?.expandedDirs.includes(dirPath) ?? false
  }

  /** 记录该工作区下"上次打开的文件",用于重开工作区时恢复。
   *  同时推到 recentFiles 头部 —— Ctrl+P 双分区"最近打开"段从这里读。
   *  path=null(关闭文件 / 新建未保存)不入 recent。 */
  function setLastFile(filePath: string | null) {
    if (!activeRoot.value) return
    const ws = ensureWorkspace(activeRoot.value)
    if (filePath && !isPathInRoot(filePath, activeRoot.value)) return
    ws.lastFile = filePath
    if (filePath) pushRecentFile(filePath)
  }

  /** 把 filePath 推入当前工作区 recentFiles 头部:dedupe(同路径删旧位)+ unshift + cap.
   *  无活跃工作区 no-op。直接对外暴露也无害,但目前只有 setLastFile 内部调用. */
  function pushRecentFile(filePath: string) {
    if (!activeRoot.value) return
    const ws = ensureWorkspace(activeRoot.value)
    const list = (ws.recentFiles ?? []).filter(p => p !== filePath)
    list.unshift(filePath)
    if (list.length > RECENT_FILES_CAP) list.length = RECENT_FILES_CAP
    ws.recentFiles = list
  }

  /**
   * 精确移除 Ctrl+P「最近打开」段里已确认失效的路径。
   * 索引本身会过滤死路径,但 store 里一直残留(占 cap / 反复落盘),由
   * QuickCommandPanel 刷新索引时 exists 校验后调这里清掉。
   * 不能写 activeWorkspace —— 无 activeRoot 时它返回临时空对象,写了不落盘。
   */
  function removeRecentFiles(paths: string[]) {
    if (!activeRoot.value || paths.length === 0) return
    const ws = ensureWorkspace(activeRoot.value)
    if (!ws.recentFiles?.length) return
    const removed = new Set(paths)
    ws.recentFiles = ws.recentFiles.filter(p => !removed.has(p))
  }

  /**
   * 把 oldPath 在工作区局部状态里出现的位置(expandedDirs / lastFile)
   * 全量改成 newPath。文件树跨目录拖拽 move(v0.5.1)用 —— 同盘 mv 完成后
   * 工作区记忆里所有以 oldPath 为前缀的展开目录 / lastFile 都失效,
   * 必须前缀重写,否则下次重开工作区拿旧路径恢复展开 → 节点早已不存在,
   * isDirExpanded 命中后 readDir 抛错(目录消失),整树降级到只展开根。
   *
   * 双分隔符判定(/ + \)避免引入 `sep()` 异步调用;旧值末尾 + 分隔符判 prefix,
   * 保证 `/a/b1` 不会被 `/a/b` 匹中。
   */
  /** 记录当前窗口的 openTabs + activeTab 到 active workspace。
   *  只在有 activeRoot 时生效(切回 root=null 也 no-op,不清空,
   *  与 sidebarTab / sidebarWidth 同款语义)。
   *  跨 root 的 path 自动过滤,避免"用户从 /A 工作区切到 /B 后
   *  /A 的文件路径被错误写到 /B"——App.vue 的 watcher 会传当前全部
   *  openFilePaths,store 内部按 activeRoot 裁剪。
   *  启动恢复(openPathInTab)走这套;空数组写回空数组,启动时
   *  不会误以为 openTabs 存在 vs 缺失。 */
  /** 持久化 openTabs 容量上限。
   *  openFilePaths 含重复项(`openPathInNewTab` 中键强制新开,UI 允许同 path 多 tab),
   *  但持久化层面需要 dedupe + cap 防止:
   *    1) 历史 velo-workspaces.json 已被污染(同一 path 出现 N 次)时,启动恢复
   *       `openPathsInTabs` 会把每条都 createTab → 桌面同时挂 N 个 tab → 主线程
   *       被渲染拖死;
   *    2) 用户中键狂点单个文件时,openTabs 持续 append 同一 path,落盘文件无界增长
   *       (虽然 setOpenTabsForActiveWorkspace 是 replace,但 dedupe 前每一份
   *       含重复项的 openFilePaths 落盘后会污染 velo-workspaces.json,
   *       下次启动被 openPathsInTabs 读取时再次爆炸)。
   *  50 = VSCode 同档体感,够实际用又不会失控。 */
  const OPEN_TABS_PERSIST_CAP = 50

  /** 数组去重保插入序(基础工具)。Set 写法在 V8 上对小数组够用,
   *  不为这条单独引入 lodash。 */
  function dedupePreserveOrder(arr: string[]): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const item of arr) {
      if (typeof item !== 'string' || seen.has(item)) continue
      seen.add(item)
      out.push(item)
    }
    return out
  }

  function setOpenTabsForActiveWorkspace(openTabs: string[], activeTabPath: string | null) {
    if (!activeRoot.value) return
    const root = activeRoot.value
    // 跨 root 过滤 → dedupe 保插入序(防中键狂点同一文件把同一 path
    // 重复落盘)→ cap 兜底(防 velo-workspaces.json 被污染后下次启动爆炸)。
    // 注意:openFilePaths 本身允许同 path 多 tab(openPathInNewTab 强制新开是显式语义),
    // 持久化层面丢重复项是**有意为之**——持久化只用于"重开工作区时恢复上次的标签集",
    // 重开不期望看到 5 个相同 .md 各占一个 tab,VSCode 重开也是按 path 去重。
    const filteredTabs = dedupePreserveOrder(
      (openTabs ?? []).filter(p => typeof p === 'string' && isPathInRoot(p, root)),
    ).slice(0, OPEN_TABS_PERSIST_CAP)
    const filteredActive = activeTabPath && isPathInRoot(activeTabPath, root) ? activeTabPath : null
    const ws = ensureWorkspace(root)
    ws.openTabs = filteredTabs
    ws.activeTab = filteredActive
  }

  function renamePathPrefix(oldPath: string, newPath: string) {
    if (!activeRoot.value) return
    if (oldPath === newPath) return
    const ws = ensureWorkspace(activeRoot.value)
    const oldSep1 = oldPath + '/'
    const oldSep2 = oldPath + '\\'
    ws.expandedDirs = ws.expandedDirs.map((d) => {
      if (d === oldPath) return newPath
      if (d.startsWith(oldSep1) || d.startsWith(oldSep2)) return newPath + d.slice(oldPath.length)
      return d
    })
    const lf = ws.lastFile
    if (lf === oldPath) ws.lastFile = newPath
    else if (lf && (lf.startsWith(oldSep1) || lf.startsWith(oldSep2))) {
      ws.lastFile = newPath + lf.slice(oldPath.length)
    }
    // recentFiles 同样需要前缀重写,否则 Ctrl+P 双分区里的"最近"项指向死路径
    if (ws.recentFiles?.length) {
      ws.recentFiles = ws.recentFiles.map((p) => {
        if (p === oldPath) return newPath
        if (p.startsWith(oldSep1) || p.startsWith(oldSep2)) return newPath + p.slice(oldPath.length)
        return p
      })
    }
    // openTabs / activeTab 走同款重写:文件被外部 mv 之后,持久化路径同步更新,
    // 否则下次重启按旧路径 openPathInTab 会失败(白跳一个 tab)。
    if (ws.openTabs?.length) {
      ws.openTabs = ws.openTabs.map((p) => {
        if (p === oldPath) return newPath
        if (p.startsWith(oldSep1) || p.startsWith(oldSep2)) return newPath + p.slice(oldPath.length)
        return p
      })
    }
    const at = ws.activeTab
    if (at === oldPath) ws.activeTab = newPath
    else if (at && (typeof at === 'string') && (at.startsWith(oldSep1) || at.startsWith(oldSep2))) {
      ws.activeTab = newPath + at.slice(oldPath.length)
    }
  }

  function removePathPrefix(pathPrefix: string) {
    if (!activeRoot.value) return
    const ws = ensureWorkspace(activeRoot.value)
    ws.expandedDirs = ws.expandedDirs.filter(d => !isPathInRoot(d, pathPrefix))
    if (ws.lastFile && isPathInRoot(ws.lastFile, pathPrefix)) ws.lastFile = null
    if (ws.recentFiles?.length) {
      ws.recentFiles = ws.recentFiles.filter(p => !isPathInRoot(p, pathPrefix))
    }
    // openTabs / activeTab 同款裁剪(目录被删 → 落入该目录的 tab 文件也已无法恢复)。
    if (ws.openTabs?.length) {
      ws.openTabs = ws.openTabs.filter(p => !isPathInRoot(p, pathPrefix))
    }
    if (ws.activeTab && isPathInRoot(ws.activeTab as string, pathPrefix)) ws.activeTab = null
  }

  function setSidebarTab(tab: SidebarTab) {
    sidebarTab.value = tab
    writeSidebarTabMirror(tab)
    if (activeRoot.value) {
      const ws = ensureWorkspace(activeRoot.value)
      ws.sidebarTab = tab
    }
  }

  /** 侧栏宽度变更:clamp 后委托 editorStore.setSidebarWidth(全局粒度)。 */
  function setSidebarWidth(width: number) {
    // 单一阈值语义:[SIDEBAR_WIDTH_MIN, MAX] 都是合法稳定值;
    // App.vue 的 onCommit 已经先判了 `n >= SIDEBAR_WIDTH_MIN` 才调本函数,
    // 这里 clamp 是双层防御(防止其它调用点 / 旧 JSON 直接传 < MIN 的值)。
    editorStore.setSidebarWidth(width)
  }

  function normalizeWorkspaceState(v: WorkspaceState): WorkspaceState {
    const state: WorkspaceState = {
      expandedDirs: Array.isArray(v.expandedDirs) ? [...v.expandedDirs] : [],
      lastFile: v.lastFile ?? null,
      sidebarTab: v.sidebarTab ?? 'outline',
      recentFiles: Array.isArray(v.recentFiles) ? [...v.recentFiles] : [],
      // openTabs dedupe + cap:历史 v4 JSON 可能被污染(同 path 出现 N 次),
      // normalize 直接清洗,避免 openPathsInTabs 拿到脏数据后批量 createTab 把主线程拖死。
      openTabs: Array.isArray(v.openTabs) ? dedupePreserveOrder(v.openTabs).slice(0, OPEN_TABS_PERSIST_CAP) : [],
      activeTab: typeof v.activeTab === 'string' ? v.activeTab : null,
    }
    if (typeof v.lastOpenedAt === 'number' && Number.isFinite(v.lastOpenedAt)) {
      state.lastOpenedAt = v.lastOpenedAt
    }
    return state
  }

  /** 启动时从磁盘灌入(覆盖现有)。**只有 restoreActive=true 的路径**会把持久化的
   *  sidebarTab 应用到当前 UI;动态窗口只加载 known roots 和 per-root state。
   *
   *  数据迁移已由 migrateWorkspacesIfNeeded 在启动时完成,loadFrom 只处理当前版本 JSON。 */
  function loadFrom(data: PersistedWorkspaces, options: { restoreActive?: boolean } = {}) {
    const restoreActive = options.restoreActive ?? true
    activeExplicitlyCleared = false // 启动恢复重置标记,避免上一会话残留
    removedRoots = []
    const ws: Record<string, WorkspaceState> = {}
    let maxOpenedAt = 0
    for (const [k, v] of Object.entries(data.workspaces)) {
      const normalized = normalizeWorkspaceState(v)
      ws[k] = normalized
      if (normalized.lastOpenedAt && normalized.lastOpenedAt > maxOpenedAt) {
        maxOpenedAt = normalized.lastOpenedAt
      }
    }
    lastOpenTimestamp = maxOpenedAt
    workspaces.value = ws
    if (restoreActive && data.active && workspaces.value[data.active]) {
      activeRoot.value = data.active
      const w = workspaces.value[data.active]
      if (w.sidebarTab) {
        const resolved: SidebarTab = w.sidebarTab === 'assets' ? 'outline' : w.sidebarTab
        sidebarTab.value = resolved
        writeSidebarTabMirror(resolved)
      }
    }
    else if (restoreActive) {
      setActiveRoot(null)
    }
    else {
      activeRoot.value = null
    }
  }

  function snapshotWorkspaceState(v: WorkspaceState): WorkspaceState {
    return normalizeWorkspaceState(v)
  }

  function snapshotActiveForPersistence(): WorkspacePatch {
    const active = activeRoot.value
    return {
      // 有 active workspace → 写入路径(string)
      // 无 active workspace + 用户显式关闭 → null(覆盖磁盘,下次冷启动不恢复)
      // 无 active workspace + watcher 误触发 → undefined(不覆盖磁盘已有 active)
      active: active ?? (activeExplicitlyCleared ? null : undefined),
      workspaces: active && workspaces.value[active]
        ? { [active]: snapshotWorkspaceState(workspaces.value[active]) }
        : {},
      removedRoots: [...removedRoots],
    }
  }

  /** 落盘前取全量深拷贝,防止后续 mutation 渗到快照。 */
  function snapshot(): PersistedWorkspaces {
    const ws: Record<string, WorkspaceState> = {}
    for (const [k, v] of Object.entries(workspaces.value)) {
      ws[k] = snapshotWorkspaceState(v)
    }
    return {
      version: WORKSPACES_VERSION,
      active: activeRoot.value,
      workspaces: ws,
    }
  }

  return {
    activeRoot,
    hydrating,
    setHydrating,
    workspaces,
    sidebarTab,
    sidebarWidth,
    knownRoots,
    activeWorkspace,
    setActiveRoot,
    pickWorkspace,
    closeWorkspace,
    removeRoot,
    setDirExpanded,
    isDirExpanded,
    setLastFile,
    removeRecentFiles,
    setOpenTabsForActiveWorkspace,
    renamePathPrefix,
    removePathPrefix,
    setSidebarTab,
    setSidebarWidth,
    loadFrom,
    snapshot,
    snapshotActiveForPersistence,
  }
})
