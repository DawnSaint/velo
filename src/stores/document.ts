import { ref, computed, markRaw } from 'vue'
import { defineStore } from 'pinia'
import { t, interpolateSegments } from '@/i18n'
import { open as openDialog, save as saveDialog } from '@/tauri/dialog'
import { useConfirmStore } from '@/stores/confirm'
import { readTextFile, writeTextFile, watch, type UnwatchFn } from '@/tauri/fs'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { MARKDOWN_DIALOG_FILTERS } from '@/utils/markdownPath'
import { useRecentFilesStore } from './recentFiles'
import { useNotifyStore } from './notify'
import {
  saveDraft as saveDraftToFs,
  loadDraft as loadDraftFromFs,
  deleteDraft as deleteDraftFromFs,
  saveVersionSnapshot,
  type PersistedSettings,
  type SnapshotTrigger,
} from './persistence'
import { useWorkspaceStore } from './workspace'
import { useEditorStore } from './editor'
import { useVersionHistoryStore } from './versionHistory'
import { fromMarkdown, toMarkdown } from '@/components/ProseMirrorEditor/editor/markdownIO'
import {
  invalidateBlockCache,
  parseMarkdownForDoc,
  serializeDocIncremental,
} from '@/components/ProseMirrorEditor/editor/blockSerializer'
import { schema as pmSchema } from '@/components/ProseMirrorEditor/editor/schema'
import { formatError } from '@/utils/formatError'

// macOS overlay 标题栏(titleBarStyle: Overlay)会居中显示 title 文本,
// 与自定义 header 的菜单按钮 / tab 页重叠。设为空字符串可隐藏标题栏文本
import { isMacOS } from '@/utils/platform'


/**
 * 单个文档(标签)的可变状态。documentStore 持有 `documents: Map<id, DocState>`
 * + `activeId` 实现多标签;对外仍暴露 `content` / `currentFilePath` / `dirty` 等
 * computed 代理到 active doc,使历史消费方无需改动。
 *
 * `sourceMode` / `autoSave*` / `draftScope` / `focusRequestToken` / 草稿恢复列表
 * 是窗口级全局状态,留在 store 根,不下沉到 DocState。
 *
 * `pmState` / `cmState` / `scrollTop` 是「切标签保留 undo/滚动/光标」用的缓存槽;
 * 赋值时必须用 `markRaw` 包裹(EditorState / CM6 state 不可深响应化)。
 */
interface DocState {
  id: string
  content: string
  /** 磁盘基线;dirty = content !== lastSavedContent。只在 load/save/saveAs/recoverDraft 推进 */
  lastSavedContent: string
  currentFilePath: string | null
  /** sample 等无磁盘实体文件时的虚拟标题;有则 fileName 优先用它 */
  virtualFileName: string | null
  /** 装载时锁定(sample 锁 true,真实文件 false);锁住时用户翻不动 readOnly */
  readOnlyLocked: boolean
  /** 用户主动翻的 readOnly(StatusBar / Ctrl+Shift+R);effective = userReadOnly || readOnlyLocked */
  userReadOnly: boolean
  /** 该文档自己的 fs:watch 句柄;每个标签各自监听自己的文件 */
  unwatch: UnwatchFn | null
  externalCheckInFlight: boolean
  // 切标签保留 undo/滚动/光标 的缓存槽
  pmState?: unknown
  cmState?: unknown
  scrollTop?: number
  /** Phase 1 建壳后尚未完成 Phase 2 读盘装载时为 true，供大纲 / 版本历史等侧栏保持骨架屏。 */
  contentLoading?: boolean
  /**
   * loadContentInto 解析出的 PM Node,供 EditorInner 一次性消费,
   * 跳过 modelValue watch / useProseMirror 里的冗余 fromMarkdown 调用(C0)。
   * markRaw 包裹;consume 后置 undefined。
   */
  pendingPmDoc?: unknown
  /**
   * 外部修改检测的「磁盘原文 → canonical」memo。
   * checkExternalChange 每次都要把 disk 过一遍 fromMarkdown + toMarkdown 才能与
   * canonical 基线比,而 window focus 兜底检查时磁盘通常没变 —— 命中即省掉整趟
   * 双往返。key 是 disk 原文,与基线推进无关,不需要在各保存入口同步。
   */
  externalCanonicalCache?: { raw: string; canonical: string }
}

let docIdSeq = 0
function nextDocId(): string {
  return `doc-${++docIdSeq}`
}

function newBlankDoc(id: string): DocState {
  return {
    id,
    content: '',
    lastSavedContent: '',
    currentFilePath: null,
    virtualFileName: null,
    readOnlyLocked: false,
    userReadOnly: false,
    unwatch: null,
    externalCheckInFlight: false,
  }
}

