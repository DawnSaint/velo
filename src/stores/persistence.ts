import { appDataDir, join } from '@/tauri/path'
import {
  exists,
  readTextFile,
  writeTextFile,
  mkdir,
  readDir,
  remove,
  rename,
  tauriOnly,
} from '@/tauri/fs'
import type { ActivityBarItem } from './editor'
import type { SaveMode } from './document'
import type { LocalePreference } from '@/i18n/types'
import { getDefaultFontKeys } from '@/utils/fontStacks'

// `tauriOnly()` 来自 `@/tauri/fs` —— dev web 端 load 返回 null / save 是
// noop,store 走默认值继续渲染,不阻塞 dev 体验。

// ========== 用户设置 ==========

const SETTINGS_FILE = 'velo-settings.json'
export const SETTINGS_VERSION = 1

export interface PersistedSettings {
  version: number
  editor: {
    fontSize: string
    primaryColor: string
    /** 西文字体 key（fontStacks.latin 的键），默认按平台：macOS 'charter' / Windows 'cambria' / Linux 'ubuntu'。 */
    latinFont?: string
    /** 中日韩字体 key（fontStacks.cjk 的键），默认按平台：macOS 'pingfang' / Windows 'yahei' / Linux 'sourcehans'。 */
    cjkFont?: string
    /** 等宽字体 key（fontStacks.mono 的键），默认按平台：macOS 'sfmono' / Windows 'cascadiacode' / Linux 'jetbrains'。 */
    monoFont?: string
    /** 界面语言偏好：跟随系统 / 简体中文 / English。默认 'system'。 */
    locale?: LocalePreference
    /** 主题模式：跟随系统 / 始终浅色 / 始终暗色。 */
    themeMode?: 'system' | 'light' | 'dark'
    /** 界面布局模式：Island ('island') / Zen ('zen')。默认 'island'。 */
    shellLayout?: 'island' | 'zen'
    codeLightTheme?: string
    codeDarkTheme?: string
    /** 启动时打开内容的选择。'last-file' | 'new-doc'。 */
    startupMode?: 'last-file' | 'new-doc'
    /** 编辑器顶部面包屑(可选,默认 true)。v0.6.5 加。 */
    showBreadcrumbs?: boolean
    /** 主题色是否影响文档内容颜色(可选,默认 false)。 */
    themeColorAffectsDoc?: boolean
    /** 括号自动配对(可选,默认 true)。 */
    autoPairEnabled?: boolean
    /** CJK 智能排版格式化设置(可选)。细粒度开关控制中英文间距 / 全角标点 / 直角引号等。 */
    cjkFormatting?: import('@/lib/cjkFormatter').CJKFormattingSettings
    /** 侧栏视图入口顺序(可选)。缺失项由 normalizeActivityBarOrder 按默认序补齐。 */
    activityBarOrder?: ActivityBarItem[]
    /** 编辑器缩放级别(可选,v0.7.12)。默认 1.0,范围 0.5–2.0,步长 0.1。
     *  走 Tauri set_webview_zoom,对整个编辑器区域做全局视觉缩放。 */
    zoomLevel?: number
    /** 侧栏宽度(可选)。全局 UI 偏好,所有工作区/窗口共享一个值(px,200-600,默认 256)。 */
    sidebarWidth?: number
    /** 侧栏展开/收起状态(可选)。全局 UI 偏好,首次无记录时 Island 默认展开、Zen 默认收起。 */
    sidebarOpen?: boolean
  }
  document: {
    /** 保存方式：manual 手动保存 / blur 失焦时保存 / auto 编辑后自动写盘。默认 'auto'。 */
    saveMode: SaveMode
    /** @deprecated 旧版保存开关，启动迁移时转为 saveMode 并删除。 */
    autoSaveEnabled?: boolean
    /** @deprecated 旧版失焦保存开关，启动迁移时转为 saveMode 并删除。 */
    autoSaveOnBlur?: boolean
  }

  system?: {
    /** 自动更新开关(可选,默认 true)。开启时启动自动检查+后台下载新版本。 */
    autoUpdateEnabled?: boolean
  }

  /** 用户自定义快捷键覆盖(可选)：仅存与默认键位不同的 actionId → keySpec[]。 */
  shortcuts?: Record<string, string[]>
}

/**
 * 迁移 velo-settings.json 中的废弃字段到当前格式并写回磁盘。
 *
 * SETTINGS_VERSION 仍为 1,但字段内部有历史变更：
 * - darkMode(boolean) → themeMode('system'|'light'|'dark')
 * - fontFamily(string) → 删除(已被 latinFont/cjkFont/monoFont 三字段取代)
 * - latinFont/cjkFont/monoFont = 'system' → 平台默认 key
 * - document.autoSaveEnabled / autoSaveOnBlur → document.saveMode('manual'|'blur'|'auto')
 *
 * 启动时调用一次，迁移后写回磁盘，之后 loadSettings 只认干净格式。
 * 已迁移 / 文件不存在 / 损坏 → 静默跳过。
 */
