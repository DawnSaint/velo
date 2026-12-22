// 持久化层统一出口：按域拆分为 ./persistence/{settings,foldOutline,drafts,versions,workspaces,recentFiles}。
// 此文件仅做重导出，保持既有调用方 import 路径与公开接口不变。

export {
  SETTINGS_VERSION,
  type PersistedSettings,
  migrateSettingsIfNeeded,
  loadSettings,
  saveSettings,
} from './persistence/settings'

export {
  type PersistedOutlineState,
  loadOutlineState,
  saveOutlineState,
  type PersistedFoldState,
  loadFoldState,
  saveFoldState,
} from './persistence/foldOutline'

export {
  type Draft,
  saveDraft,
  loadDraft,
  deleteDraft,
} from './persistence/drafts'

export {
  VERSION_SNAPSHOT_CAP,
  VERSION_SNAPSHOT_MAX_AGE_DAYS,
  type SnapshotTrigger,
  type VersionSnapshot,
  type VersionSnapshotCommitResult,
  saveVersionSnapshot,
  loadVersionSnapshots,
} from './persistence/versions'

export {
  WORKSPACES_VERSION,
  type SidebarTab,
  type WorkspaceState,
  type PersistedWorkspaces,
  type WorkspacePatch,
  migrateWorkspacesIfNeeded,
  loadWorkspaces,
  saveWorkspacePatch,
} from './persistence/workspaces'

export {
  RECENT_FILES_CAP,
  type RecentFileEntry,
  type PersistedRecentFiles,
  type RecentFilesPatch,
  loadRecentFiles,
  saveRecentFilesPatch,
} from './persistence/recentFiles'
