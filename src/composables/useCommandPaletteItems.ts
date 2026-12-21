// 统一命令面板项(v0.6.2)
//
// 合并原 Ctrl+P 查找文件 + Ctrl+Shift+P 命令面板:单一浮层,首字符分发模式
// ('' = file,'>' = command;@ 标题跳转,: 行号跳转 已接入;# 待接入)。无工作区时 Ctrl+P
// 仍静默(对齐原 ROADMAP 问答约定),Ctrl+Shift+P 命令面板在无工作区时仍可开
// (workspace 类命令 disabled 保留可见)。

import { computed, type ComputedRef, type Ref } from 'vue'
import { t } from '@/i18n'
import { useDocumentStore } from '@/stores/document'
import { useExportStore } from '@/stores/export'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRecentFilesStore } from '@/stores/recentFiles'
import type { CommandPaletteItem } from '@/utils/commandPalette'
import { useEditorStore } from '@/stores/editor'
import { useShortcutsStore } from '@/stores/shortcuts'
import type { SidebarTab } from '@/stores/persistence'
import { basenameOfPath, normalizeDisplayPath } from '@/utils/statusPath'

export function useCommandPaletteItems(opts: {
  tauri: boolean
  isFullscreen: Ref<boolean>
  isAlwaysOnTop: Ref<boolean>
  focusMode: Ref<boolean>
  typewriterMode: Ref<boolean>
  createNewAppWindow: () => void
  toggleFullscreen: () => void
  toggleAlwaysOnTop: () => void
  toggleFocusMode: () => void
  toggleTypewriterMode: () => void
  openFind: () => void
  openReplace: () => void
  openVersionHistory: () => void
  showSettingsPanel: () => void
  openFolderAsWorkspace: () => void
  openQuickOpen: () => void
  openWorkspaceSearch: () => void
  showSidebarTab: (tab: SidebarTab) => void
  openRecentFile: (path: string) => void | Promise<unknown>
  formatCJK: () => void
}): ComputedRef<CommandPaletteItem[]> {
  const documentStore = useDocumentStore()
  const exportStore = useExportStore()
  const workspaceStore = useWorkspaceStore()
  const recentFilesStore = useRecentFilesStore()
  const editorStore = useEditorStore()
  const shortcutsStore = useShortcutsStore()
  const sc = (id: string) => shortcutsStore.formatPrimaryShortcut(id)

  return computed<CommandPaletteItem[]>(() => {
    const needWorkspace = !workspaceStore.activeRoot
    const hasDoc = !!documentStore.activeId
    const items: CommandPaletteItem[] = [
      {
        id: 'file.new',
        title: t('commands.palette.newFile'),
        shortcut: sc('file.new'),
        group: 'app',
        keywords: ['new file', 'new document', 'markdown', '新建文件', '新建'],
        run: () => documentStore.newDoc(),
      },
      ...(opts.tauri ? [{
        id: 'window.new',
        title: t('commands.palette.newWindow'),
        shortcut: sc('window.new'),
        group: 'app' as const,
        keywords: ['new window', '新窗口'],
        run: () => opts.createNewAppWindow(),
      }] : []),
      ...(opts.tauri ? [{
        id: 'window.fullscreen',
        title: opts.isFullscreen.value ? t('commands.palette.exitFullscreen') : t('commands.palette.fullscreen'),
        shortcut: sc('window.fullscreen'),
        group: 'app' as const,
        keywords: ['fullscreen', '全屏'],
        run: () => opts.toggleFullscreen(),
      }] : []),
      ...(opts.tauri ? [{
        id: 'window.alwaysOnTop',
        title: opts.isAlwaysOnTop.value ? t('commands.palette.unpinWindow') : t('commands.palette.pinWindow'),
        group: 'app' as const,
        keywords: ['always on top', 'pin', '置顶', '最前'],
        run: () => opts.toggleAlwaysOnTop(),
      }] : []),
      {
        id: 'editor.focusMode',
        title: opts.focusMode.value ? t('commands.palette.exitFocusMode') : t('commands.palette.focusMode'),
        shortcut: sc('editor.focusMode'),
        group: 'app',
        keywords: ['focus mode', '专注', 'focus'],
        run: () => opts.toggleFocusMode(),
      },
      {
        id: 'editor.typewriterMode',
        title: opts.typewriterMode.value ? t('commands.palette.exitTypewriterMode') : t('commands.palette.typewriterMode'),
        shortcut: sc('editor.typewriterMode'),
        group: 'app',
        keywords: ['typewriter mode', '打字机', 'typewriter', '锁屏'],
        run: () => opts.toggleTypewriterMode(),
      },
      {
        id: 'file.open',
        title: t('commands.palette.openFile'),
        shortcut: sc('file.open'),
        group: 'app',
        keywords: ['open file', '打开文件'],
        run: () => documentStore.open(),
      },
      {
        id: 'file.save',
        title: t('commands.palette.save'),
        shortcut: sc('file.save'),
        group: 'app',
        keywords: ['save file', '保存'],
        hidden: !hasDoc,
        run: () => documentStore.save(),
      },
      {
        id: 'file.saveAs',
        title: t('commands.palette.saveAs'),
        shortcut: sc('file.saveAs'),
        group: 'app',
        keywords: ['save as', '另存为'],
        hidden: !hasDoc,
        run: () => documentStore.saveAs(),
      },
      {
        id: 'file.versionHistory',
        title: t('commands.palette.versionHistory'),
        group: 'app',
        keywords: ['version', 'history', 'timeline', 'snapshot', '版本', '历史', '时间线'],
        disabled: !documentStore.currentFilePath,
        disabledReason: t('commands.palette.saveFileFirst'),
        hidden: !hasDoc,
        run: () => opts.openVersionHistory(),
      },
      {
        id: 'file.export',
        title: exportStore.exporting ? t('commands.palette.exporting') : t('commands.palette.export'),
        shortcut: sc('file.export'),
        group: 'app',
        keywords: ['export', 'html', 'pdf', 'word', 'docx', '导出'],
        disabled: exportStore.exporting,
        disabledReason: t('commands.palette.exporting'),
        hidden: !hasDoc,
        run: () => exportStore.openExportPanel(),
      },
      {
        id: 'edit.find',
        title: t('commands.palette.find'),
        shortcut: sc('edit.find'),
        group: 'app',
        keywords: ['find', 'search current file', '查找'],
        hidden: !hasDoc,
        run: () => opts.openFind(),
      },
      {
        id: 'edit.replace',
        title: t('commands.palette.replace'),
        shortcut: sc('edit.replace'),
        group: 'app',
        keywords: ['replace', '替换'],
        hidden: !hasDoc,
        run: () => opts.openReplace(),
      },
      {
        id: 'editor.toggleSource',
        title: documentStore.sourceMode ? t('commands.palette.switchToWysiwyg') : t('commands.palette.switchToSource'),
        shortcut: sc('editor.toggleSource'),
        group: 'app',
        keywords: ['source mode', 'wysiwyg', 'markdown source', '源码模式', '所见即所得'],
        hidden: !hasDoc,
        run: () => documentStore.toggleSourceMode(),
      },
      {
        id: 'editor.readMode',
        title: documentStore.readOnly ? t('commands.palette.exitReadingMode') : t('commands.palette.readingMode'),
        shortcut: sc('editor.readMode'),
        group: 'app',
        keywords: ['read mode', 'read only', '阅读', '只读'],
        hidden: !hasDoc,
        run: () => { documentStore.readOnly = !documentStore.readOnly },
      },
      {
        id: 'editor.toggleTheme',
        title: editorStore.darkMode ? t('commands.palette.switchToLight') : t('commands.palette.switchToDark'),
        group: 'app',
        keywords: ['theme', 'dark', 'light', '暗色', '浅色', '主题', '深色', '夜间', '日间'],
        run: () => { editorStore.setThemeMode(editorStore.darkMode ? 'light' : 'dark') },
      },
      {
        id: 'editor.toggleShellLayout',
        title: editorStore.shellLayout === 'island' ? t('commands.palette.switchLayoutZen') : t('commands.palette.switchLayoutIsland'),
        group: 'app',
        keywords: ['layout', 'shell', 'island', 'zen', '布局', '界面'],
        run: () => { editorStore.shellLayout = editorStore.shellLayout === 'island' ? 'zen' : 'island' },
      },
      {
        id: 'editor.formatCJK',
        title: t('commands.palette.formatCjk'),
        shortcut: sc('format.cjk'),
        group: 'app',
        keywords: ['format', 'cjk', '排版', '格式化', '中英文', '间距', '全角', '标点', '引号', '空白', '中文'],
        hidden: !hasDoc,
        run: () => opts.formatCJK(),
      },
      {
        id: 'settings.open',
        title: t('commands.palette.openSettings'),
        shortcut: sc('settings.open'),
        group: 'app',
        keywords: ['settings', 'preferences', '设置'],
        run: () => opts.showSettingsPanel(),
      },
      {
        id: 'workspace.openFolder',
        title: t('commands.palette.openFolderWorkspace'),
        group: 'workspace',
        keywords: ['open folder', 'workspace', '打开文件夹', '工作区'],
        run: () => opts.openFolderAsWorkspace(),
      },
      {
        id: 'workspace.quickOpen',
        title: t('commands.palette.quickOpen'),
        shortcut: sc('workspace.quickOpen'),
        group: 'workspace',
        keywords: ['quick open', 'file search', '快速打开'],
        disabled: needWorkspace,
        disabledReason: t('commands.palette.openWorkspaceFirst'),
        run: () => opts.openQuickOpen(),
      },
      {
        id: 'workspace.search',
        title: t('commands.palette.searchWorkspace'),
        shortcut: sc('workspace.search'),
        group: 'workspace',
        keywords: ['workspace search', 'search all files', '搜索工作区', '全局搜索'],
        disabled: needWorkspace,
        disabledReason: t('commands.palette.openWorkspaceFirst'),
        run: () => opts.openWorkspaceSearch(),
      },
      {
        id: 'workspace.files',
        title: t('commands.palette.showWorkspaceFiles'),
        group: 'workspace',
        keywords: ['file tree', 'explorer', 'workspace files', '文件树', '工作区'],
        disabled: needWorkspace,
        disabledReason: t('commands.palette.openWorkspaceFirst'),
        run: () => opts.showSidebarTab('files'),
      },
      {
        id: 'workspace.outline',
        title: t('commands.palette.showOutline'),
        group: 'workspace',
        keywords: ['outline', 'headings', '大纲'],
        run: () => opts.showSidebarTab('outline'),
      },
      {
        id: 'workspace.assets',
        title: t('commands.palette.showAssets'),
        group: 'workspace',
        keywords: ['assets', 'images', 'pictures', '资产'],
        hidden: true,
        run: () => opts.showSidebarTab('assets'),
      },
      {
        id: 'workspace.close',
        title: t('commands.palette.closeWorkspace'),
        group: 'workspace',
        keywords: ['close workspace', '关闭工作区'],
        disabled: needWorkspace,
        disabledReason: t('commands.palette.noOpenWorkspace'),
        run: () => workspaceStore.closeWorkspace(),
      },
    ]

    for (const entry of recentFilesStore.entries.slice(0, 12)) {
      const displayPath = normalizeDisplayPath(entry.path)
      items.push({
        id: `recent:${entry.path}`,
        title: t('commands.palette.openRecentFile', { name: basenameOfPath(entry.path) }),
        subtitle: displayPath,
        group: 'recent',
        keywords: ['recent file', '最近文件', entry.path, displayPath],
        run: () => opts.openRecentFile(entry.path),
      })
    }

    return items
  })
}
