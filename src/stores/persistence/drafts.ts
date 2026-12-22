import { appDataDir, join } from '@/tauri/path'
import {
  exists,
  readTextFile,
  writeTextFile,
  mkdir,
  remove,
  rename,
  tauriOnly,
} from '@/tauri/fs'

// ========== 崩溃恢复草稿(Hot Exit,per-workspace)==========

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

/** 原子写一份草稿到指定工作区目录(.tmp + rename)。 */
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
