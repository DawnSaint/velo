import {
  saveDraft as saveDraftToFs,
  deleteDraft as deleteDraftFromFs,
} from './persistence'
import type { DocState } from './documentTypes'

const UNTITLED_DRAFT_PREFIX = 'untitled'
const FALLBACK_NO_WORKSPACE = '_no_workspace'

export function encodePathAsId(path: string): string {
  const bytes = new TextEncoder().encode(path)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/[/+=]/g, '_')
}

export function resolveDraftWorkspaceRoot(activeRoot: string | null): string {
  return activeRoot ?? FALLBACK_NO_WORKSPACE
}

export function draftIdForDoc(d: DocState): string | null {
  if (!d.currentFilePath) {
    return `${UNTITLED_DRAFT_PREFIX}-${d.id}`
  }
  try {
    return `file-${encodePathAsId(d.currentFilePath)}`
  }
  catch {
    return null
  }
}

export async function saveDraftForDoc(ws: string, d: DocState): Promise<void> {
  if (d.content === d.lastSavedContent) return
  const id = draftIdForDoc(d)
  if (!id) return
  await saveDraftToFs(ws, {
    version: 2,
    id,
    originalPath: d.currentFilePath,
    content: d.content,
    savedAt: Date.now(),
  })
}

export async function clearDraftFileForDoc(ws: string, d: DocState): Promise<void> {
  const id = draftIdForDoc(d)
  if (!id) return
  await deleteDraftFromFs(ws, id)
}