export async function migrateSettingsIfNeeded(): Promise<void> {
  if (!tauriOnly()) return
  try {
    const dir = await appDataDir()
    const path = await join(dir, SETTINGS_FILE)
    if (!(await exists(path))) return
    const json = await readTextFile(path)
    let parsed: any
    try { parsed = JSON.parse(json) }
    catch { return }
    if (typeof parsed !== 'object' || parsed === null) return
    if (parsed.version !== SETTINGS_VERSION) return

    const e = parsed.editor
    if (!e || typeof e !== 'object') return

    let changed = false

    // darkMode → themeMode（仅当 themeMode 缺失时从 darkMode 派生）
    if (e.themeMode === undefined && typeof e.darkMode === 'boolean') {
      e.themeMode = e.darkMode ? 'dark' : 'light'
      changed = true
    }
    // darkMode 字段始终清理（不论 themeMode 是否已有）
    if (e.darkMode !== undefined) {
      delete e.darkMode
      changed = true
    }

    // fontFamily 删除(已被三字段取代)
    if (e.fontFamily !== undefined) {
      delete e.fontFamily
      changed = true
    }

    // activityBarHidden 删除(侧栏导航仅保留拖拽排序，不再支持右键隐藏)
    if (e.activityBarHidden !== undefined) {
      delete e.activityBarHidden
      changed = true
    }

    // 'system' 或已移除的 'dejavu' 字体值 → 平台默认 key
    const { latin: defaultLatin, cjk: defaultCjk, mono: defaultMono } = getDefaultFontKeys()
    if (e.latinFont === 'system') { e.latinFont = defaultLatin; changed = true }
    if (e.cjkFont === 'system') { e.cjkFont = defaultCjk; changed = true }
    if (e.monoFont === 'system' || e.monoFont === 'dejavu') { e.monoFont = defaultMono; changed = true }

    // document 旧保存开关 → saveMode 枚举（autoSaveEnabled 优先于 autoSaveOnBlur）
    const d = parsed.document
    if (d && typeof d === 'object') {
      if (d.autoSaveEnabled !== undefined || d.autoSaveOnBlur !== undefined) {
        if (d.saveMode !== 'manual' && d.saveMode !== 'blur' && d.saveMode !== 'auto') {
          d.saveMode = d.autoSaveEnabled === true
            ? 'auto'
            : (d.autoSaveOnBlur === true ? 'blur' : 'manual')
        }
        delete d.autoSaveEnabled
        delete d.autoSaveOnBlur
        changed = true
      }
    }

    if (changed) {
      await writeTextFile(path, JSON.stringify(parsed, null, 2))
    }
  }
  catch (e) {
    console.warn('迁移设置文件失败', e)
  }
}

/**
 * 读 appDataDir/velo-settings.json。
 * 文件不存在 / 解析失败 / 任何 IO 异常 → 返回 null,
 * 调用方继续用 store 默认值 —— 第一次启动 / 配置损坏都不能阻塞 UI。
 * dev web 端(无 Tauri 运行时)→ 返回 null,store 走默认值,不要抛错。
 *
 * **只认当前版本**：旧版本文件应在启动时被 migrateSettingsIfNeeded 迁移到当前版本。
 */
export async function loadSettings(): Promise<PersistedSettings | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const path = await join(dir, SETTINGS_FILE)
    if (!(await exists(path))) return null
    const json = await readTextFile(path)
    const parsed = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    if (parsed.version !== SETTINGS_VERSION) return null
    return parsed as PersistedSettings
  }
  catch (e) {
    console.warn('加载设置失败,使用默认值', e)
    return null
  }
}

/**
 * 写 appDataDir/velo-settings.json。
 * 失败仅记录日志不抛 —— 设置写盘不应该把主流程搞崩。
 * dev web 端 → noop,不做任何事。
 */
export async function saveSettings(s: PersistedSettings): Promise<void> {
  if (!tauriOnly()) return
  try {
    const dir = await appDataDir()
    if (!(await exists(dir))) {
      await mkdir(dir, { recursive: true })
    }
    const path = await join(dir, SETTINGS_FILE)
    await writeTextFile(path, JSON.stringify(s, null, 2))
  }
  catch (e) {
    console.error('保存设置失败', e)
  }
}

// ========== 大纲折叠状态 ==========

const OUTLINE_FILE = 'velo-outline-state.json'
const OUTLINE_VERSION = 1

export interface PersistedOutlineState {
  version: number
  // path → 该文件下处于折叠态的标题 key 数组
  files: Record<string, string[]>
}

/**
 * 读 appDataDir/velo-outline-state.json。
 * 与 settings 同样的失败策略:不存在 / 损坏 / 版本不匹配 → null,调用方用空状态继续。
 */
export async function loadOutlineState(): Promise<PersistedOutlineState | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const path = await join(dir, OUTLINE_FILE)
    if (!(await exists(path))) return null
    const json = await readTextFile(path)
    const parsed = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    if (parsed.version !== OUTLINE_VERSION) return null
    if (typeof parsed.files !== 'object' || parsed.files === null) return null
    return parsed as PersistedOutlineState
  }
  catch (e) {
    console.warn('加载大纲折叠状态失败', e)
    return null
  }
}

export async function saveOutlineState(s: PersistedOutlineState): Promise<void> {
  if (!tauriOnly()) return
  try {
    const dir = await appDataDir()
    if (!(await exists(dir))) {
      await mkdir(dir, { recursive: true })
    }
    const path = await join(dir, OUTLINE_FILE)
    await writeTextFile(path, JSON.stringify(s, null, 2))
  }
  catch (e) {
    console.error('保存大纲折叠状态失败', e)
  }
}

