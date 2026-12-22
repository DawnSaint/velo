import { appDataDir, join } from '@/tauri/path'
import {
  exists,
  readTextFile,
  writeTextFile,
  mkdir,
  tauriOnly,
} from '@/tauri/fs'
import { SETTINGS_FILE, SETTINGS_VERSION } from './settings'

// ========== 工作区 ==========

const WORKSPACES_FILE = 'velo-workspaces.json'
export const WORKSPACES_VERSION = 5

export type SidebarTab = 'outline' | 'files' | 'search' | 'assets' | 'history'

export interface WorkspaceState {
  expandedDirs: string[]
  lastFile?: string | null
  sidebarTab?: SidebarTab
  recentFiles?: string[]
  openTabs?: string[]
  activeTab?: string | null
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
  /** undefined 表示当前窗口无 active workspace，不覆盖磁盘；null 表示显式关闭。 */
  active: string | null | undefined
  workspaces: Record<string, WorkspaceState>
  /** patch 为 merge 语义，失效 root 须显式带上以防死路径复活。 */
  removedRoots?: string[]
}

/**
 * 迁移 velo-workspaces.json 到当前版本并写回磁盘(v1→v5)。
 * v4→v5 会把 active workspace 的 sidebarWidth 跨文件迁到 velo-settings.json（全局值优先）。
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

    if (parsed.version < 2) {
      for (const ws of Object.values(parsed.workspaces) as any[]) {
        if (ws && !Array.isArray(ws.recentFiles)) ws.recentFiles = []
      }
      parsed.version = 2
      changed = true
    }

    if (parsed.version < 3) {
      parsed.version = 3
      changed = true
    }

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

    if (parsed.version < 5) {
      const activeRoot: string | null = typeof parsed.active === 'string' ? parsed.active : null
      const activeWs = activeRoot ? parsed.workspaces[activeRoot] : null
      if (activeWs && typeof activeWs.sidebarWidth === 'number') {
        await migrateSidebarWidthToSettings(dir, activeWs.sidebarWidth)
      }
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
    if (typeof e.sidebarWidth === 'number') return
    e.sidebarWidth = width
    await writeTextFile(settingsPath, JSON.stringify(parsed, null, 2))
  }
  catch {
    // 迁移失败不阻塞，settings 保留默认值
  }
}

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
    if (active && (patch.removedRoots ?? []).includes(active)) active = null
    const merged: PersistedWorkspaces = {
      version: WORKSPACES_VERSION,
      active,
      workspaces,
    }
    await saveWorkspaces(merged)
  }
  catch (e) {
    console.error('保存工作区状态失败', e)
  }
}
