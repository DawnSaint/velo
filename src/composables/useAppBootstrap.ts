import { onMounted, type Ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEditorStore } from '@/stores/editor'
import { useDocumentStore } from '@/stores/document'
import { useOutlineStore } from '@/stores/outline'
import { useFoldStore } from '@/stores/folding'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRecentFilesStore } from '@/stores/recentFiles'
import { loadOutlineState, loadFoldState, loadWorkspaces, saveWorkspacePatch } from '@/stores/persistence'
import { getCurrentWindowLabel, takeWindowCliArgs, type CliArgsPayload } from '@/tauri/window'
import { dirnameSync } from '@/utils/imagePath'
import { mark } from '@/utils/perf'
import type { LeftPanelView } from '@/composables/useSidebarShell'

const MAIN_WINDOW_LABEL = 'main'

interface UseAppBootstrapOptions {
  tauri: boolean
  isFullscreen: Ref<boolean>
  isAlwaysOnTop: Ref<boolean>
  tabsReady: Ref<boolean>
  leftPanelView: Ref<LeftPanelView>
  isMissingPath: (path: string) => Promise<boolean>
  firstExistingRecentPath: () => Promise<string | null>
  attachPersistenceWatchers: () => void
  watchCodeThemes: () => void
  autoCheckUpdate: (openSettings: () => void) => Promise<void>
  showSettingsPanel: (groupId?: string) => void
}

export function useAppBootstrap(opts: UseAppBootstrapOptions) {
  const store = useEditorStore()
  const documentStore = useDocumentStore()
  const outlineStore = useOutlineStore()
  const foldStore = useFoldStore()
  const workspaceStore = useWorkspaceStore()
  const recentFilesStore = useRecentFilesStore()

  onMounted(async () => {
    mark('mounted')

    if (opts.tauri) {
      const fullscreenWin = getCurrentWindow()
      try { opts.isFullscreen.value = await fullscreenWin.isFullscreen() }
      catch { /* ignore */ }
      try { opts.isAlwaysOnTop.value = await fullscreenWin.isAlwaysOnTop() }
      catch { /* ignore */ }
      void fullscreenWin.onResized(() => {
        void fullscreenWin.isFullscreen()
          .then(v => { opts.isFullscreen.value = v })
          .catch(() => {})
      })
    }

    const outlineLoaded = await loadOutlineState()
    if (outlineLoaded?.files) outlineStore.loadFrom(outlineLoaded.files)

    const foldLoaded = await loadFoldState()
    if (foldLoaded?.files) foldStore.loadFrom(foldLoaded.files)

    let windowLabel: string | null = null
    let initialPayload: CliArgsPayload = { files: [], dirs: [] }
    if (opts.tauri) {
      try {
        windowLabel = getCurrentWindowLabel()
        initialPayload = await takeWindowCliArgs(windowLabel)
      }
      catch (e) {
        console.error('读取窗口启动参数失败', e)
      }
    }

    const workspacesLoaded = await loadWorkspaces()
    const shouldRestoreActive = !opts.tauri || (
      windowLabel === MAIN_WINDOW_LABEL
      && !initialPayload.dirs?.[0]
      && !initialPayload.files?.[0]
    )

    let persistedOpenTabs: string[] = []
    let persistedActiveTab: string | null = null
    let restoredEmptyWorkspace = false
    if (workspacesLoaded) workspaceStore.loadFrom(workspacesLoaded, { restoreActive: shouldRestoreActive })

    if (opts.tauri && shouldRestoreActive && workspaceStore.activeRoot) {
      const restoredRoot = workspaceStore.activeRoot
      if (await opts.isMissingPath(restoredRoot)) workspaceStore.removeRoot(restoredRoot)
    }

    if (!initialPayload.dirs?.[0] && !initialPayload.files?.[0]) {
      workspaceStore.setHydrating(false)
    }

    if (shouldRestoreActive && workspaceStore.activeRoot) {
      persistedOpenTabs = (workspaceStore.activeWorkspace.openTabs ?? []).slice()
      persistedActiveTab = workspaceStore.activeWorkspace.activeTab ?? null
      restoredEmptyWorkspace = persistedOpenTabs.length === 0
    }

    if (shouldRestoreActive && persistedOpenTabs.length > 0) {
      const tabsToRestore = store.shellLayout === 'zen'
        ? [persistedActiveTab && persistedOpenTabs.includes(persistedActiveTab) ? persistedActiveTab : persistedOpenTabs[0]]
        : persistedOpenTabs
      documentStore.createTabsFromPaths(tabsToRestore, persistedActiveTab)
      opts.tabsReady.value = true
      void documentStore.loadContentIntoTabs(tabsToRestore, { silent: true })
    }

    await recentFilesStore.hydrate()

    const initialDir = initialPayload.dirs?.[0]
    const initialFile = initialPayload.files?.[0]

    if (initialDir) {
      workspaceStore.setActiveRoot(initialDir)
      workspaceStore.setSidebarTab('files')
      opts.leftPanelView.value = 'sidebar'
    }

    if (initialFile) {
      if (!initialDir) {
        const parentDir = dirnameSync(initialFile)
        if (parentDir) {
          workspaceStore.setActiveRoot(parentDir)
          workspaceStore.setSidebarTab('files')
          opts.leftPanelView.value = 'sidebar'
        }
      }
      workspaceStore.setHydrating(false)
      await documentStore.openPathInTab(initialFile)
    }
    else {
      workspaceStore.setHydrating(false)
    }

    if (
      shouldRestoreActive
      && !initialFile
      && !initialDir
      && !restoredEmptyWorkspace
      && persistedOpenTabs.length === 0
      && store.startupMode === 'last-file'
    ) {
      const lastPath = await opts.firstExistingRecentPath()
      if (lastPath) {
        documentStore.createTabsFromPaths([lastPath], lastPath)
        void documentStore.loadContentIntoTabs([lastPath])
      }
    }

    if (documentStore.tabs.length === 0 && !restoredEmptyWorkspace) documentStore.init('')
    opts.tabsReady.value = true

    opts.attachPersistenceWatchers()
    opts.watchCodeThemes()

    if (opts.tauri) {
      const win = getCurrentWindow()
      await win.onCloseRequested(async (event) => {
        event.preventDefault()
        const dirtyCount = documentStore.tabs.filter(t => t.dirty).length
        await Promise.all([
          dirtyCount > 0 ? documentStore.saveAllDrafts().catch(() => {}) : Promise.resolve(),
          saveWorkspacePatch(workspaceStore.snapshotActiveForPersistence()).catch(() => {}),
        ])
        await win.destroy()
      })
    }

    if (opts.tauri) {
      setTimeout(() => { void opts.autoCheckUpdate(() => opts.showSettingsPanel('system')) }, 10_000)
    }
  })
}
