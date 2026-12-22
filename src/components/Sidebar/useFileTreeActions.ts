import { nextTick, type ComputedRef, type Ref } from 'vue'
import { convertFileSrc } from '@tauri-apps/api/core'
import { remove as fsRemove, tauriOnly } from '@/tauri/fs'
import { join } from '@/tauri/path'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { newAppWindow } from '@/tauri/window'
import { useI18n } from '@/i18n'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRecentFilesStore } from '@/stores/recentFiles'
import { useDocumentStore } from '@/stores/document'
import { useNotifyStore } from '@/stores/notify'
import { useConfirmStore } from '@/stores/confirm'
import { useImagePreviewStore } from '@/stores/imagePreview'
import { writeClipboardText } from '@/utils/clipboard'
import { relativePathWithinRoot } from '@/utils/statusPath'
import type { TreeNode } from './useTreeData'
import type { VisualItem } from './useVirtualScroll'
import {
  MD_EXT_RE,
  basename,
  formatFsError,
  isImageName,
  parentDirOfPath,
} from './treeUtils'

export interface UseFileTreeActionsOptions {
  dirIndex: Map<string, TreeNode>
  loadDirChildren: (node: TreeNode) => Promise<void>
  closeContextMenu: () => void
  rootCollapsed: Ref<boolean>
  flatItems: ComputedRef<VisualItem[]>
  scrollContainerRef: Ref<HTMLElement | null>
  treeRootRef: Ref<HTMLDivElement | null>
  rowHeight: number
  updateViewport: () => void
}

