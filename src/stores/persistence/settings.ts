import { appDataDir, join } from '@/tauri/path'
import {
  exists,
  readTextFile,
  writeTextFile,
  mkdir,
  tauriOnly,
} from '@/tauri/fs'
import type { ActivityBarItem } from '../editor'
import type { SaveMode } from '../document'
import type { LocalePreference } from '@/i18n/types'
import { getDefaultFontKeys } from '@/utils/fontStacks'

// ========== 用户设置 ==========

export const SETTINGS_FILE = 'velo-settings.json'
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
    /** 编辑器顶部面包屑(可选,默认 true)。 */
    showBreadcrumbs?: boolean
    /** 主题色是否影响文档内容颜色(可选,默认 false)。 */
    themeColorAffectsDoc?: boolean
    /** 括号自动配对(可选,默认 true)。 */
    autoPairEnabled?: boolean
    /** CJK 智能排版格式化设置(可选)。 */
    cjkFormatting?: import('@/lib/cjkFormatter').CJKFormattingSettings
    /** 侧栏视图入口顺序(可选)。缺失项由 normalizeActivityBarOrder 按默认序补齐。 */
    activityBarOrder?: ActivityBarItem[]
    /** 编辑器缩放级别(可选)。默认 1.0,范围 0.5–2.0,步长 0.1。 */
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
    if (e.darkMode !== undefined) {
      delete e.darkMode
      changed = true
    }

    if (e.fontFamily !== undefined) {
      delete e.fontFamily
      changed = true
    }

    if (e.activityBarHidden !== undefined) {
      delete e.activityBarHidden
      changed = true
    }

    const { latin: defaultLatin, cjk: defaultCjk, mono: defaultMono } = getDefaultFontKeys()
    if (e.latinFont === 'system') { e.latinFont = defaultLatin; changed = true }
    if (e.cjkFont === 'system') { e.cjkFont = defaultCjk; changed = true }
    if (e.monoFont === 'system' || e.monoFont === 'dejavu') { e.monoFont = defaultMono; changed = true }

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