// ========== 块级折叠状态(v0.5.12) ==========
//
// `velo-folding-state.json` 记录"每篇文档哪些块被折叠"。key 是稳定
// 字符串(由 block 类型 + 内容指纹派生,见 stores/folding.ts 注释),
// 不是 doc 绝对 pos —— 关闭 / 重开后 pos 失效,稳定 key 才能跨开关保留。
//
// 形态对齐 `velo-outline-state.json`(v0.3.0 起就有了),fallback 策略也一致:
// 损坏 / 缺文件 / 版本不匹配 → null,store 用空状态继续。

const FOLD_FILE = 'velo-folding-state.json'
const FOLD_VERSION = 1

export interface PersistedFoldState {
  version: number
  // path → 该文件下处于折叠态的 block 稳定 key 数组
  files: Record<string, string[]>
}

export async function loadFoldState(): Promise<PersistedFoldState | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const path = await join(dir, FOLD_FILE)
    if (!(await exists(path))) return null
    const json = await readTextFile(path)
    const parsed = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    if (parsed.version !== FOLD_VERSION) return null
    if (typeof parsed.files !== 'object' || parsed.files === null) return null
    return parsed as PersistedFoldState
  }
  catch (e) {
    console.warn('加载折叠状态失败', e)
    return null
  }
}

export async function saveFoldState(s: PersistedFoldState): Promise<void> {
  if (!tauriOnly()) return
  try {
    const dir = await appDataDir()
    if (!(await exists(dir))) {
      await mkdir(dir, { recursive: true })
    }
    const path = await join(dir, FOLD_FILE)
    await writeTextFile(path, JSON.stringify(s, null, 2))
  }
  catch (e) {
    console.error('保存折叠状态失败', e)
  }
}

// ========== 崩溃恢复草稿(Hot Exit,per-workspace)==========
//
// 脏盘期间定时把当前内容写到 appDataDir/drafts/{workspaceKey}/{id}.json。
// 草稿按工作区隔离:在 A 工作区编辑的未保存内容不会在打开 B 工作区时恢复,
// 只在下次打开 A 工作区时静默恢复(Hot Exit 语义,同 VSCode)。
//
// workspaceKey = encodePathAsId(workspaceRoot),与 versions/ 中的 pathId 同款逻辑。
// 无工作区(无 activeRoot)时,草稿不落盘 —— 没有 workspace 归属无法恢复。
//
// 落盘用 .tmp + rename 做原子写:写到一半进程死了不会留半截文件污染启动。

const DRAFTS_DIR = 'drafts'
const DRAFT_VERSION = 2

export interface Draft {
  version: number
  id: string
  /** 草稿对应的原文件路径;null 表示新建未保存的文档 */
  originalPath: string | null
  /** 草稿 markdown 内容 */
  content: string
  /** 草稿落盘时间戳 (ms) */
  savedAt: number
}

/**
 * 把工作区根路径编码成合法目录名。
 * 与 versions/ 的 encodePathAsId 逻辑完全一致,复用同一编码。
 */
function encodeWorkspaceKey(workspaceRoot: string): string {
  const bytes = new TextEncoder().encode(workspaceRoot)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/[/+=]/g, '_')
}

async function ensureWorkspaceDraftsDir(workspaceRoot: string): Promise<string | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const key = encodeWorkspaceKey(workspaceRoot)
    const wsDraftsDir = await join(dir, DRAFTS_DIR, key)
    if (!(await exists(wsDraftsDir))) {
      await mkdir(wsDraftsDir, { recursive: true })
    }
    return wsDraftsDir
  }
  catch (e) {
    console.error('创建 workspace drafts 目录失败', e)
    return null
  }
}

async function workspaceDraftsDirPath(workspaceRoot: string): Promise<string | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const key = encodeWorkspaceKey(workspaceRoot)
    return await join(dir, DRAFTS_DIR, key)
  }
  catch {
    return null
  }
}

function draftFileName(id: string): string {
  return `${id}.json`
}

/**
 * 写一份草稿到指定工作区目录。原子写:先写 .tmp,再 rename 到目标。
 * 失败仅记录日志不抛 —— 草稿写盘失败不能让主流程(键入/自动保存)炸。
 */
export async function saveDraft(workspaceRoot: string, draft: Draft): Promise<void> {
  try {
    const draftsDir = await ensureWorkspaceDraftsDir(workspaceRoot)
    if (!draftsDir) return
    const finalPath = await join(draftsDir, draftFileName(draft.id))
    const tmpPath = await join(draftsDir, `${draft.id}.json.tmp`)
    await writeTextFile(tmpPath, JSON.stringify(draft, null, 2))
    await rename(tmpPath, finalPath)
  }
  catch (e) {
    console.error('保存草稿失败', e)
  }
}


/**
 * 读取指定工作区下某条草稿的单条内容(启动恢复用)。
 */
export async function loadDraft(workspaceRoot: string, id: string): Promise<Draft | null> {
  if (!tauriOnly()) return null
  try {
    const draftsDir = await workspaceDraftsDirPath(workspaceRoot)
    if (!draftsDir) return null
    const path = await join(draftsDir, draftFileName(id))
    if (!(await exists(path))) return null
    const json = await readTextFile(path)
    const parsed = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    if (parsed.version !== DRAFT_VERSION) return null
    if (typeof parsed.id !== 'string' || typeof parsed.content !== 'string') return null
    return parsed as Draft
  }
  catch (e) {
    console.warn(`读取草稿 ${id} 失败`, e)
    return null
  }
}