/** 文件树节点操作集合：预览、打开、新建目标计算、删除确认、剪贴板、资源管理器显示与外部定位高亮。 */
export function useFileTreeActions(opts: UseFileTreeActionsOptions) {
  const { t } = useI18n()
  const workspace = useWorkspaceStore()
  const recentFiles = useRecentFilesStore()
  const documentStore = useDocumentStore()
  const notify = useNotifyStore()

  /** 「新建 X」的目标目录:目录节点 = 自身;文件节点 = 父目录(创建兄弟项)。 */
  function targetDirForNew(node: TreeNode): string {
    return node.isDir ? node.fullPath : parentDirOfPath(node.fullPath)
  }

  /** 点击图片 → lightbox 预览，同目录已加载图片作为一组。 */
  function openImagePreview(node: TreeNode) {
    const parent = opts.dirIndex.get(parentDirOfPath(node.fullPath))
    const siblings = (parent?.children ?? [node]).filter(c => !c.isDir && isImageName(c.name))
    const list = siblings.map(c => ({
      url: convertFileSrc(c.fullPath),
      name: c.name,
      absPath: c.fullPath,
    }))
    const idx = siblings.findIndex(c => c.fullPath === node.fullPath)
    useImagePreviewStore().open(list, Math.max(0, idx))
  }

  async function openInEditor(node: TreeNode) {
    opts.closeContextMenu()
    if (node.isDir || !MD_EXT_RE.test(node.name)) return
    const ok = await documentStore.openPathInTab(node.fullPath)
    if (!ok) return
    workspace.setLastFile(node.fullPath)
  }

  function openAsWorkspace(node: TreeNode) {
    opts.closeContextMenu()
    if (!node.isDir) return
    if (tauriOnly()) {
      void newAppWindow({ dirs: [node.fullPath] })
    }
    else {
      workspace.setActiveRoot(node.fullPath)
    }
  }

  async function confirmAndDelete(node: TreeNode) {
    const isDir = node.isDir
    const name = node.name
    const dirtyOpen = documentStore.countDirtyTabsUnder(node.fullPath)
    let message: string
    if (isDir) {
      message = dirtyOpen > 0
        ? t('sidebar.fileTree.deleteDirDirtyMessage', { name, count: dirtyOpen })
        : t('sidebar.fileTree.deleteDirMessage', { name })
    }
    else {
      message = dirtyOpen > 0
        ? t('sidebar.fileTree.deleteFileDirtyMessage', { name })
        : t('sidebar.fileTree.deleteFileMessage', { name })
    }
    const ok = await useConfirmStore().ask({
      title: t('sidebar.fileTree.confirmDeleteTitle'),
      message,
      detail: node.fullPath,
      confirmText: dirtyOpen > 0 ? t('sidebar.fileTree.deleteAnyway') : t('sidebar.fileTree.delete'),
      cancelText: t('common.cancel'),
      kind: 'danger',
    })
    if (!ok) return
    const parentDir = parentDirOfPath(node.fullPath)
    try {
      await fsRemove(node.fullPath, { recursive: isDir })
      workspace.removePathPrefix(node.fullPath)
      recentFiles.removePathPrefix(node.fullPath)
      const parent = opts.dirIndex.get(parentDir)
      if (parent) await opts.loadDirChildren(parent)
      if (documentStore.countOpenTabsUnder(node.fullPath) > 0) {
        await documentStore.closeTabsUnderPath(node.fullPath)
      }
      opts.closeContextMenu()
    }
    catch (e) {
      notify.error(formatFsError(e, t('sidebar.fileTree.deleteFailed')))
    }
  }

  async function revealInExplorer(node: TreeNode) {
    try { await revealItemInDir(node.fullPath) }
    catch (e) {
      notify.error(formatFsError(e, t('shell.tabBar.revealInExplorerFailed')))
    }
    finally { opts.closeContextMenu() }
  }

  async function copyPathToClipboard(text: string, what: string) {
    const ok = await writeClipboardText(text)
    if (!ok) {
      notify.error(t('shell.tabBar.copyFailed', { what }))
    }
    opts.closeContextMenu()
  }

  function onCopyPath(node: TreeNode) {
    void copyPathToClipboard(node.fullPath, t('shell.tabBar.copyWhatPath'))
  }

  function onCopyRelativePath(node: TreeNode) {
    const rel = relativePathWithinRoot(node.fullPath, workspace.activeRoot) ?? basename(node.fullPath)
    void copyPathToClipboard(rel, t('shell.tabBar.copyWhatRelativePath'))
  }

  /** 把 path 在文件树中高亮定位。已展开 / 已加载的子树无副作用。 */
  async function revealFile(filePath: string, options?: { flash?: boolean }): Promise<void> {
    const root = workspace.activeRoot
    if (!root) return
    if (filePath !== root && !filePath.startsWith(root + '/') && !filePath.startsWith(root + '\\')) return

    if (opts.rootCollapsed.value) opts.rootCollapsed.value = false

    const rel = filePath.slice(root.length).replace(/^[\\/]+/, '')
    if (rel) {
      const segments = rel.split(/[\\/]+/)
      let cur = root
      // 必须用 join()：Windows 上 fullPath 用 \，手动拼接 / 会导致 dirIndex key 不匹配。
      for (let i = 0; i < segments.length - 1; i++) {
        cur = await join(cur, segments[i])
        workspace.setDirExpanded(cur, true)
        const parent = opts.dirIndex.get(cur)
        if (parent && parent.children === undefined) {
          try { await opts.loadDirChildren(parent) }
          catch { /* 单层失败不影响其它层级 */ }
        }
      }
    }

    await nextTick()
    await nextTick()

    const items = opts.flatItems.value
    const targetIdx = items.findIndex(
      item => item.kind === 'node' && item.node.fullPath === filePath,
    )
    if (targetIdx === -1) return

    const container = opts.scrollContainerRef.value
    if (container) {
      const viewportH = container.clientHeight
      const targetTop = targetIdx * opts.rowHeight
      container.scrollTop = Math.max(0, targetTop - Math.floor(viewportH / 2) + Math.floor(opts.rowHeight / 2))
      opts.updateViewport()
    }

    await nextTick()

    const row = opts.treeRootRef.value?.querySelector(`[title="${CSS.escape(filePath)}"]`) as HTMLElement | null
    if (!row) return
    if (options?.flash !== false) {
      row.classList.add('reveal-flash')
      window.setTimeout(() => row.classList.remove('reveal-flash'), 1500)
    }
  }

  return {
    targetDirForNew,
    openImagePreview,
    openInEditor,
    openAsWorkspace,
    confirmAndDelete,
    revealInExplorer,
    onCopyPath,
    onCopyRelativePath,
    revealFile,
  }
}
