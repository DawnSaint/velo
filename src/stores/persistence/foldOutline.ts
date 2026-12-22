import { appDataDir, join } from '@/tauri/path'
import {
  exists,
  readTextFile,
  writeTextFile,
  mkdir,
  tauriOnly,
} from '@/tauri/fs'

// ========== 大纲折叠状态 ==========

const OUTLINE_FILE = 'velo-outline-state.json'
const OUTLINE_VERSION = 1

export interface PersistedOutlineState {
  version: number
  // path → 该文件下处于折叠态的标题 key 数组
  files: Record<string, string[]>
}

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

// ========== 块级折叠状态 ==========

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
