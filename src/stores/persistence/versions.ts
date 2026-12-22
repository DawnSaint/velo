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

// ========== 本地版本时间线(#local-timeline) ==========

const VERSIONS_DIR = 'versions'
const VERSION_SNAPSHOT_VERSION = 1
/** 每个文件保留的最多快照数(对齐 VS Code maxFileEntries 默认值)。 */
export const VERSION_SNAPSHOT_CAP = 50
/** 快照最长保留天数(对齐 VS Code 30 天过期清理)。 */
export const VERSION_SNAPSHOT_MAX_AGE_DAYS = 30
const MS_PER_DAY = 24 * 60 * 60 * 1000
/** 自动保存快照合并窗口：判断以磁盘真实快照为准，不依赖 UI 内存缓存。 */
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

export interface VersionSnapshotCommitResult {
  /** 实际写入的快照;回到合并起点 / 写盘失败时为 null */
  snapshot: VersionSnapshot | null
  /** 被合并删掉的旧快照 id(供 UI 缓存移除);未发生合并时为 null */
  mergedOldId: string | null
}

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

/** 保存一份版本快照,并在同一次读盘内完成 auto 合并判断与修剪。 */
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

  const existing = await loadVersionSnapshots(filePath)

  let mergedOldId: string | null = null
  let skipWrite = false
  if (trigger === 'auto') {
    const latest = existing[0]
    if (latest && latest.trigger === 'auto'
      && savedAt - latest.savedAt < AUTO_SNAPSHOT_MERGE_WINDOW_MS) {
      mergedOldId = latest.id
      const prevBeforeMerged = existing[1]
      if (prevBeforeMerged && content === prevBeforeMerged.content) skipWrite = true
    }
  }

  if (mergedOldId) await deleteVersionSnapshot(filePath, mergedOldId)

  let written: VersionSnapshot | null = null
  if (!skipWrite && await writeSnapshotFile(snapshot)) written = snapshot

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