export const useDocumentStore = defineStore('document', () => {
  // 多标签核心:documents 是标签集合(插入序保序),activeId 是当前标签
  const documents = ref<Map<string, DocState>>(new Map())
  const activeId = ref<string>('')

  // ===== 窗口级全局状态(不下沉到 DocState)=====
  const sourceMode = ref(false)
  const autoSaveEnabled = ref(false)
  const autoSaveOnBlur = ref(false)
  // newDoc 的「显式切换意图」信号;全局(EditorInner watch)
  const focusRequestToken = ref(0)
  // 切标签信号;用来触发 EditorInner 恢复缓存 state
  const tabSwitchToken = ref(0)
  // 用户显式打开/切回文档信号(含点击当前已激活文档路径),用于唤醒编辑器并退回设置页/Diff 视图
  const docActivateToken = ref(0)

  function isZenLayout(): boolean {
    return useEditorStore().shellLayout === 'zen'
  }

  function activeDoc(): DocState | undefined {
    return documents.value.get(activeId.value)
  }

  /** 确保有一个活动 doc;没有就创建一个空白标签(主要用于测试 / 未 init 路径,
   *  生产里 App.vue setup 顶层已 init('') 创建首个标签,此分支不会触发)。 */
  function ensureActiveDoc(): DocState {
    let d = activeDoc()
    if (!d) {
      d = newBlankDoc(nextDocId())
      documents.value.set(d.id, d)
      activeId.value = d.id
    }
    return d
  }

  function docFileName(d: DocState): string {
    if (d.virtualFileName) return d.virtualFileName
    return d.currentFilePath
      ? d.currentFilePath.split(/[\\/]/).pop() ?? t('common.untitled')
      : t('common.untitled')
  }

  // ===== 向后兼容的 computed 代理(指向 active doc)=====
  // content / currentFilePath 设成可写:历史调用方(含测试)有直接赋值习惯,
  // set 时写回 active doc 的字段(等价于直接动 ref,但不走 syncTitle/loadContent)。
  const content = computed({
    get: () => activeDoc()?.content ?? '',
    set: (v) => {
      const d = ensureActiveDoc()
      d.content = v
    },
  })
  const currentFilePath = computed({
    get: () => activeDoc()?.currentFilePath ?? null,
    set: (v) => {
      const d = activeDoc()
      if (d) d.currentFilePath = v
    },
  })
  const dirty = computed(() => {
    const d = activeDoc()
    return d ? d.content !== d.lastSavedContent : false
  })
  /** 磁盘基线(只读);用于版本历史 diff old 方,即使无已保存快照也能正确展示未保存修改 */
  const lastSavedContent = computed(() => activeDoc()?.lastSavedContent ?? '')
  const readOnlyLocked = computed(() => activeDoc()?.readOnlyLocked ?? false)
  const readOnly = computed({
    get: () => {
      const d = activeDoc()
      return d ? d.userReadOnly || d.readOnlyLocked : false
    },
    set: (v) => {
      const d = activeDoc()
      // readOnlyLocked 时尊重锁(sample 不能被翻回可编辑),setter 静默 no-op
      if (!d || d.readOnlyLocked) return
      d.userReadOnly = v
    },
  })
  const virtualFileName = computed({
    get: () => activeDoc()?.virtualFileName ?? null,
    set: (v) => {
      const d = activeDoc()
      if (d) d.virtualFileName = v
    },
  })
  const fileName = computed(() => {
    const d = activeDoc()
    return d ? docFileName(d) : t('common.untitled')
  })
  /** 业务逻辑判空依据：无磁盘路径且无虚拟文件名即为未命名文档，禁止用展示文案 '未命名' 比对。 */
  const isUntitled = computed(() => {
    const d = activeDoc()
    return !d || (!d.currentFilePath && !d.virtualFileName)
  })

  /** 标签条 UI 用的标签列表(插入序);每项含 id / 标题 / dirty / 只读锁 / 是否激活 */
  const tabs = computed(() => {
    const aid = activeId.value
    return [...documents.value.values()].map(d => ({
      id: d.id,
      fileName: docFileName(d),
      dirty: d.content !== d.lastSavedContent,
      readOnlyLocked: d.readOnlyLocked,
      active: d.id === aid,
    }))
  })

  /** 所有"有磁盘实体"的标签路径(插入序 = 标签条从左到右)。
   *  空白未命名 / sample / 草稿恢复失败等无 currentFilePath 的 doc 被过滤掉。
   *  允许同一 path 出现多次(中键 or openPathInNewTab 强制新开,VSCode 同款)。
   *  v0.6.x 启动恢复 + 标签持久化用——由 workspaceStore.setOpenTabsForActiveWorkspace
   *  写回 velo-workspaces.json。 */
  const openFilePaths = computed<string[]>(() => {
    const out: string[] = []
    for (const d of documents.value.values()) {
      if (d.currentFilePath) out.push(d.currentFilePath)
    }
    return out
  })

  /** 「干净的空白未命名标签」判断:活动标签无 path + 未编辑 + 内容是空白('')。
   *  开文件 / 装载 sample / newDoc 时复用它,避免留一串空标签(典型:启动 init 的空白标签)。
   *  内容必须是真空白(不是 'hello world' 这种有内容的干净未命名文档)—— 否则 newDoc 会吞掉它。 */
  function isPristineBlank(d: DocState | undefined): d is DocState {
    return !!d && !d.currentFilePath
      && d.content === d.lastSavedContent
      && d.content === ''
  }

  function toggleSourceMode() {
    sourceMode.value = !sourceMode.value
  }


  // 缓存上一次写进原生 title bar 的字符串。setContent 每次按键都调
  // syncTitle,但 dirty 状态在编辑过程中通常保持不变(只有 clean ↔ dirty
  // 切换、fileName 变化时才真变),所以绝大多数调用算出的 title 跟上次一样。
  // 拿一个 module-local 字符串比一比,相等就跳过 setTitle IPC —— 之前每个
  // 键击都触发一次跨进程调用,长会话下 IPC 通道很吵。
  let lastTitle = ''

  function syncTitle() {
    const d = activeDoc()
    const name = d ? docFileName(d) : t('common.untitled')
    // 自动保存模式下不在标题栏显示 dirty 标记 —— save() 同步推进 lastSavedContent
    // 导致 dirty 反复横跳,标题栏 • 忽闪忽闪割裂感强。
    const isDirty = (d && !autoSaveEnabled.value) ? d.content !== d.lastSavedContent : false
    // macOS overlay 标题栏隐藏 title 文本(见文件顶部 isMacOS 注释)。
    // 非 macOS 保留完整标题(Windows 任务栏 / Linux 窗口列表需要)。
    const next = isMacOS ? '' : `${name}${isDirty ? ' •' : ''} - Velo Editor`
    if (next === lastTitle) return
    lastTitle = next
    // 浏览器(纯 vite dev,无 Tauri)环境下 getCurrentWindow()
    // 访问 window.__TAURI_INTERNALS__.metadata 同步抛 TypeError。`void expr`
    // 只丢弃返回值,不捕同步异常 —— 导致整个组件渲染失败、浏览器白屏(Tauri 里正常)。
    try {
      void getCurrentWindow().setTitle(next)
    }
    catch {
      // 非 Tauri 环境:没原生 title bar,跳过即可
    }
  }

  // ========== 外部修改监听(每个 DocState 各自监听自己的文件)==========
  //
  // fs:watch 把"文件被改动"信号丢给 checkExternalChange(d);自己写的会被
  // lastSavedContent 比对过滤掉。重入保护(每 doc 一个 flag)避免一次 burst
  // 触发多个 confirm。

  async function stopWatch(d: DocState) {
    if (!d.unwatch) return
    try { await d.unwatch() }
    catch (e) { console.warn('停止文件监听失败', e) }
    d.unwatch = null
  }

  async function startWatchOf(d: DocState, path: string) {
    await stopWatch(d)
    try {
      // delayMs: notify-rs 把短时间内的多次事件合并成一次回调
      d.unwatch = await watch(
        path,
        () => { void checkExternalChange(d) },
        { delayMs: 100 },
      )
    }
    catch (e) {
      console.error('文件监听启动失败', e)
    }
  }

  /**
   * 主动检查某个 doc 在磁盘上是否被改过。
   * — fs 监听回调里调一次(传具体 doc)
   * — App.vue 在 window focus 时调一次(默认 active doc,fallback 覆盖 notify-rs 漏报)
   */
  async function checkExternalChange(d: DocState = activeDoc()!): Promise<void> {
    if (!d) return
    const path = d.currentFilePath
    if (!path) return
    if (d.externalCheckInFlight) return
    d.externalCheckInFlight = true
    try {
      let disk: string
      try {
        disk = await readTextFile(path)
      }
      catch (e) {
        console.warn(`「${docFileName(d)}」无法读取，可能已被删除或重命名`, e)
        return
      }
      // 我们自己写的（save/saveAs 写完会推进 lastSavedContent）
      if (disk === d.lastSavedContent) return
      // loadContentInto 把磁盘内容过一遍 markdownIO 取 canonical 形式,
      // lastSavedContent / content 都是 canonical;但磁盘原文可能与 canonical
      // 不字节相等(多余空行 / whitespace normalize 等)。save() 写的是 canonical,
      // 写完后 disk === lastSavedContent 走上面的 fast path;但**未保存**时
      // disk 是 raw 原文,lastSavedContent 是 canonical → 直接比会误判"外部修改"。
      // 解法:exact match 失败后,把 disk 也 canonicalize 再比一次。
      // 双往返(full parse + full stringify)是这条路径的主要开销,disk 未变时
      // 直接复用上次的 canonical 结果 —— 典型场景是窗口 focus 兜底检查。
      let canonicalDisk: string
      if (d.externalCanonicalCache?.raw === disk) {
        canonicalDisk = d.externalCanonicalCache.canonical
      } else {
        canonicalDisk = toMarkdown(fromMarkdown(disk, pmSchema))
        d.externalCanonicalCache = { raw: disk, canonical: canonicalDisk }
      }
      if (canonicalDisk === d.lastSavedContent) return
      // 磁盘内容已经和编辑器里的一致（比如别人重写为同样内容）：只刷新基线
      // raw match（disk 与 content 字节相等）或 canonical match（disk 非 canonical
      // 但 canonicalize 后与 canonical content 一致）
      if (disk === d.content) {
        d.lastSavedContent = disk
        return
      }
      if (canonicalDisk === d.content) {
        d.lastSavedContent = canonicalDisk
        return
      }
      // 真的有外部修改
      const isDirty = d.content !== d.lastSavedContent
      if (!isDirty) {
        // 干净：直接重载，不打扰用户
        loadContentInto(d, disk, path)
        useNotifyStore().info(t('shell.document.externalReloaded', { name: docFileName(d) }))
        return
      }
      const reload = await useConfirmStore().ask({
        title: t('shell.document.externalModifiedTitle'),
        message: t('shell.document.externalModifiedMessage'),
        detail: path,
        confirmText: t('shell.document.reload'),
        cancelText: t('shell.document.keepCurrent'),
        kind: 'danger',
      })
      if (reload) loadContentInto(d, disk, path)
    }
    finally {
      d.externalCheckInFlight = false
    }
  }

  /**
   * 编辑器把当前 markdown 回写进 store —— 也是 v-model 的 update 钩子。
   *
   * 注意:这里**不**更新 lastSavedContent。基线只在 loadContent / save /
   * recoverDraft 里推进。之前用 echosToAccept 计数器让编辑器回吐的
   * "规范化版本"推进基线,但计数器没法区分"编辑器 echo"和"用户真实编辑"
   * —— 如果用户恰好在 echo 到达前敲了键,那次编辑会被误吞成 echo,
   * 把 lastSavedContent 推向新内容。后果:切窗口失焦再 focus 时
   * checkExternalChange 看到 disk(旧) !== lastSavedContent(新) !== content(新),
   * dirty=true,于是弹出"文件在编辑器外被修改"的误报。
   */
  function setContent(v: string) {
    const d = activeDoc()
    if (d) d.content = v
    void syncTitle()
  }

  /**
   * 按标签 id 回写内容。切标签时 activeId 已指向新标签,但编辑器待回写的
   * markdown 属于即将离开的旧标签 —— 走 setContent 会串到新标签上。
   */
  function setContentForDoc(docId: string, v: string) {
    const d = documents.value.get(docId)
    if (d) d.content = v
  }

  /** App.vue 在 setup 阶段调用一次,创建首个(空白)标签 */
  function init(initial: string) {
    // 幂等:HMR / 二次调用时已有标签则不重建
    if (documents.value.size > 0) return
    const d = newBlankDoc(nextDocId())
    d.content = initial
    d.lastSavedContent = initial
    documents.value.set(d.id, d)
    activeId.value = d.id
    void syncTitle()
  }

  /** 把内容装载到指定 doc,并把它视作磁盘基线。
   * 第三个参数 `readOnlyLocked` 控制锁:sample 装载时传 true(永久只读),
   * 真实文件 / 新建文档传 false(用户可自由翻)。装载时同时重置 `userReadOnly`
   * —— 切到新文件相当于"新的开始",用户之前的偏好不应该带过来。 */
  /**
   * 行数超过此阈值时跳过 canonical round-trip(toMarkdown),直接用 raw 内容。
   * 取舍:非 canonical 文件(CRLF / 多余空行)打开后 type+delete dirty 不归零,
   * 但大文档下 toMarkdown 耗时 100–300ms,不值得为边缘 dirty 场景买单。
   */
  /**
   * 行数超过此阈值时延迟同步 fromMarkdown(C3:让浏览器先 paint loading 遮罩,
   * 由 EditorInner 在双 rAF 后调 parseMarkdownForDocAsync)。
   */
  const LARGE_DOC_DEFER_PARSE_THRESHOLD = 2000

  function loadContentInto(d: DocState, c: string, path: string | null, readOnlyLocked_ = false) {
    d.currentFilePath = path
    // 切换到真实文件时清掉虚拟名(sample 装载后由 caller 单独 setVirtualFileName)
    d.virtualFileName = null
    d.readOnlyLocked = readOnlyLocked_
    d.userReadOnly = false
    // 内容整体替换:旧块缓存与原文切片基线全部失效,外部检测的 disk memo 也换了基线。
    invalidateBlockCache(d.id)
    d.externalCanonicalCache = undefined

    // 始终以磁盘原文(raw)作为 content 与 lastSavedContent 基线,打开零静默改写:
    // - 小文档(≤ 2000 行):同步解析一次(C0)存入 pendingPmDoc,同时按 mdast position
    //   建立块级原文切片基线(RawDocBaseline)—— 后续编辑仅序列化脏块,净块与净空行
    //   间隙逐字节复用原文切片;Undo / 删回原状时经 PMNode.eq 还原原文切片使 dirty 归零。
    // - 大文档(> 2000 行):跳过同步 parse(C3),由 EditorInner 在双 rAF 后走 Worker
    //   异步解析并建立同一份块级原文切片基线。
    if ((c ?? '').split('\n').length > LARGE_DOC_DEFER_PARSE_THRESHOLD) {
      d.pendingPmDoc = undefined
    }
    else {
      const pmDoc = parseMarkdownForDoc(c, pmSchema, d.id)
      d.pendingPmDoc = markRaw(pmDoc)
    }
    d.content = c
    d.lastSavedContent = c
    d.contentLoading = false

    // 内容已外部替换 → Step 3 的 cached editor state 失效,切回时重建
    d.pmState = undefined
    d.cmState = undefined
    d.scrollTop = undefined
    void syncTitle()
    // 切换文件 / 新建:重建监听
    if (path) void startWatchOf(d, path)
    else void stopWatch(d)
  }

  /** 装载到 active doc 的快捷入口(等价 loadContentInto(activeDoc, ...))。
   *  无活动 doc 时自动创建一个(测试 / 未 init 路径)。 */
  function loadContent(c: string, path: string | null, readOnlyLocked_ = false) {
    const d = ensureActiveDoc()
    loadContentInto(d, c, path, readOnlyLocked_)
  }

  /** active doc 脏盘时弹通用确认框,true=用户同意放弃,可继续覆盖 */
  async function confirmDiscardIfDirty(): Promise<boolean> {
    const d = activeDoc()
    if (!d || d.content === d.lastSavedContent) return true
    return await useConfirmStore().ask({
      title: t('shell.document.unsavedChangesTitle'),
      message: t('shell.document.discardMessage', { name: docFileName(d) }),
      detail: d.currentFilePath ?? undefined,
      confirmText: t('shell.document.discardChanges'),
      cancelText: t('shell.document.continueEditing'),
      kind: 'danger',
    })
  }

  /** 只读提示:提供快捷「另存为」入口 */
  function notifyReadOnly(d: DocState) {
    useNotifyStore().warning(
      interpolateSegments(t('shell.document.readOnlySampleToast'), {
        saveAs: { label: t('shell.fileMenu.saveAs'), onClick: () => { void saveAsDoc(d) } },
      }),
    )
  }

  /** 只读模式下禁止写入磁盘 */
  function guardReadOnly(): boolean {
    const d = activeDoc()
    if (d && (d.userReadOnly || d.readOnlyLocked)) {
      notifyReadOnly(d)
      return true
    }
    return false
  }

  /**
   * 打开一个文件到 active doc。readTextFile 抛错(文件不存在 / 无权限 / 网络盘断)时,
   * 弹原生 message 告知用户,**不**调 loadContent —— 不污染当前编辑器状态。
   *
   * 这是 CLI 启动路径(`App.vue` 冷启动 / 二次启动 cli-args)唯一能反馈
   * "打开失败"的地方:这两处都是 `void openPath(...)` fire-and-forget,
   * 不在 store 内 catch 就会变成 unhandled rejection,用户看不到任何提示,
   * 会以为启动正常只是文件不存在。
   *
   * 现状:openPathInTab 负责复用/新开标签(已开则 switchTab / 未开则 createTab+load)。
   */
  async function openPath(path: string): Promise<boolean> {
    try {
      const c = await readTextFile(path)
      loadContent(c, path)
      useRecentFilesStore().push(path)
      return true
    }
    catch (e) {
      console.error('打开文件失败', path, e)
      useNotifyStore().error(t('shell.document.openFailed', { path, error: formatError(e) }))
      return false
    }
  }

  async function open() {
    const selected = await openDialog({
      multiple: false,
      directory: false,
      filters: MARKDOWN_DIALOG_FILTERS,
    })
    if (typeof selected === 'string') {
      await openPathInTab(selected)
    }
  }

  /**
   * 多标签打开入口:已开则切到该标签;未开则新开标签(或复用干净的未命名标签)。
   * 不弹当前活动标签的脏盘确认 —— 新文件走新标签,旧标签原样保留。
   * readTextFile 抛错时弹原生 message,**不**创建空标签。
   *
   * `opts.silent=true` 走"启动恢复"语义:readTextFile 抛错时只 console.warn 不弹原生
   * message —— 启动期连弹几个错误框会让用户以为 app 出问题,而且本次任务的"启动
   * 恢复持久 openTabs"上下文下,极少数被外部删的文件失败不应阻塞其他标签的装载。
   * 该参数不会影响其它行为(已开复用 / 新开 / 装载 / 切到该标签)。
   */
  /** Zen 单文档模式下替换当前文档前的脏盘守卫：开启自动保存且有路径时先静默落盘，仍脏则弹确认框。 */
  async function confirmOrSaveBeforeZenReplace(d: DocState | undefined): Promise<boolean> {
    if (!d || d.content === d.lastSavedContent) return true
    if (autoSaveEnabled.value && d.currentFilePath && !d.userReadOnly && !d.readOnlyLocked) {
      const saved = await saveDoc(d, 'auto')
      if (saved) return true
    }
    const ok = await useConfirmStore().ask({
      title: t('shell.document.unsavedChangesTitle'),
      message: t('shell.document.switchDiscardMessage', { name: docFileName(d) }),
      detail: d.currentFilePath ?? undefined,
      confirmText: t('shell.document.discardChanges'),
      cancelText: t('shell.document.continueEditing'),
      kind: 'danger',
    })
    return !!ok
  }

  /** 清理非当前激活的干净后台标签(从 Island 切换到 Zen 单文档模式时静默收敛标签集)。 */
  function pruneCleanInactiveTabs(): void {
    for (const d of [...documents.value.values()]) {
      if (d.id === activeId.value) continue
      if (d.content !== d.lastSavedContent) continue
      void stopWatch(d)
      void clearDraftForDoc(d)
      invalidateBlockCache(d.id)
      documents.value.delete(d.id)
    }
  }

  /** Zen 模式下以新文档替换当前活动文档(生成新 docId 隔离 echo 与编辑器缓存，销毁旧文档实例)。 */
  async function replaceActiveDocInZen(c: string, path: string | null, readOnlyLocked_ = false): Promise<void> {
    const prev = activeDoc()
    const newId = createTab()
    const nextDoc = documents.value.get(newId)
    if (nextDoc) loadContentInto(nextDoc, c, path, readOnlyLocked_)
    activeId.value = newId
    tabSwitchToken.value++
    if (prev && prev.id !== newId) {
      await stopWatch(prev)
      await clearDraftForDoc(prev)
      invalidateBlockCache(prev.id)
      documents.value.delete(prev.id)
    }
    pruneCleanInactiveTabs()
    docActivateToken.value++
    void syncTitle()
  }

  async function openPathInTab(path: string, opts: { silent?: boolean } = {}): Promise<boolean> {
    if (isZenLayout()) {
      const cur = activeDoc()
      if (cur?.currentFilePath === path) {
        docActivateToken.value++
        useRecentFilesStore().push(path)
        return true
      }
      const existingBg = findTabByPath(path)
      if (existingBg && existingBg !== activeId.value) {
        if (!(await confirmOrSaveBeforeZenReplace(cur))) return false
        if (cur) {
          await stopWatch(cur)
          await clearDraftForDoc(cur)
          invalidateBlockCache(cur.id)
          documents.value.delete(cur.id)
        }
        switchTab(existingBg)
        pruneCleanInactiveTabs()
        docActivateToken.value++
        useRecentFilesStore().push(path)
        return true
      }
      if (!(await confirmOrSaveBeforeZenReplace(cur))) return false
      let c: string
      try {
        c = await readTextFile(path)
      }
      catch (e) {
        if (opts.silent) {
          console.warn(`[tabs-restore] skip ${path}: ${formatError(e)}`)
        }
        else {
          console.error('打开文件失败', path, e)
          useNotifyStore().error(t('shell.document.openFailed', { path, error: formatError(e) }))
        }
        return false
      }
      await replaceActiveDocInZen(c, path)
      useRecentFilesStore().push(path)
      return true
    }

    const existing = findTabByPath(path)
    if (existing) {
      switchTab(existing)
      docActivateToken.value++
      useRecentFilesStore().push(path)
      return true
    }
    let c: string
    try {
      c = await readTextFile(path)
    }
    catch (e) {
      if (opts.silent) {
        // 启动恢复:失踪文件属于可预期的情况(用户上次没正常关 app + 文件被外部删),
        // console.warn 写明路径 + 错误原因,方便 DevTools 排查。
        console.warn(`[tabs-restore] skip ${path}: ${formatError(e)}`)
      }
      else {
        console.error('打开文件失败', path, e)
        useNotifyStore().error(t('shell.document.openFailed', { path, error: formatError(e) }))
      }
      return false
    }
    // 复用干净的未命名标签(启动 init 空白),否则新开
    if (!isPristineBlank(activeDoc())) {
      const id = createTab()
      switchTab(id)
    }
    loadContent(c, path)
    docActivateToken.value++
    useRecentFilesStore().push(path)
    return true
  }

  /**
   * 批量并行打开多个文件到多标签(v0.6.x,启动恢复专用)。两条关键差异 vs
   * 多次串行 `openPathInTab`:
   * 1. **IO 并行**:第一阶段 `Promise.all(readTextFile × N)`,N 个文件并发
   *    读盘 —— 串行读会让 N 个标签肉眼可见地"一个个出现",网络盘 / 慢盘尤甚。
   * 2. **commit 同步**:第二阶段顺序循环把读到的内容一次性塞进 `documents` Map
   *    (无 await),所有 reactive 触发都在同一 microtask 内被 Vue 合并成一次
   *    update,TabBar 也只重渲一次。
   *
   * 复用 init 留下的空白未命名标签:`isPristineBlank(activeDoc()) && !consumed`
   * 只允许第一个 path 复用(后续都新开)—— 与 `openPathInTab` 的"已开复用 / 未开
   * 新开"语义对齐,只是这里不能依赖串行 await 之间的 active 状态变化,必须显式
   * 跟踪 consumed 标记。
   *
   * `opts.silent=true`:readTextFile 失败 → 仅 `console.warn`,不弹原生 message
   * (启动期连弹错误框会吓到用户)。失败 path 不进入 `restored` 列表。
   * `opts.silent=false`(默认):失败顺次 `await message` 弹原生错误框,与单文件
   * `openPathInTab` 行为一致。
   *
   * 返回成功装载的 path 列表(顺序与输入一致),供 caller 决定最终 switchTab 目标。
   */
  async function openPathsInTabs(
    paths: string[],
    opts: { silent?: boolean } = {},
  ): Promise<string[]> {
    if (paths.length === 0) return []
    // 启动恢复期 dedupe 兜底:持久化的 openTabs 历史版本可能含重复项(同 path 多 tab),
    // 批量恢复时不去重会把同一文件 createTab 多次 → 主线程被 TabBar 渲染拖死,
    // 表现为"dev 进入卡死什么也点不了 + devtools 打不开"。
    // 这里走最朴素的按字符串去重(保插入序),不动 workspaceStore 的 dedupe 逻辑
    // —— workspace 落盘层已经处理,这里是最后一道保险。重复项的 first 胜出,
    // 顺序与输入一致。
    const seen = new Set<string>()
    const dedupedPaths: string[] = []
    for (const p of paths) {
      if (typeof p !== 'string' || !p || seen.has(p)) continue
      seen.add(p)
      dedupedPaths.push(p)
    }
    // 第一阶段:IO 并行。失败先收集,不抛、不弹窗 —— 留给 commit 阶段按 opts 处理。
    const reads = await Promise.all(dedupedPaths.map(async (p) => {
      try {
        const c = await readTextFile(p)
        return { p, c, err: null as unknown }
      }
      catch (err) {
        return { p, c: null as string | null, err }
      }
    }))
    // 第二阶段:同步 commit。循环内无 await,Vue reactive 在同一 microtask 触发,
    // TabBar 一次性拿到 N 个新 tab 而不是 N 次增量更新。
    const restored: string[] = []
    let pristineConsumed = false
    for (const { p, c, err } of reads) {
      if (c === null) {
        if (opts.silent) {
          console.warn(`[tabs-restore] skip ${p}: ${formatError(err)}`)
        }
        else {
          console.error('打开文件失败', p, err)
          useNotifyStore().error(t('shell.document.openFailed', { path: p, error: formatError(err) }))
        }
        continue
      }
      // 已开标签安全网:findTabByPath 命中就 skip(已开就不重复装载),保持与
      // openPathInTab "已开则切换"语义一致。App.vue 已在有持久化标签时跳过
      // last-file 单文件打开(见 persistedOpenTabs.length === 0 守门),两者不再
      // 先后执行;但这里仍保留检查作通用兜底(调用方可能传入已开 path,或未来
      // 有其他入口在 openPathsInTabs 之前打开标签)。
      if (findTabByPath(p)) {
        restored.push(p)
        continue
      }
      const canReusePristine = isPristineBlank(activeDoc()) && !pristineConsumed
      if (canReusePristine) {
        pristineConsumed = true
      }
      else {
        const id = createTab()
        switchTab(id)
      }
      loadContent(c, p)
      useRecentFilesStore().push(p)
      restored.push(p)
    }
    return restored
  }

  /**
   * 两阶段启动恢复 Phase 1: 立即创建标签条目(只设 currentFilePath 供 TabBar
   * 显示文件名),**不读盘 / 不装载内容 / 不启 fs:watch**。Phase 2 由
   * loadContentIntoTabs 异步装载内容。用户先看到 Tab 标题,内容稍后出现。
   *
   * content / lastSavedContent 保持 ''(空文档 canonical),dirty = false,
   * TabBar 显示文件名但不显示修改标记。用户切到某标签时若 Phase 2 尚未
   * 完成,看到空文档;Phase 2 完成后内容自动出现(EditorState modelValue watch)。
   *
   * dedupe / 复用 init 空白标签 / createTab 语义与 openPathsInTabs 对齐;
   * 已开 path(findTabByPath 命中)跳过。
   */
  function createTabsFromPaths(paths: string[], activePath?: string | null): void {
    if (paths.length === 0) return
    const seen = new Set<string>()
    const deduped: string[] = []
    for (const p of paths) {
      if (typeof p !== 'string' || !p || seen.has(p)) continue
      seen.add(p)
      deduped.push(p)
    }
    let pristineConsumed = false
    for (const p of deduped) {
      if (findTabByPath(p)) continue
      const canReusePristine = isPristineBlank(activeDoc()) && !pristineConsumed
      if (canReusePristine) {
        pristineConsumed = true
      }
      else {
        const id = createTab()
        switchTab(id)
      }
      const d = activeDoc()!
      // 只设路径,不装载内容 —— TabBar 能显示文件名,但 content 仍为空
      d.currentFilePath = p
      d.virtualFileName = null
      d.contentLoading = true
    }
    // 激活 persistedActiveTab(若在创建的标签中);否则保持最后一个创建的标签
    if (activePath) {
      const id = findTabByPath(activePath)
      if (id) switchTab(id)
    }
    void syncTitle()
  }

  /**
   * 两阶段启动恢复 Phase 2: 并发读盘 + 同步装载内容到已有标签(由
   * createTabsFromPaths 创建)。装载包括 content / lastSavedContent / fs:watch /
   * canonical markdownIO round-trip(loadContentInto 全套副作用)。
   *
   * 失败文件走 silent 路径(仅 console.warn),标签保留(currentFilePath 已设,
   * TabBar 仍显示文件名)但 content 为空 —— 比"删掉标签"更友好(用户知道
   * 这个文件上次打开过,只是加载失败)。不调 useRecentFilesStore().push:
   * 恢复的文件已在 recent 列表,fire-and-forget 场景下 hydrate 可能尚未完成,
   * push 会被覆盖;用户后续交互时自然更新时间戳。
   */
  async function loadContentIntoTabs(
    paths: string[],
    opts: { silent?: boolean } = {},
  ): Promise<string[]> {
    if (paths.length === 0) return []
    const seen = new Set<string>()
    const deduped: string[] = []
    for (const p of paths) {
      if (typeof p !== 'string' || !p || seen.has(p)) continue
      seen.add(p)
      deduped.push(p)
    }
    // Hot Exit: 并发读磁盘 + 查草稿,有草稿则用草稿内容恢复(dirty=true)。
    const ws = activeWorkspaceRoot()
    const reads = await Promise.all(deduped.map(async (p) => {
      // 先查草稿(per-workspace;无 workspace 时用 fallback key)
      let draftContent: string | null = null
      let hasDraft = false
      const draftId = `file-${encodePathAsId(p)}`
      const draft = await loadDraftFromFs(ws, draftId)
      if (draft) {
        draftContent = draft.content
        hasDraft = true
      }
      // 没有草稿 → 读磁盘原文
      let diskContent: string | null = null
      let diskErr: unknown = null
      try {
        diskContent = await readTextFile(p)
      }
      catch (err) {
        diskErr = err
      }
      return { p, draftContent, hasDraft, diskContent, diskErr }
    }))
    const restored: string[] = []
    for (const { p, draftContent, hasDraft, diskContent, diskErr } of reads) {
      // 磁盘读失败且没有草稿 → 跳过并清掉 contentLoading，避免侧栏卡在骨架屏
      if (diskContent === null && !hasDraft) {
        const failedId = findTabByPath(p)
        if (failedId) {
          const failedDoc = documents.value.get(failedId)
          if (failedDoc) failedDoc.contentLoading = false
        }
        if (opts.silent) {
          console.warn(`[tabs-restore] skip ${p}: ${formatError(diskErr)}`)
        }
        else {
          console.error('打开文件失败', p, diskErr)
          useNotifyStore().error(t('shell.document.openFailed', { path: p, error: formatError(diskErr) }))
        }
        continue
      }
      const id = findTabByPath(p)
      if (!id) continue // 标签可能已在 Phase 1 和 2 之间被关闭
      const d = documents.value.get(id)!
      if (hasDraft && draftContent !== null) {
        // Hot Exit 恢复:用草稿内容装载,设磁盘基线让 dirty=true。
        // 磁盘文件存在 → 用磁盘内容做 baseline(Ctrl+S 把草稿写回磁盘正常路径);
        // 磁盘文件不存在(已删) → 用空串做 baseline(dirty=true 阻止静默重载)。
        loadContentInto(d, draftContent, p)
        d.lastSavedContent = diskContent ?? ''
        void syncTitle()
        // 草稿已被消费,删掉磁盘上的草稿文件
        const draftId = `file-${encodePathAsId(p)}`
        await deleteDraftFromFs(ws, draftId)
      }
      else {
        // 正常路径:用磁盘内容装载
        loadContentInto(d, diskContent!, p)
      }
      restored.push(p)
    }
    return restored
  }

  /**
   * 多标签"强制新开"入口:无论该 path 是否已开标签,**始终**新开一个标签装载它。
   * 文件树中键点击(FileTree.vue 的 auxclick.middle)用这条 —— 与 openPathInTab
   * 的"已开则复用"语义相反,允许同一文件以独立标签多次打开(各自独立 undo /
   * 滚动 / 光标,见 DocState.pmState / cmState / scrollTop 缓存)。如果活动
   * 标签是干净的空白未命名标签,直接复用该标签避免多一个空标签。
   *
   * 错误处理与 openPathInTab 同款:readTextFile 抛错 → 弹原生 message → 返回 false,
   * **不**创建空标签,活动标签保持原状。
   */
  async function openPathInNewTab(path: string): Promise<boolean> {
    if (isZenLayout()) {
      return openPathInTab(path)
    }
    let c: string
    try {
      c = await readTextFile(path)
    }
    catch (e) {
      console.error('打开文件失败', path, e)
      useNotifyStore().error(t('shell.document.openFailed', { path, error: formatError(e) }))
      return false
    }
    // 与 openPathInTab 复用同一规则:活动标签非干净空白 → 新开一个空白标签再激活。
    // 这里**不**先 findTabByPath —— 强制新开,即便 path 已被其它标签装载过。
    if (!isPristineBlank(activeDoc())) {
      const id = createTab()
      switchTab(id)
    }
    loadContent(c, path)
    useRecentFilesStore().push(path)
    return true
  }

  /** 装载示例(只读,无磁盘实体)到新标签或复用干净未命名标签(Zen 模式下替换当前干净文档)。 */
  function openSampleTab(content: string, label: string) {
    if (!isPristineBlank(activeDoc()) && !isZenLayout()) {
      const id = createTab()
      switchTab(id)
    }
    const d = ensureActiveDoc()
    loadContentInto(d, content, null, true)
    // loadContentInto 清了 virtualFileName,sample 需要虚拟标题 → 装载后再设
    d.virtualFileName = label
  }

  /** 窗口关闭 / 批量保存:遍历所有脏盘标签写盘。无 path 的脏盘标签走 saveAsDoc
   *  (弹 dialog);任一失败 / 用户取消 → 中止返回 false。 */
  async function saveAllDirtyTabs(): Promise<boolean> {
    for (const d of [...documents.value.values()]) {
      if (d.content === d.lastSavedContent) continue
      if (d.userReadOnly || d.readOnlyLocked) continue
      const ok = d.currentFilePath ? await saveDoc(d) : await saveAsDoc(d)
      if (!ok) return false
    }
    return true
  }

  /** 草稿定时落盘:遍历所有脏盘标签各落一份(每 doc 的 pathId 各自独立)。
   *  无 workspace 时 ws 回退到 FALLBACK_NO_WORKSPACE,草稿仍落盘。 */
  async function saveAllDrafts() {
    const ws = activeWorkspaceRoot()
    for (const d of [...documents.value.values()]) {
      if (d.content === d.lastSavedContent) continue
      const id = currentDraftIdFor(d)
      if (!id) continue
      await saveDraftToFs(ws, {
        version: 2,
        id,
        originalPath: d.currentFilePath,
        content: d.content,
        savedAt: Date.now(),
      })
    }
  }

  /** 写盘成功返回 true；用户取消另存为 / 写盘抛错 返回 false。
   *  trigger 标记保存来源(manual / auto / blur),写入版本快照供时间线展示。 */
  async function save(trigger: SnapshotTrigger = 'manual'): Promise<boolean> {
    const d = activeDoc()
    if (!d) return false
    if (await guardReadOnly()) return false
    if (!d.currentFilePath) return saveAsDoc(d)
    return saveDoc(d, trigger)
  }

  /** 指定 doc 写盘(无需切换激活)。无 path / 只读 → false。
   *  写盘成功后写一份版本快照:auto 合并判断 / 删旧 / 修剪全部由 persistence 层
   *  基于磁盘快照完成(store 只传 trigger),此处仅按结果同步面板内存缓存。
   *  无变化(content === lastSavedContent)时跳过写盘 + 快照,避免生成无意义的历史条目。 */
  async function saveDoc(d: DocState, trigger: SnapshotTrigger = 'manual'): Promise<boolean> {
    if (d.userReadOnly || d.readOnlyLocked) return false
    if (!d.currentFilePath) return false
    // 无变化时不写盘、不写快照 —— 避免 Ctrl+S 在 clean 状态下产生空 diff 历史条目
    if (d.content === d.lastSavedContent) return true
    const path = d.currentFilePath
    const snapshot = d.content
    const previousBaseline = d.lastSavedContent
    // 写盘前就把基线推进 —— 这样 fs:watch 触发的 checkExternalChange 看到
    // disk === lastSavedContent，把我们自己的写当成"非事件"过滤掉。
    // 如果写盘抛错就回滚。
    d.lastSavedContent = snapshot
    try {
      await writeTextFile(path, snapshot)
      // 写盘成功 → 草稿没用了,清掉
      await clearDraftForDoc(d)
      // 写版本快照:合并判断 / 删旧 / 写新 / 修剪全部下沉到 persistence 层,
      // 基于磁盘真实快照一次读盘完成,不依赖版本历史面板是否打开过。
      // store 只传内容 + trigger,再按结果同步内存缓存使面板即时刷新。
      const { snapshot: committed, mergedOldId } = await saveVersionSnapshot(path, snapshot, trigger)
      if (committed) {
        useVersionHistoryStore().upsertSnapshot(path, committed, mergedOldId)
      } else if (mergedOldId) {
        // 回到合并起点:磁盘只删了旧快照、没写新的,缓存同步移除
        useVersionHistoryStore().removeSnapshot(path, mergedOldId)
      }
      void syncTitle()
      return true
    }
    catch (e) {
      console.error('保存失败', e)
      d.lastSavedContent = previousBaseline
      // 写盘失败必须给用户可见反馈 —— 仅 console.error 用户根本看不到。
      // 自动保存 / Ctrl+S / 关闭拦截都会走这里;任一场景下"以为保存成功"
      // 都会丢数据。Toast error 显式告知失败原因。
      useNotifyStore().error(t('shell.document.saveFailed', { error: formatError(e) }))
      return false
    }
  }

  async function saveAs(): Promise<boolean> {
    const d = activeDoc()
    if (!d) return false
    return saveAsDoc(d)
  }

  /** 指定 doc 另存为(无需切换激活)。弹 saveDialog → 写新路径 → 切换该 doc 的 path + watch。
   *
   * **不**受 `userReadOnly` / `readOnlyLocked` 限制 —— 另存为写的是用户在新 dialog
   * 里挑的路径,不会覆盖只读源文件;它恰恰是 sample(readOnlyLocked) / 只读文档唯一
   * 的"翻回可编辑"出口(状态栏 tooltip 承诺的"另存为保存到工作区后再编辑")。
   * 其它写盘入口(save / saveTabById / saveAllDirtyTabs)在更外层各有只读守卫,
   * 只读文档走不到这里,所以放开守卫只影响"点另存为"这一动作。 */
  async function saveAsDoc(d: DocState): Promise<boolean> {
    const target = await saveDialog({ filters: MARKDOWN_DIALOG_FILTERS })
    if (!target) return false
    const snapshot = d.content
    try {
      await writeTextFile(target, snapshot)
      const oldDraftId = currentDraftIdFor(d)

      await stopWatch(d)
      d.currentFilePath = target
      d.lastSavedContent = snapshot

      // 已落到真实路径:sample 锁 / 用户只读态不再适用,翻为可编辑 + 清掉虚拟标题
      // (标题由 virtualFileName 优先 → docFileName,不清则继续显示"示例.md")。
      d.readOnlyLocked = false
      d.userReadOnly = false
      d.virtualFileName = null

      if (oldDraftId) {
        // saveAs 前的 oldDraftId 可能来自旧 workspace(路径切换后 workspace 变了);
        // 尝试用当前 workspace 删,再尝试旧 workspace —— 但 oldDraftId 已含旧 workspace
        // 信息,per-workspace 后 oldDraftId 是纯 id(不含 scope),直接用当前 ws 删即可。
        // saveAs 切了路径后 currentFilePath 变成新路径,但 oldDraftId 是旧 doc 的,
        // clearDraftForDoc 会用新 path 算 id —— 不匹配。这里直接用 oldDraftId 删。
        const ws2 = activeWorkspaceRoot()
        await deleteDraftFromFs(ws2, oldDraftId)
      }
      await clearDraftForDoc(d)
      void syncTitle()
      // 路径变了：换被监听的文件
      await startWatchOf(d, target)
      return true
    }
    catch (e) {
      console.error('另存为失败', e)
      useNotifyStore().error(t('shell.document.saveAsFailed', { error: formatError(e) }))
      return false
    }
  }

  /** 新建文档：Island 模式下新开一个未命名标签；Zen 单文档模式下经脏盘确认后替换当前文档。若已在干净空白标签上则只拉焦点。 */
  async function newDoc() {
    if (isZenLayout()) {
      const cur = activeDoc()
      if (!isPristineBlank(cur)) {
        if (!(await confirmOrSaveBeforeZenReplace(cur))) return
        await replaceActiveDocInZen('', null)
      }
      else {
        docActivateToken.value++
      }
      focusRequestToken.value++
      return
    }
    if (!isPristineBlank(activeDoc())) {
      const id = createTab()
      switchTab(id)
    }
    docActivateToken.value++
    focusRequestToken.value++
  }

  // ========== 多标签原语 ==========

  /** 新建一个空白标签并入集合,返回 id(不自动激活)。
   *  空文档的 markdownIO canonical 形式是 ''(WYSIWYG 单空段 ↔ 源码模式 1 行空行),
   *  直接沿用 newBlankDoc 的 '' 基线即可,挂载不会误 dirty。 */
  function createTab(): string {
    const d = newBlankDoc(nextDocId())
    documents.value.set(d.id, d)
    return d.id
  }

  /** 切到指定标签。Step 3 在此自增 tabSwitchToken,EditorInner 据此恢复缓存 state */
  function switchTab(id: string) {
    if (id === activeId.value) return
    if (!documents.value.has(id)) return
    activeId.value = id
    tabSwitchToken.value++
    void syncTitle()
  }

  /** 已有同 path 的标签则返回其 id,否则 null */
  function findTabByPath(path: string): string | null {
    for (const d of documents.value.values()) {
      if (d.currentFilePath === path) return d.id
    }
    return null
  }

  /** 关闭标签:脏盘弹确认;停该 doc watch;删该 doc 草稿;激活相邻标签。
   *  返回 false = 用户取消关闭。 */
  async function closeTab(id: string): Promise<boolean> {
    const d = documents.value.get(id)
    if (!d) return false
    if (d.content !== d.lastSavedContent) {
      const ok = await useConfirmStore().ask({
        title: t('shell.document.unsavedChangesTitle'),
        message: t('shell.document.closeDiscardMessage', { name: docFileName(d) }),
        detail: d.currentFilePath ?? undefined,
        confirmText: t('shell.document.closeTab'),
        cancelText: t('shell.document.continueEditing'),
        kind: 'danger',
      })
      if (!ok) return false
    }
    // 关闭前记下相邻标签(关掉后激活它),Map 保插入序
    const keys = [...documents.value.keys()]
    const idx = keys.indexOf(id)
    await stopWatch(d)
    await clearDraftForDoc(d)
    invalidateBlockCache(d.id)
    documents.value.delete(id)
    if (activeId.value === id) {
      const neighbor = keys[idx - 1] ?? keys[idx + 1] ?? ''
      activeId.value = neighbor
      if (neighbor) tabSwitchToken.value++
      void syncTitle()
    }
    return true
  }

  /** 关闭路径前缀下的所有标签(删除文件 / 目录后清理)。
   *  不弹脏盘确认 —— 删除操作本身已在外层 confirm 过("删除后修改将丢失")。
   *  活动标签被关则切到剩余首个,全空则 activeId='' 走空态。 */
  async function closeTabsUnderPath(prefix: string) {
    const under = (p: string) =>
      p === prefix || p.startsWith(prefix + '/') || p.startsWith(prefix + '\\')
    const toClose = [...documents.value.values()].filter(d => d.currentFilePath && under(d.currentFilePath))
    if (toClose.length === 0) return
    for (const d of toClose) {
      await stopWatch(d)
      await clearDraftForDoc(d)
      invalidateBlockCache(d.id)
      documents.value.delete(d.id)
    }
    if (!documents.value.has(activeId.value)) {
      const remaining = [...documents.value.keys()]
      activeId.value = remaining[0] ?? ''
      if (remaining.length > 0) tabSwitchToken.value++
      void syncTitle()
    }
  }

  // ========== 批量关闭(标签右键菜单)==========
  //
  // 每个都把"要关的 id 列表"按用户当前插入序遍历,逐个走 closeTab 复用脏盘
  // 确认语义。closeTab 自己处理 confirm + 自身 active 切换;批次内若用户在
  // 某一弹窗点取消,直接 return false,后续标签原样保留。
  // 关键不变量:任一函数返回 false 时,要么全部关完(true),要么已确认的关掉、
  // 未弹 confirm 的仍开着(中途 abort)——不会留下半完成的"看似关了其实没关"。

  /** 关闭除 id 外的所有标签。dirty 的逐个 confirm;最终激活 id(若 id 非活动)。
   *  id 不存在 / 集合里只有 id → no-op 返回 true。 */
  async function closeOtherTabs(id: string): Promise<boolean> {
    if (!documents.value.has(id)) return true
    const ids = [...documents.value.keys()]
    for (const tid of ids) {
      if (tid === id) continue
      const ok = await closeTab(tid)
      if (!ok) return false
    }
    // 兜底:迭代过程中 id 可能仍非活动(开始时 active 就是别的),切到 id
    if (activeId.value !== id) switchTab(id)
    return true
  }

  /** 关闭 id 右侧的所有标签(不含 id)。id 不存在 / 已是最右 → no-op。 */
  async function closeTabsToRight(id: string): Promise<boolean> {
    const keys = [...documents.value.keys()]
    const idx = keys.indexOf(id)
    if (idx === -1 || idx === keys.length - 1) return true
    const toClose = keys.slice(idx + 1)
    for (const tid of toClose) {
      const ok = await closeTab(tid)
      if (!ok) return false
    }
    return true
  }

  /** 关闭所有"非脏"标签(同步;无脏盘确认)。全 dirty / 无标签 → no-op。
   *  若活动标签被关,切到剩余首个;全空则 activeId='' 走空态。 */
  function closeSavedTabs(): void {
    const toClose = [...documents.value.values()].filter(d => d.content === d.lastSavedContent)
    if (toClose.length === 0) return
    let activeWillClose = false
    for (const d of toClose) {
      if (d.id === activeId.value) activeWillClose = true
      void stopWatch(d)
      void clearDraftForDoc(d)
      invalidateBlockCache(d.id)
      documents.value.delete(d.id)
    }
    if (activeWillClose) {
      const remaining = [...documents.value.keys()]
      const next = remaining[0] ?? ''
      activeId.value = next
      if (next) tabSwitchToken.value++
      void syncTitle()
    }
  }

  /** 关闭全部标签。dirty 逐个 confirm;任一取消即停(已确认的关掉,后续保留)。
   *  全关完后 activeId='' 走空态。 */
  async function closeAllTabs(): Promise<boolean> {
    const ids = [...documents.value.keys()]
    for (const tid of ids) {
      const ok = await closeTab(tid)
      if (!ok) return false
    }
    return true
  }

  /** 保存指定标签(无需切换激活);复用 saveDoc / saveAsDoc。无 id / 只读 → false。 */
  async function saveTabById(id: string): Promise<boolean> {
    const d = documents.value.get(id)
    if (!d) return false
    if (d.userReadOnly || d.readOnlyLocked) {
      notifyReadOnly(d)
      return false
    }
    if (!d.currentFilePath) return saveAsDoc(d)
    return saveDoc(d)
  }

  /** 拖拽重排:把 fromId 标签移到 toId 标签的 before / after 位置。
   *  保插入序、DocState 引用不动(编辑器缓存不重建)。
   *  重排后把 activeId 切到 fromId(用户期望拖完继续编辑刚拖的文档)。
   *  fromId === toId / 任一 id 不存在 → no-op。 */
  function reorderTabs(fromId: string, toId: string, position: 'before' | 'after') {
    if (fromId === toId) return
    const docs = documents.value
    if (!docs.has(fromId) || !docs.has(toId)) return
    const source = docs.get(fromId)!
    // 取除源外的所有 entry(保持当前顺序)
    const entries: [string, DocState][] = []
    for (const [id, d] of docs) {
      if (id !== fromId) entries.push([id, d])
    }
    const targetIdx = entries.findIndex(([id]) => id === toId)
    if (targetIdx === -1) return
    const insertIdx = position === 'before' ? targetIdx : targetIdx + 1
    entries.splice(insertIdx, 0, [fromId, source])
    // 重构 Map 触发 Vue 响应式(ref<Map> 对 .clear + .set 链能感知)
    docs.clear()
    for (const [id, d] of entries) docs.set(id, d)
    // 拖完激活被拖的 tab:用户期望继续编辑刚拖的文档,
    // 且 activeId 改变会触发 tabSwitchToken → EditorInner 恢复缓存的 PM/CM state
    if (activeId.value !== fromId) {
      activeId.value = fromId
      tabSwitchToken.value++
      void syncTitle()
    }
  }

  /** 重命名 / 移动后,把所有打开标签里命中 srcPath(文件)或其前缀(目录)的路径
   *  换成 newPath,**不动 content / lastSavedContent**(保留 dirty 状态)。
   *  loadContent 会重置基线 → 改名时丢失 dirty,故这里单独走「只换 path + 重启 watch」。 */
  async function renameOpenPaths(srcPath: string, newPath: string) {
    for (const d of documents.value.values()) {
      if (!d.currentFilePath) continue
      let next: string | null = null
      if (d.currentFilePath === srcPath) next = newPath
      else if (d.currentFilePath.startsWith(srcPath + '/') || d.currentFilePath.startsWith(srcPath + '\\')) {
        next = newPath + d.currentFilePath.slice(srcPath.length)
      }
      if (next) {
        await stopWatch(d)
        d.currentFilePath = next
        await startWatchOf(d, next)
      }
    }
    void syncTitle()
  }

  /** 路径前缀下打开的标签数(文件 = 自身;目录 = 其下任意层)。 */
  function countOpenTabsUnder(prefix: string): number {
    const under = (p: string) =>
      p === prefix || p.startsWith(prefix + '/') || p.startsWith(prefix + '\\')
    let n = 0
    for (const d of documents.value.values()) {
      if (d.currentFilePath && under(d.currentFilePath)) n++
    }
    return n
  }

  /** 路径前缀下**有未保存修改**的标签数(删除 / 移动前判定是否需强警告)。 */
  function countDirtyTabsUnder(prefix: string): number {
    const under = (p: string) =>
      p === prefix || p.startsWith(prefix + '/') || p.startsWith(prefix + '\\')
    let n = 0
    for (const d of documents.value.values()) {
      if (d.currentFilePath && under(d.currentFilePath) && d.content !== d.lastSavedContent) n++
    }
    return n
  }

  // ========== 每标签 EditorState 保留 ==========
  //
  // 切标签若只换 content,EditorInner 的 modelValue watch 会 view.updateState(
  // EditorState.create(...)) 重建 state,丢 undo 历史 / 滚动 / 光标。这里在 DocState
  // 上缓存 PM / CM6 的 EditorState + scrollTop,切回时由 EditorInner / SourceModeEditor
  // 恢复(而非重建)。
  //
  // EditorState 不可深响应化(Vue 代理它会触发 PM 内部 invalidate 循环),赋值用 markRaw。

  /** 编辑器每次 dispatch 后调:缓存活动标签的 PM state + 滚动位。O(1) 引用交换。 */
  function captureActivePmState(state: unknown, scrollTop: number) {
    const d = activeDoc()
    if (!d) return
    d.pmState = markRaw(state as object)
    d.scrollTop = scrollTop
  }

  /** 切标签时同步捕获**即将离开的标签**的 PM state + 滚动位。
   *  tabSwitchToken watch(flush:'sync')触发时 activeId 已指向新标签,
   *  但 PM view 仍持有旧标签的 EditorState、滚动容器仍在旧位置 —— 正好原子保存。
   *  doc 已被删除(closeTab)时 no-op。 */
  function capturePmStateForDoc(docId: string, state: unknown, scrollTop: number) {
    const d = documents.value.get(docId)
    if (!d) return
    d.pmState = markRaw(state as object)
    d.scrollTop = scrollTop
  }

  /** 切标签恢复用:返回活动标签缓存的 PM state + scrollTop,仅当内容仍匹配(未被外部改)。
   *  内容不匹配 → 返回 null,EditorInner 走 EditorState.create 重建。
   *
   *  大文档(> CANON_SKIP_THRESHOLD 行)跳过 toMarkdown 验证:
   *  loadContentInto 对大文档 d.content = raw(非 canonical),toMarkdown(pmDoc)
   *  一定 !== raw → 永远返回 null → 视口丢失。loadContentInto 已在内容替换时
   *  清 d.pmState = undefined,所以 d.pmState 存在即状态有效。 */
  function peekActivePmStateForRestore(): { state: unknown, scrollTop: number | undefined } | null {
    const d = activeDoc()
    if (!d || !d.pmState) return null
    // 大文档:跳过 toMarkdown 验证(非 canonical + 耗时 100-300ms)
    if ((d.content ?? '').split('\n').length > LARGE_DOC_DEFER_PARSE_THRESHOLD) {
      return { state: d.pmState, scrollTop: d.scrollTop }
    }
    try {
      const md = serializeDocIncremental(
        (d.pmState as { doc: unknown }).doc as Parameters<typeof toMarkdown>[0],
        d.id,
      )
      if (md !== d.content) return null // stale(外部改动 / saveAs 换内容)
    }
    catch {
      return null
    }
    return { state: d.pmState, scrollTop: d.scrollTop }
  }

  /**
   * 一次性消费活动标签的 pendingPmDoc(C0)。EditorInner 在 modelValue watch
   * 或 useProseMirror fromMarkdown 回调中调用,跳过冗余的第二次 fromMarkdown。
   * 消费后置 undefined,后续调用返回 null。
   */
  function consumePendingPmDoc(): unknown {
    const d = activeDoc()
    if (!d) return null
    const pmDoc = d.pendingPmDoc
    d.pendingPmDoc = undefined
    return pmDoc ?? null
  }

  /** CM6 源码模式对称缓存(用 any 避免在此处引 CM6 类型)。 */
  function captureActiveCmState(state: unknown, scrollTop: number) {
    const d = activeDoc()
    if (!d) return
    d.cmState = markRaw(state as object)
    d.scrollTop = scrollTop
  }

  /** CM6 对称:切标签时同步捕获即将离开的标签的 state + 滚动位。 */
  function captureCmStateForDoc(docId: string, state: unknown, scrollTop: number) {
    const d = documents.value.get(docId)
    if (!d) return
    d.cmState = markRaw(state as object)
    d.scrollTop = scrollTop
  }

  function peekActiveCmStateForRestore(): { state: unknown, scrollTop: number | undefined } | null {
    const d = activeDoc()
    if (!d || !d.cmState) return null
    return { state: d.cmState, scrollTop: d.scrollTop }
  }

  // ========== 崩溃恢复草稿(Hot Exit,per-workspace)==========
  //
  // dirty 时定期把当前内容写到 appDataDir/drafts/{workspaceKey}/{id}.json;
  // 启动恢复时在 loadContentIntoTabs 里优先读草稿,有草稿则用草稿内容恢复
  // 并设 dirty=true(VSCode Hot Exit 语义),不弹 Dialog。
  //
  // 草稿按 workspace 隔离:A 工作区的草稿只在下次打开 A 时恢复。
  //
  // ID 策略(per-doc path,无 window scope):
  //   - 文件: file-{encodePathAsId(path)}; 确定性 → 同一文件反复 dirty 原地覆盖
  //   - 未命名: untitled-{seq}; 同一 workspace 下未命名文档各一个 slot
  //
  //   无 workspace(activeRoot = null)时用 FALLBACK_NO_WORKSPACE 作 key,
  //   草稿仍能落盘 + 恢复 —— 覆盖"只打开文件没开工作区"的场景(同 VSCode/Typora)。

  const UNTITLED_DRAFT_PREFIX = 'untitled'
  const FALLBACK_NO_WORKSPACE = '_no_workspace'

  function encodePathAsId(path: string): string {
    const bytes = new TextEncoder().encode(path)
    let binary = ''
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
    return btoa(binary).replace(/[/+=]/g, '_')
  }

  /** 当前 active workspace root;无 workspace 时返回 fallback key(草稿仍落盘)。 */
  function activeWorkspaceRoot(): string {
    return useWorkspaceStore().activeRoot ?? FALLBACK_NO_WORKSPACE
  }

  function currentDraftIdFor(d: DocState): string | null {
    if (!d.currentFilePath) {
      // 未命名文档:用 doc id 做确定性 slot
      return `${UNTITLED_DRAFT_PREFIX}-${d.id}`
    }
    try {
      return `file-${encodePathAsId(d.currentFilePath)}`
    }
    catch {
      return null
    }
  }

  /** 当前 active doc dirty → 落一份草稿。App.vue 周期性调,clean 时直接 return。 */
  async function saveCurrentDraft() {
    const d = activeDoc()
    if (!d) return
    if (d.content === d.lastSavedContent) return
    const ws = activeWorkspaceRoot()
    const id = currentDraftIdFor(d)
    if (!id) return
    await saveDraftToFs(ws, {
      version: 2,
      id,
      originalPath: d.currentFilePath,
      content: d.content,
      savedAt: Date.now(),
    })
  }

  /** 写盘成功(手动 save / saveAs) → 对应草稿没用了,删掉。 */
  async function clearCurrentDraft() {
    const d = activeDoc()
    if (!d) return
    await clearDraftForDoc(d)
  }

  async function clearDraftForDoc(d: DocState) {
    const ws = activeWorkspaceRoot()
    const id = currentDraftIdFor(d)
    if (!id) return
    await deleteDraftFromFs(ws, id)
  }

  /** 回退当前未保存修改:直接按磁盘基线(lastSavedContent)重新装载,确保 content === lastSavedContent
   *  (dirty=false)并清除崩溃恢复草稿,不再混入 canonical 与 raw 的错位。 */
  async function revertUnsavedChanges(filePath?: string | null) {
    const tabId = filePath ? findTabByPath(filePath) : activeId.value
    const target = (tabId ? documents.value.get(tabId) : undefined) ?? activeDoc()
    if (!target) return
    if (target.id !== activeId.value) switchTab(target.id)
    loadContentInto(target, target.lastSavedContent, target.currentFilePath)
    await clearDraftForDoc(target)
  }

  /** 恢复版本快照到编辑器:在当前 Tab 直接恢复(同文件)或复用干净未命名 Tab。
   *  语义同 Hot Exit 恢复:设 lastSavedContent 为磁盘当前内容让 dirty=true(若与磁盘相同则为 clean),
   *  用户 Ctrl+S 把快照写回磁盘,或关闭标签时放弃。
   *  不新开同文件 Tab —— 两个 Tab 指向同一文件会互相触发"已在外部更新"提示。 */
  async function restoreVersionContent(filePath: string, content: string) {
    const d = activeDoc()
    // 当前 Tab 是其他已打开文件(非空白、非目标文件) → 新开 Tab 避免覆盖用户正在编辑的内容
    // 当前 Tab 就是目标文件 → 直接在当前 Tab 恢复(不新开同文件 Tab,避免 watcher 冲突)
    // 当前 Tab 是干净空白未命名 → 复用它
    if (d && d.currentFilePath !== filePath && !isPristineBlank(d) && !isZenLayout()) {
      const nid = createTab()
      switchTab(nid)
    }
    const target = activeDoc()!
    loadContentInto(target, content, filePath)
    // 用磁盘真实内容做 baseline —— 同 recoverDraft 语义。
    try {
      const disk = await readTextFile(filePath)
      target.lastSavedContent = disk
    }
    catch {
      target.lastSavedContent = ''
    }
    if (target.content === target.lastSavedContent) {
      await clearDraftForDoc(target)
    }
    void syncTitle()
  }

  // ========== 设置持久化(v0.6.6 重构) ==========
  // store 自己管 hydrate / snapshot,App.vue 只做泛化分发 —— 新增设置字段不再需要改 App.vue。

  /** 从磁盘 JSON 灌入文档设置。每字段独立 typeof 守门,非法值静默跳过。 */
  function hydrateSettings(d: PersistedSettings['document']) {
    if (!d) return
    if (typeof d.autoSaveEnabled === 'boolean') autoSaveEnabled.value = d.autoSaveEnabled
    if (typeof d.autoSaveOnBlur === 'boolean') autoSaveOnBlur.value = d.autoSaveOnBlur
  }

  /** 快照当前文档设置为可序列化对象。App.vue 落盘前调用。 */
  function snapshotSettings(): PersistedSettings['document'] {
    return {
      autoSaveEnabled: autoSaveEnabled.value,
      autoSaveOnBlur: autoSaveOnBlur.value,
    }
  }

  // 启动期标签恢复状态（供大纲 / 版本历史等侧栏守门骨架屏，默认 false 不影响单测）
  const tabsHydrating = ref(false)
  function setTabsHydrating(value: boolean) {
    tabsHydrating.value = value
  }
  const activeContentLoading = computed(() => Boolean(activeDoc()?.contentLoading))

  return {
    // 多标签核心
    documents,
    activeId,
    tabSwitchToken,
    docActivateToken,
    tabs,
    tabsHydrating,
    setTabsHydrating,
    activeContentLoading,
    openFilePaths,
    content,
    currentFilePath,
    dirty,
    lastSavedContent,
    // 全局
    sourceMode,
    autoSaveEnabled,
    autoSaveOnBlur,
    toggleSourceMode,
    readOnly,
    readOnlyLocked,
    virtualFileName,
    fileName,
    isUntitled,
    focusRequestToken,
    // 生命周期 / IO
    init,
    setContent,
    setContentForDoc,
    loadContent,
    loadContentInto,
    open,
    openPath,
    openPathInTab,
    openPathsInTabs,
    createTabsFromPaths,
    loadContentIntoTabs,
    openPathInNewTab,
    openSampleTab,
    save,
    saveDoc,
    saveAs,
    saveAsDoc,
    saveAllDirtyTabs,
    saveAllDrafts,
    newDoc,
    confirmDiscardIfDirty,
    checkExternalChange,
    // 多标签原语
    createTab,
    switchTab,
    closeTab,
    closeTabsUnderPath,
    closeOtherTabs,
    closeTabsToRight,
    closeSavedTabs,
    pruneCleanInactiveTabs,
    closeAllTabs,
    saveTabById,
    reorderTabs,
    renameOpenPaths,
    countOpenTabsUnder,
    countDirtyTabsUnder,
    // 每标签 state 保留(Step 3)
    captureActivePmState,
    capturePmStateForDoc,
    peekActivePmStateForRestore,
    consumePendingPmDoc,
    captureActiveCmState,
    captureCmStateForDoc,
    peekActiveCmStateForRestore,
    findTabByPath,
    // 草稿(Hot Exit)
    saveCurrentDraft,
    clearCurrentDraft,
    // 版本历史
    revertUnsavedChanges,
    restoreVersionContent,
    hydrateSettings,
    snapshotSettings,
  }
})