/**
 * 删一个草稿。失败仅记录日志 —— 删不掉不应该阻塞恢复流程。
 */
export async function deleteDraft(workspaceRoot: string, id: string): Promise<void> {
  if (!tauriOnly()) return
  try {
    const draftsDir = await workspaceDraftsDirPath(workspaceRoot)
    if (!draftsDir) return
    const path = await join(draftsDir, draftFileName(id))
    if (await exists(path)) {
      await remove(path)
    }
  }
  catch (e) {
    console.error(`删除草稿 ${id} 失败`, e)
  }
}

// ========== 本地版本时间线(#local-timeline) ==========
//
// 每次保存(手动 / 自动 / 失焦)写一份快照到 appDataDir/versions/{pathId}/{timestamp}.json。
// 与草稿(drafts/)分工:草稿是 dirty 期间 30s 定时落盘用于崩溃恢复,写盘成功后清除;
// 版本快照是保存点的只读归档,保留最近 N 个供用户浏览 / diff / 恢复。
//
// 落盘用 .tmp + rename 做原子写,同 draft 模式。

const VERSIONS_DIR = 'versions'
const VERSION_SNAPSHOT_VERSION = 1
/** 每个文件保留的最多快照数(对齐 VS Code maxFileEntries 默认值)。超出时按 savedAt 修剪最旧的。 */
export const VERSION_SNAPSHOT_CAP = 50

/** 快照最长保留天数(对齐 VS Code 30 天过期清理)。超出天数的快照在 prune 时删除。 */
export const VERSION_SNAPSHOT_MAX_AGE_DAYS = 30
const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * 自动保存快照合并窗口:连续两次 auto 保存间隔在此窗口内,新快照替换旧快照
 * (删旧 + 写新),而非追加,避免版本历史被 +1/-1 碎片条目淹没。
 * manual / blur 保存始终新建独立快照(用户明确的保存意图)。
 *
 * 判断在 persistence 层基于磁盘真实快照进行,**不依赖 versionHistoryStore 的
 * 内存缓存** —— 该缓存只在用户打开版本历史面板时才填充,若判断依赖它,
 * 面板未打开 / 重启 / 切换文件期间合并会静默失效,磁盘堆积碎片快照。
 */
const AUTO_SNAPSHOT_MERGE_WINDOW_MS = 5 * 60 * 1000

export type SnapshotTrigger = 'manual' | 'auto' | 'blur'

export interface VersionSnapshot {
  version: number
  /** 快照 id,用 savedAt 时间戳字符串,同一文件内唯一 */
  id: string
  /** 原文件绝对路径 */
  filePath: string
  /** 保存时的 markdown 内容 */
  content: string
  /** 保存时间戳 (ms) */
  savedAt: number
  /** 保存触发方式 */
  trigger: SnapshotTrigger
}

/** saveVersionSnapshot 的落盘结果,供 store 同步 versionHistoryStore 内存缓存。 */
export interface VersionSnapshotCommitResult {
  /** 实际写入的快照;回到合并起点 / 写盘失败时为 null */
  snapshot: VersionSnapshot | null
  /** 被合并删掉的旧快照 id(供 UI 缓存移除);未发生合并时为 null */
  mergedOldId: string | null
}

/** 把文件绝对路径编码成合法目录名(同 document.ts 的 encodePathAsId 逻辑)。 */
function encodePathAsId(path: string): string {
  const bytes = new TextEncoder().encode(path)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/[/+=]/g, '_')
}

async function ensureVersionsDir(): Promise<string | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const versionsDir = await join(dir, VERSIONS_DIR)
    if (!(await exists(versionsDir))) {
      await mkdir(versionsDir, { recursive: true })
    }
    return versionsDir
  }
  catch (e) {
    console.error('创建 versions 目录失败', e)
    return null
  }
}

async function ensureFileVersionsDir(filePath: string): Promise<string | null> {
  const versionsDir = await ensureVersionsDir()
  if (!versionsDir) return null
  const pathId = encodePathAsId(filePath)
  const fileDir = await join(versionsDir, pathId)
  if (!(await exists(fileDir))) {
    await mkdir(fileDir, { recursive: true })
  }
  return fileDir
}

/** 原子写一份快照文件:先写 .tmp 再 rename。成功返回 true。
 *  失败仅记录日志不抛 —— 快照写盘失败不能让保存主流程炸。 */
async function writeSnapshotFile(snapshot: VersionSnapshot): Promise<boolean> {
  try {
    const fileDir = await ensureFileVersionsDir(snapshot.filePath)
    if (!fileDir) return false
    const fileName = `${snapshot.id}.json`
    const finalPath = await join(fileDir, fileName)
    const tmpPath = await join(fileDir, `${fileName}.tmp`)
    await writeTextFile(tmpPath, JSON.stringify(snapshot, null, 2))
    await rename(tmpPath, finalPath)
    return true
  }
  catch (e) {
    console.error('保存版本快照失败', e)
    return false
  }
}

