import type { UnwatchFn } from '@/tauri/fs'

/** 文档保存方式：manual 手动保存 / blur 失焦时保存 / auto 编辑后自动写盘。 */
export type SaveMode = 'manual' | 'blur' | 'auto'

/**
 * 单个文档(标签)的可变状态。documentStore 持有 `documents: Map<id, DocState>`
 * + `activeId` 实现多标签;对外仍暴露 `content` / `currentFilePath` / `dirty` 等
 * computed 代理到 active doc,使历史消费方无需改动。
 */
export interface DocState {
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
   */
  pendingPmDoc?: unknown
  /**
   * 外部修改检测的「磁盘原文 → canonical」memo。
   */
  externalCanonicalCache?: { raw: string; canonical: string }
}

let docIdSeq = 0
export function nextDocId(): string {
  return `doc-${++docIdSeq}`
}

export function newBlankDoc(id: string): DocState {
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

export function docFileName(d: DocState, untitledLabel: string): string {
  if (d.virtualFileName) return d.virtualFileName
  if (!d.currentFilePath) return untitledLabel
  const parts = d.currentFilePath.split(/[\\/]/)
  return parts[parts.length - 1] || untitledLabel
}

export function isPristineBlank(d: DocState | undefined): d is DocState {
  if (!d) return false
  return d.currentFilePath === null && d.virtualFileName === null && d.content === '' && d.lastSavedContent === ''
}
