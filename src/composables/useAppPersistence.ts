import { watch, onBeforeUnmount } from 'vue'
import { useEditorStore } from '@/stores/editor'
import { useDocumentStore } from '@/stores/document'
import { useSystemStore } from '@/stores/system'
import { useShortcutsStore } from '@/stores/shortcuts'
import { useOutlineStore } from '@/stores/outline'
import { useFoldStore } from '@/stores/folding'
import { useWorkspaceStore } from '@/stores/workspace'
import {
  loadSettings, saveSettings, saveOutlineState, saveFoldState,
  saveWorkspacePatch, migrateSettingsIfNeeded, migrateWorkspacesIfNeeded,
  type PersistedSettings,
} from '@/stores/persistence'

const DRAFT_SAVE_INTERVAL_MS = 30_000
const DRAFT_DEBOUNCE_MS = 2_000

function debounce<T extends (...args: never[]) => void>(fn: T, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null
  return (...args: Parameters<T>) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}

export function useAppPersistence() {
  const store = useEditorStore()
  const documentStore = useDocumentStore()
  const systemStore = useSystemStore()
  const shortcutsStore = useShortcutsStore()
  const outlineStore = useOutlineStore()
  const foldStore = useFoldStore()
  const workspaceStore = useWorkspaceStore()

  const autoSave = debounce(() => {
    if (!documentStore.dirty || !documentStore.currentFilePath) return
    void documentStore.save('auto')
  }, 1000)

  watch(
    [() => documentStore.saveMode, () => documentStore.content],
    ([mode]) => {
      if (mode === 'auto') autoSave()
    },
  )

  async function initSettings() {
    await migrateSettingsIfNeeded()
    await migrateWorkspacesIfNeeded()
    const loaded = await loadSettings()
    if (!loaded) return
    store.hydrateSettings(loaded.editor)
    documentStore.hydrateSettings(loaded.document)
    systemStore.hydrateSettings(loaded.system)
    shortcutsStore.hydrateSettings(loaded.shortcuts)
  }

  function snapshotSettings(): PersistedSettings {
    return {
      version: 1,
      editor: store.snapshotSettings(),
      document: documentStore.snapshotSettings(),
      system: systemStore.snapshotSettings(),
      shortcuts: shortcutsStore.snapshotSettings(),
    }
  }

  const debouncedSettingsSave = debounce(() => {
    void saveSettings(snapshotSettings())
  }, 500)

  const debouncedOutlineSave = debounce(() => {
    void saveOutlineState({
      version: 1,
      files: outlineStore.snapshot(),
    })
  }, 500)

  const debouncedFoldSave = debounce(() => {
    void saveFoldState({
      version: 1,
      files: foldStore.snapshot(),
    })
  }, 500)

  const debouncedWorkspaceSave = debounce(() => {
    void saveWorkspacePatch(workspaceStore.snapshotActiveForPersistence())
  }, 500)

  const debouncedDraftSave = debounce(() => {
    void documentStore.saveAllDrafts()
  }, DRAFT_DEBOUNCE_MS)

  let savingOnBlur = false
  async function onWindowBlur() {
    if (documentStore.saveMode === 'manual' || !documentStore.dirty) return
    if (savingOnBlur) return
    savingOnBlur = true
    try { await documentStore.save('blur') }
    finally { savingOnBlur = false }
  }

  function onWindowFocus() {
    void documentStore.checkExternalChange()
  }

  function onPageHide() {
    void documentStore.saveAllDrafts()
    void saveWorkspacePatch(workspaceStore.snapshotActiveForPersistence())
  }

  let draftTimer: ReturnType<typeof setInterval> | null = null

  function attachWatchers() {
    draftTimer = setInterval(() => {
      void documentStore.saveAllDrafts()
    }, DRAFT_SAVE_INTERVAL_MS)

    watch(
      () => documentStore.content,
      () => { debouncedDraftSave() },
    )
    watch(
      [
        () => store.snapshotSettings(),
        () => documentStore.snapshotSettings(),
        () => systemStore.snapshotSettings(),
        () => shortcutsStore.snapshotSettings(),
      ],
      () => { debouncedSettingsSave() },
      { deep: true },
    )
    watch(
      () => outlineStore.collapsedByPath,
      () => { debouncedOutlineSave() },
      { deep: true },
    )
    watch(
      () => foldStore.collapsedByPath,
      () => { debouncedFoldSave() },
      { deep: true },
    )
    watch(
      () => [workspaceStore.activeRoot, workspaceStore.workspaces, workspaceStore.sidebarTab] as const,
      () => { debouncedWorkspaceSave() },
      { deep: true },
    )

    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    window.addEventListener('pagehide', onPageHide)
  }

  onBeforeUnmount(() => {
    if (draftTimer) {
      clearInterval(draftTimer)
      draftTimer = null
    }
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
    window.removeEventListener('pagehide', onPageHide)
  })

  return { initSettings, attachWatchers }
}