/**
 * 保存一份版本快照,并在**同一次读盘**内完成 auto 合并判断 + 修剪。
 *
 * 流程:读磁盘全部快照 → 判断 auto 合并(含「回到合并起点」) → 删旧 → 写新
 *      → 按 CAP / 过期天数修剪。合并判断与 prune 共用这一份 `existing`,
 *      不再各自调 loadVersionSnapshots(旧实现每次保存读两次目录)。
 *
 * 判断以磁盘为准,与 UI 内存缓存无关,因此面板未打开 / 重启 / 切换文件时
 * 合并同样生效。store 只需传 filePath / content / trigger,再用返回的
 * `snapshot` + `mergedOldId` 同步版本历史面板缓存即可。
 */
export async function saveVersionSnapshot(
  filePath: string,
  content: string,
  trigger: SnapshotTrigger,
): Promise<VersionSnapshotCommitResult> {
  const result: VersionSnapshotCommitResult = {
    snapshot: null,
    mergedOldId: null,
  }
  if (!tauriOnly()) return result

  const savedAt = Date.now()
  const snapshot: VersionSnapshot = {
    version: VERSION_SNAPSHOT_VERSION,
    id: String(savedAt),
    filePath,
    content,
    savedAt,
    trigger,
  }

  // 一次读盘:合并判断与 prune 共用这份磁盘真相
  const existing = await loadVersionSnapshots(filePath)

  let mergedOldId: string | null = null
  let skipWrite = false
  if (trigger === 'auto') {
    const latest = existing[0]
    if (latest && latest.trigger === 'auto'
      && savedAt - latest.savedAt < AUTO_SNAPSHOT_MERGE_WINDOW_MS) {
      mergedOldId = latest.id
      // 旧 auto 快照的前一条(idx=1)是合并前的基线;新内容与之相同
      // → 回到合并起点,只删旧不写新,避免历史里出现无变化条目
      const prevBeforeMerged = existing[1]
      if (prevBeforeMerged && content === prevBeforeMerged.content) skipWrite = true
    }
  }

  // 删旧(合并)
  if (mergedOldId) await deleteVersionSnapshot(filePath, mergedOldId)

  // 写新
  let written: VersionSnapshot | null = null
  if (!skipWrite && await writeSnapshotFile(snapshot)) written = snapshot

  // prune:基于同一次读盘结果计算,不再二次读目录
  const remaining = existing.filter(s => s.id !== mergedOldId)
  const all = written ? [written, ...remaining] : remaining
  all.sort((a, b) => b.savedAt - a.savedAt)
  const cutoff = savedAt - VERSION_SNAPSHOT_MAX_AGE_DAYS * MS_PER_DAY
  const toDelete: string[] = []
  for (let i = 0; i < all.length; i++) {
    if (i >= VERSION_SNAPSHOT_CAP || all[i].savedAt < cutoff) toDelete.push(all[i].id)
  }
  for (const id of toDelete) {
    if (id !== mergedOldId) await deleteVersionSnapshot(filePath, id)
  }

  result.snapshot = written
  result.mergedOldId = mergedOldId
  return result
}

/**
 * 加载某文件的全部版本快照,按 savedAt 倒序(最新在前)。
 * 目录不存在 / 解析失败 → 返回空数组,不抛。
 */
export async function loadVersionSnapshots(filePath: string): Promise<VersionSnapshot[]> {
  if (!tauriOnly()) return []
  try {
    const dir = await appDataDir()
    const versionsDir = await join(dir, VERSIONS_DIR)
    const pathId = encodePathAsId(filePath)
    const fileDir = await join(versionsDir, pathId)
    if (!(await exists(fileDir))) return []
    const entries = await readDir(fileDir)
    const snapshots: VersionSnapshot[] = []
    for (const entry of entries) {
      if (!entry.name || !entry.name.endsWith('.json')) continue
      try {
        const path = await join(fileDir, entry.name)
        const json = await readTextFile(path)
        const parsed = JSON.parse(json)
        if (typeof parsed !== 'object' || parsed === null) continue
        if (parsed.version !== VERSION_SNAPSHOT_VERSION) continue
        if (typeof parsed.id !== 'string' || typeof parsed.content !== 'string') continue
        if (typeof parsed.filePath !== 'string' || typeof parsed.savedAt !== 'number') continue
        snapshots.push(parsed as VersionSnapshot)
      }
      catch (e) {
        console.warn(`跳过损坏的版本快照 ${entry.name}`, e)
      }
    }
    snapshots.sort((a, b) => b.savedAt - a.savedAt)
    return snapshots
  }
  catch (e) {
    console.warn('加载版本快照失败', e)
    return []
  }
}

/**
 * 删单个版本快照。失败仅记录日志。
 * 仅由 saveVersionSnapshot 的合并 / 修剪路径调用,不再从 store 层暴露。
 */
async function deleteVersionSnapshot(filePath: string, id: string): Promise<void> {
  if (!tauriOnly()) return
  try {
    const dir = await appDataDir()
    const versionsDir = await join(dir, VERSIONS_DIR)
    const pathId = encodePathAsId(filePath)
    const fileDir = await join(versionsDir, pathId)
    const path = await join(fileDir, `${id}.json`)
    if (await exists(path)) {
      await remove(path)
    }
  }
  catch (e) {
    console.error(`删除版本快照 ${id} 失败`, e)
  }
}

// 修剪已并入 saveVersionSnapshot:复用同一次 loadVersionSnapshots 的结果,
// 按 savedAt 倒序保留 VERSION_SNAPSHOT_CAP 条并删除超过 30 天的快照,
// 不再单独读一次目录。

// ========== 工作区(v0.5.0) ==========
//
// `velo-workspaces.json` 记录:用户打开过的工作区根目录列表 + 当前激活的一个
// + 每个工作区下的展开目录路径 / 上次打开文件 / 当前 sidebar tab。
//
// 大纲折叠状态(`velo-outline-state.json`)**仍按文件 path** 存,不迁进
// per-workspace —— 大纲折叠跟工作区无关,跨工作区打开同一文件应仍记住折叠。
//
// 设计选择见 docs/DECISIONS.md ADR-20260623-001(持久化拆分粒度)。

const WORKSPACES_FILE = 'velo-workspaces.json'
// v2(v0.5.5):WorkspaceState 新增 sidebarWidth 字段(侧栏宽度 px,200-600)。
// v3(v0.5.6):active 降级为 main 冷启动 hint;多窗口保存走 patch merge。
// v4(v0.6.x):WorkspaceState 新增 openTabs + activeTab(标签持久化,恢复工作区时重开上次的标签集)。
// v5(v0.7.13):sidebarWidth 从 per-workspace 迁到全局 PersistedSettings.editor;
//   WorkspaceState.sidebarWidth 字段从 JSON 中删除,迁移到 velo-settings.json。
export const WORKSPACES_VERSION = 5

export type SidebarTab = 'outline' | 'files' | 'search' | 'assets' | 'history'

export interface WorkspaceState {
  /** 该工作区下处于展开态的目录绝对路径 */
  expandedDirs: string[]
  /** 该工作区上次活跃的文件绝对路径(用户切回工作区时恢复) */
  lastFile?: string | null
  /** 该工作区下用户上次看的侧边栏 tab */
  sidebarTab?: SidebarTab
  /** 该工作区下最近打开的文件路径,头部 = 最新;cap 10。Ctrl+P 双分区用(v0.5.2). */
  recentFiles?: string[]
  /** 该工作区上次打开的标签文件绝对路径列表(顺序 = 标签条从左到右)。
   *  允许同一 path 出现多次(VSCode 同款 each-instance 独立 undo / 滚动 / 光标)。
   *  写盘由 workspaceStore.setOpenTabsForActiveWorkspace 推;无标签时回退空数组。
   *  v0.6.x。 */
  openTabs?: string[]
  /** 该工作区上次活动的标签绝对路径。restore 时用作 switchTab 目标;
   *  路径不在 openTabs 内(漂移) → 回退到最后一个装载成功的。 */
  activeTab?: string | null
  /** 最近一次打开该工作区的时间戳(ms)，用于最近工作区列表按打开时间降序排序。 */
  lastOpenedAt?: number
}

export interface PersistedWorkspaces {
  version: number
  /** main 窗口冷启动恢复用的最近工作区 hint;动态窗口不把它当作全局 active。 */
  active: string | null
  /** rootPath → 该工作区的局部状态 */
  workspaces: Record<string, WorkspaceState>
}

export interface WorkspacePatch {
  /** 当前窗口的 active root;只作为下一次 main 冷启动 hint 写回。
   *  - string: 有 active workspace,覆盖磁盘
   *  - null: 用户显式关闭工作区,覆盖磁盘为 null
   *  - undefined: 当前窗口无 active workspace(动态窗口 / watcher 误触发),不覆盖磁盘 */
  active: string | null | undefined
  /** 当前窗口改动到的 workspace roots;保存时 merge 到磁盘现有 map。 */
  workspaces: Record<string, WorkspaceState>
  /** 磁盘上已失效、需要从 map 中删掉的 roots(外部删除的目录)。
   *  patch 是 merge 语义,只删内存里的 key 不够 —— 本窗口或别的窗口下一次保存
   *  会把磁盘上的旧 key merge 回来,历史列表里死路径复活。每次 patch 都带上。 */
  removedRoots?: string[]
}

/**
 * 迁移 velo-workspaces.json 到当前版本并写回磁盘。
 *
 * 迁移链：
 * - v1→v2: 补 recentFiles: []（v0.5.2 新增字段）
 * - v2→v3: active 语义降级（无数据变换，仅版本号 +1）
 * - v3→v4: 补 openTabs: [] / activeTab: null（v0.6.x 标签持久化）
 * - v4→v5: 提取 per-workspace sidebarWidth 迁到 velo-settings.json，
 *           从 WorkspaceState 中删除 sidebarWidth 字段
 *
 * **v4→v5 跨文件迁移**：per-workspace sidebarWidth 需写入 velo-settings.json
 * 的 editor.sidebarWidth。全局值优先：settings 文件已有 sidebarWidth 时不覆盖。
 * 迁移后 workspaces JSON 中的 sidebarWidth 字段被删除。
 *
 * 启动时调用一次，之后 loadWorkspaces 只认当前版本。
 * 已迁移 / 文件不存在 / 损坏 → 静默跳过。
 */
export async function migrateWorkspacesIfNeeded(): Promise<void> {
  if (!tauriOnly()) return
  try {
    const dir = await appDataDir()
    const path = await join(dir, WORKSPACES_FILE)
    if (!(await exists(path))) return
    const json = await readTextFile(path)
    let parsed: any
    try { parsed = JSON.parse(json) }
    catch { return }
    if (typeof parsed !== 'object' || parsed === null) return
    if (typeof parsed.version !== 'number') return
    if (parsed.version === WORKSPACES_VERSION) return
    if (typeof parsed.workspaces !== 'object' || parsed.workspaces === null) return

    let changed = false

    // v1→v2: 补 recentFiles
    if (parsed.version < 2) {
      for (const ws of Object.values(parsed.workspaces) as any[]) {
        if (ws && !Array.isArray(ws.recentFiles)) ws.recentFiles = []
      }
      parsed.version = 2
      changed = true
    }

    // v2→v3: active 语义降级，无数据变换
    if (parsed.version < 3) {
      parsed.version = 3
      changed = true
    }

    // v3→v4: 补 openTabs / activeTab
    if (parsed.version < 4) {
      for (const ws of Object.values(parsed.workspaces) as any[]) {
        if (ws) {
          if (!Array.isArray(ws.openTabs)) ws.openTabs = []
          if (typeof ws.activeTab !== 'string') ws.activeTab = null
        }
      }
      parsed.version = 4
      changed = true
    }

    // v4→v5: sidebarWidth 跨文件迁移
    if (parsed.version < 5) {
      // 从 active workspace 提取 sidebarWidth 迁到 velo-settings.json
      const activeRoot: string | null = typeof parsed.active === 'string' ? parsed.active : null
      const activeWs = activeRoot ? parsed.workspaces[activeRoot] : null
      if (activeWs && typeof activeWs.sidebarWidth === 'number') {
        // 全局值优先：settings 文件已有 sidebarWidth 时不覆盖
        await migrateSidebarWidthToSettings(dir, activeWs.sidebarWidth)
      }
      // 从所有 workspace 中删除 sidebarWidth 字段
      for (const ws of Object.values(parsed.workspaces) as any[]) {
        if (ws && typeof ws.sidebarWidth !== 'undefined') {
          delete ws.sidebarWidth
        }
      }
      parsed.version = 5
      changed = true
    }

    if (changed) {
      await writeTextFile(path, JSON.stringify(parsed, null, 2))
    }
  }
  catch (e) {
    console.warn('迁移工作区文件失败', e)
  }
}

/**
 * 把旧 per-workspace sidebarWidth 值写入 velo-settings.json 的 editor.sidebarWidth。
 * 全局值优先：settings 文件已有 sidebarWidth 时不覆盖。
 */
async function migrateSidebarWidthToSettings(dir: string, width: number): Promise<void> {
  try {
    const settingsPath = await join(dir, SETTINGS_FILE)
    if (!(await exists(settingsPath))) return
    const json = await readTextFile(settingsPath)
    let parsed: any
    try { parsed = JSON.parse(json) }
    catch { return }
    if (typeof parsed !== 'object' || parsed === null) return
    if (parsed.version !== SETTINGS_VERSION) return
    const e = parsed.editor
    if (!e || typeof e !== 'object') return
    // 全局值优先：已有 sidebarWidth 时不覆盖
    if (typeof e.sidebarWidth === 'number') return
    e.sidebarWidth = width
    await writeTextFile(settingsPath, JSON.stringify(parsed, null, 2))
  }
  catch {
    // 迁移失败不阻塞，settings 保留默认值
  }
}

/**
 * 读 appDataDir/velo-workspaces.json。
 * 文件不存在 / 解析失败 / 任何 IO 异常 → 返回 null。
 * dev web 端(无 Tauri 运行时)→ 返回 null。
 *
 * **只认当前版本**：旧版本文件应在启动时被 migrateWorkspacesIfNeeded 迁移。
 */
export async function loadWorkspaces(): Promise<PersistedWorkspaces | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const path = await join(dir, WORKSPACES_FILE)
    if (!(await exists(path))) return null
    const json = await readTextFile(path)
    const parsed = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    if (parsed.version !== WORKSPACES_VERSION) return null
    if (typeof parsed.workspaces !== 'object' || parsed.workspaces === null) return null
    return parsed as PersistedWorkspaces
  }
  catch (e) {
    console.warn('加载工作区状态失败', e)
    return null
  }
}

async function saveWorkspaces(s: PersistedWorkspaces): Promise<void> {
  if (!tauriOnly()) return
  try {
    const dir = await appDataDir()
    if (!(await exists(dir))) {
      await mkdir(dir, { recursive: true })
    }
    const path = await join(dir, WORKSPACES_FILE)
    await writeTextFile(path, JSON.stringify({ ...s, version: WORKSPACES_VERSION }, null, 2))
  }
  catch (e) {
    console.error('保存工作区状态失败', e)
  }
}

export async function saveWorkspacePatch(patch: WorkspacePatch): Promise<void> {
  if (!tauriOnly()) return
  try {
    const current = await loadWorkspaces()
    const workspaces: Record<string, WorkspaceState> = {
      ...(current?.workspaces ?? {}),
      ...patch.workspaces,
    }
    for (const root of patch.removedRoots ?? []) delete workspaces[root]
    let active = patch.active !== undefined ? patch.active : (current?.active ?? null)
    // active hint 指向已移除的 root 时一并清掉,否则下次冷启动仍会拿到死路径。
    if (active && (patch.removedRoots ?? []).includes(active)) active = null
    const merged: PersistedWorkspaces = {
      version: WORKSPACES_VERSION,
      // patch.active = undefined:当前窗口无 active workspace(动态窗口 / watcher 误触发),
      //   不覆盖磁盘上已有的 active —— 否则动态窗口切个 sidebarTab 就把 main 窗口持久化
      //   的 active workspace 清成 null。
      // patch.active = null:用户显式关闭工作区,覆盖磁盘为 null。
      // patch.active = string:有 active workspace,正常覆盖。
      active,
      workspaces,
    }
    await saveWorkspaces(merged)
  }
  catch (e) {
    console.error('保存工作区状态失败', e)
  }
}

// ========== 全局最近文件(v0.5.7) ==========
//
// `velo-recent-files.json` 记录跨工作区 / 单文件模式都可用的最近打开 Markdown 文件。
// 它与 `WorkspaceState.recentFiles` 粒度不同:后者只服务当前工作区的 Ctrl+P 最近段。
// openedAt 用于多窗口 patch merge 时做确定性去重排序。

const RECENT_FILES_FILE = 'velo-recent-files.json'
const RECENT_FILES_VERSION = 1
export const RECENT_FILES_CAP = 50

export interface RecentFileEntry {
  path: string
  openedAt: number
}

export interface PersistedRecentFiles {
  version: number
  entries: RecentFileEntry[]
}

export interface RecentFilesPatch {
  upserts?: RecentFileEntry[]
  renames?: Array<{ oldPath: string, newPath: string }>
  /** 精确删除单条文件路径(失效历史记录清理)。与 deletePrefixes 分开,
   *  避免把同名前缀目录下的其它记录一并删掉;一次可带多条,避免并发 patch 竞态。 */
  deletes?: string[]
  deletePrefixes?: string[]
}

function normalizeRecentEntries(entries: unknown): RecentFileEntry[] {
  if (!Array.isArray(entries)) return []
  const byPath = new Map<string, RecentFileEntry>()
  for (const item of entries) {
    if (typeof item !== 'object' || item === null) continue
    const path = (item as { path?: unknown }).path
    const openedAt = (item as { openedAt?: unknown }).openedAt
    if (typeof path !== 'string' || !path) continue
    if (typeof openedAt !== 'number' || !Number.isFinite(openedAt)) continue
    const prev = byPath.get(path)
    if (!prev || openedAt > prev.openedAt) byPath.set(path, { path, openedAt })
  }
  return Array.from(byPath.values())
    .sort((a, b) => b.openedAt - a.openedAt)
    .slice(0, RECENT_FILES_CAP)
}

function applyPathPrefix(path: string, oldPath: string, newPath: string): string {
  if (path === oldPath) return newPath
  if (path.startsWith(oldPath + '/') || path.startsWith(oldPath + '\\')) {
    return newPath + path.slice(oldPath.length)
  }
  return path
}

function hasPathPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + '/') || path.startsWith(prefix + '\\')
}

function applyRecentPatch(entries: RecentFileEntry[], patch: RecentFilesPatch): RecentFileEntry[] {
  let next = normalizeRecentEntries(entries)
  for (const rename of patch.renames ?? []) {
    next = next.map(entry => ({
      ...entry,
      path: applyPathPrefix(entry.path, rename.oldPath, rename.newPath),
    }))
  }
  if (patch.deletes?.length) {
    const deleted = new Set(patch.deletes)
    next = next.filter(entry => !deleted.has(entry.path))
  }
  for (const prefix of patch.deletePrefixes ?? []) {
    next = next.filter(entry => !hasPathPrefix(entry.path, prefix))
  }
  next.push(...(patch.upserts ?? []))
  return normalizeRecentEntries(next)
}

export async function loadRecentFiles(): Promise<PersistedRecentFiles | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    const path = await join(dir, RECENT_FILES_FILE)
    if (!(await exists(path))) return null
    const json = await readTextFile(path)
    const parsed = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    if ((parsed as PersistedRecentFiles).version !== RECENT_FILES_VERSION) return null
    return {
      version: RECENT_FILES_VERSION,
      entries: normalizeRecentEntries((parsed as PersistedRecentFiles).entries),
    }
  }
  catch (e) {
    console.warn('加载最近文件失败', e)
    return null
  }
}

async function saveRecentFiles(s: PersistedRecentFiles): Promise<PersistedRecentFiles | null> {
  if (!tauriOnly()) return null
  try {
    const dir = await appDataDir()
    if (!(await exists(dir))) {
      await mkdir(dir, { recursive: true })
    }
    const path = await join(dir, RECENT_FILES_FILE)
    const normalized: PersistedRecentFiles = {
      version: RECENT_FILES_VERSION,
      entries: normalizeRecentEntries(s.entries),
    }
    await writeTextFile(path, JSON.stringify(normalized, null, 2))
    return normalized
  }
  catch (e) {
    console.error('保存最近文件失败', e)
    return null
  }
}

export async function saveRecentFilesPatch(patch: RecentFilesPatch): Promise<PersistedRecentFiles | null> {
  if (!tauriOnly()) return null
  try {
    const current = await loadRecentFiles()
    const merged: PersistedRecentFiles = {
      version: RECENT_FILES_VERSION,
      entries: applyRecentPatch(current?.entries ?? [], patch),
    }
    return await saveRecentFiles(merged)
  }
  catch (e) {
    console.error('保存最近文件失败', e)
    return null
  }
}
