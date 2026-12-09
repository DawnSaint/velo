<script setup lang="ts">
// 侧边栏:统一收纳顶部导航分段胶囊 + 当前活动视图内容 + 底部设置与工作区切换器。
// tab 状态仍走 `workspaceStore.sidebarTab`,保持 per-workspace 持久化语义不变。
//
// 互斥渲染(v-if 而非 v-show):大纲组件持有 scroll-spy DOM 监听 / 文件树持有
// dirIndex Map,各自的 onMounted/onUnmounted 生命周期同时活着会争 scroll
// container / 多余 readDir。WorkspaceSearchPanel 同样按 v-if 切换,关闭时
// onBeforeUnmount 自动 cancel 当前搜索 run,避免悬挂 controller。

import { computed, onBeforeUnmount, ref } from 'vue'
import { ChevronDown, Image as ImageIcon, History, Settings } from '@lucide/vue'
import EditorOutline from './EditorOutline.vue'
import FileTree from './FileTree.vue'
import AssetPanel from './AssetPanel.vue'
import VersionHistoryPanel from './VersionHistoryPanel.vue'
import SidebarSegmentedNav from './SidebarSegmentedNav.vue'
import SidebarPanelHeader from './SidebarPanelHeader.vue'
import WorkspaceSearchPanel from '@/components/WorkspaceSearchPanel.vue'
import type { WorkspaceSearchHit } from '@/utils/workspaceSearch'
import { useWorkspaceStore } from '@/stores/workspace'
import type { SidebarTab } from '@/stores/persistence'
import { basenameOfPath, normalizeDisplayPath } from '@/utils/statusPath'

defineProps<{
  modelValue: string
  filePath: string | null
  /** 设置 tab 是否激活。激活时大纲 / 资产面板显示空态(无文档上下文),
   *  files / search 正常渲染(设置保持激活,用户可浏览文件树 / 搜索)。 */
  settingsActive?: boolean
  /** 每次切到 search tab 时由 App.vue 提供的初始 query(从选区带入) */
  workspaceSearchInitialQuery?: string
  /** 工作区搜索 scope(子目录);null 表示工作区根 */
  workspaceSearchScopeDir?: string | null
  /** 替换完成后的一次性状态文案(App.vue 写入,显示后由 panel 自己的 status 接管) */
  workspaceSearchReplaceStatus?: string
  /** 替换 / scope 变化等"需要重跑搜索"信号 —— 每次自增触发 panel scheduleSearch */
  workspaceSearchRerunToken?: number
  /** Ctrl+Shift+H 触发 panel 展开替换行并聚焦信号 */
  workspaceSearchOpenReplaceToken?: number
}>()

const emit = defineEmits<{
  'workspace-search-close': []
  'workspace-search-open-result': [WorkspaceSearchHit]
  'workspace-search-clear-scope': []
  'workspace-search-apply-replace': [{ hits: WorkspaceSearchHit[], replacement: string, scope: 'one' | 'all' }]
  /** 文件树右键菜单「在此文件夹中搜索」透传给 App.vue */
  'search-in-folder': [string]
  /** 资产面板:点击图片条目 → 定位到编辑器中对应 image 节点 */
  'locate-image': [src: string, occurrence: number]
  /** 资产面板:复制/移动图片到工作区 assets/<docName>/ → 重写编辑器内引用路径 */
  'reorganize-asset': [payload: { oldAbsPath: string; newSrc: string; mode: 'copy' | 'move' }]
  /** 底部设置入口点击 → 打开/激活设置页 */
  'select-settings': []
  /** 底部工作区切换器:打开文件夹 */
  'pick-workspace': []
  /** 底部工作区切换器:切换/关闭工作区 */
  'set-active-root': [root: string | null]
}>()

const workspace = useWorkspaceStore()
const fileTreeRef = ref<InstanceType<typeof FileTree> | null>(null)

// ===== 底部工作区切换浮层 =====
const workspaceMenuOpen = ref(false)
const workspaceLabel = computed(() =>
  workspace.activeRoot ? basenameOfPath(workspace.activeRoot) : '无工作区',
)
const workspaceTitle = computed(() =>
  workspace.activeRoot ? normalizeDisplayPath(workspace.activeRoot) : '未打开工作区',
)

function closeWorkspaceMenu() {
  workspaceMenuOpen.value = false
}

function toggleWorkspaceMenu() {
  workspaceMenuOpen.value = !workspaceMenuOpen.value
}

function selectRoot(root: string | null) {
  emit('set-active-root', root)
  closeWorkspaceMenu()
}

function pickWorkspace() {
  emit('pick-workspace')
  closeWorkspaceMenu()
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!workspaceMenuOpen.value) return
  const target = event.target as HTMLElement | null
  if (!target?.closest('[data-sidebar-workspace-menu]')) closeWorkspaceMenu()
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (workspaceMenuOpen.value && event.key === 'Escape') closeWorkspaceMenu()
}

document.addEventListener('pointerdown', onDocumentPointerDown)
document.addEventListener('keydown', onDocumentKeydown)

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})

defineExpose({
  /** 工作区根目录子树脏 → 重拉。给 App.vue 的 fs.watch 回调用。 */
  refreshDir(dirPath: string) {
    fileTreeRef.value?.refreshDir(dirPath)
  },
  /** 在文件树中高亮定位到指定文件。给 TabBar「在文件树中显示」/ 点 tab 定位用。 */
  async revealFile(filePath: string, options?: { flash?: boolean }) {
    await fileTreeRef.value?.revealFile(filePath, options)
  },
})

function onSelectTab(tab: SidebarTab) {
  workspace.setSidebarTab(tab)
}

function onSearchClose() {
  emit('workspace-search-close')
}

function onSearchOpenResult(hit: WorkspaceSearchHit) {
  emit('workspace-search-open-result', hit)
}

function onSearchClearScope() {
  emit('workspace-search-clear-scope')
}

function onSearchApplyReplace(payload: { hits: WorkspaceSearchHit[], replacement: string, scope: 'one' | 'all' }) {
  emit('workspace-search-apply-replace', payload)
}

function onFileTreeSearchInFolder(dirPath: string) {
  emit('search-in-folder', dirPath)
}

function onLocateImage(src: string, occurrence: number) {
  emit('locate-image', src, occurrence)
}

function onReorganizeAsset(payload: { oldAbsPath: string; newSrc: string; mode: 'copy' | 'move' }) {
  emit('reorganize-asset', payload)
}
</script>

<template>
  <!-- min-w-0(v0.5.5):替换原 min-w-64(256px),让外层 splitter 拉到 200px 时不被截断。
       子组件 FileTree / EditorOutline 自己用 truncate 处理长文本,不需要硬最小宽度。
       overflow-hidden 防止拖到接近 200px 时内部滚动容器溢出。 -->
  <div class="flex h-full min-w-0 flex-col overflow-hidden">
    <!-- 水平分段胶囊视图切换(替代旧竖向 ActivityBar) -->
    <SidebarSegmentedNav
      :active="workspace.sidebarTab"
      @select="onSelectTab"
    />

    <!-- 互斥内容:设置激活时资产 / 历史面板显示空态(无文档上下文);
         outline 空态由 EditorOutline 自身 props.settingsActive 接管。
         files / search 正常渲染(设置保持激活,用户可浏览文件树 / 搜索)。 -->
    <div class="min-h-0 flex-1">
      <div
        v-if="settingsActive && workspace.sidebarTab === 'assets'"
        class="flex h-full min-w-0 flex-col overflow-hidden"
      >
        <SidebarPanelHeader title="资产" />
        <div class="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-gray-400 dark:text-gray-600">
          <ImageIcon :size="32" :stroke-width="1.2" />
          <span class="text-xs">当前文档没有图片</span>
        </div>
      </div>
      <div
        v-else-if="settingsActive && workspace.sidebarTab === 'history'"
        class="flex h-full min-w-0 flex-col overflow-hidden"
      >
        <SidebarPanelHeader title="版本历史" />
        <div class="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-gray-400 dark:text-gray-600">
          <History :size="32" :stroke-width="1.2" />
          <span class="text-xs">需要先打开文档</span>
        </div>
      </div>
      <FileTree
        v-else-if="workspace.sidebarTab === 'files'"
        ref="fileTreeRef"
        @search-in-folder="onFileTreeSearchInFolder"
      />
      <EditorOutline
        v-else-if="workspace.sidebarTab === 'outline'"
        :model-value="modelValue"
        :file-path="filePath"
        :settings-active="settingsActive"
      />
      <AssetPanel
        v-else-if="workspace.sidebarTab === 'assets'"
        :model-value="modelValue"
        :file-path="filePath"
        @locate-image="onLocateImage"
        @reorganize-asset="onReorganizeAsset"
      />
      <VersionHistoryPanel
        v-else-if="workspace.sidebarTab === 'history'"
      />
      <WorkspaceSearchPanel
        v-else
        :root="workspace.activeRoot"
        :hydrating="workspace.hydrating"
        :initial-query="workspaceSearchInitialQuery"
        :scope-dir="workspaceSearchScopeDir"
        :replace-status="workspaceSearchReplaceStatus"
        :rerun-token="workspaceSearchRerunToken"
        :open-replace-token="workspaceSearchOpenReplaceToken"
        @update:open="onSearchClose"
        @open-result="onSearchOpenResult"
        @clear-scope="onSearchClearScope"
        @apply-replace="onSearchApplyReplace"
      />
    </div>

    <!-- 侧栏底栏:左置设置入口,右置工作区切换器(承接原 StatusBar 左侧职责) -->
    <div
      class="relative flex h-9 shrink-0 items-center justify-between gap-1.5 px-2.5 text-xs text-[var(--chrome-text-secondary)]"
      data-sidebar-workspace-menu
    >
      <button
        type="button"
        class="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-primary)]"
        :class="{ 'bg-[var(--surface-pressed)] font-medium text-[var(--chrome-text-active)]': settingsActive }"
        title="设置 (Ctrl+,)"
        aria-label="设置"
        @click="emit('select-settings')"
      >
        <Settings :size="14" aria-hidden="true" />
        <span>设置</span>
      </button>

      <div
        v-if="workspace.hydrating"
        class="mr-2 h-3.5 w-16 animate-pulse rounded bg-gray-200 dark:bg-gray-700/60"
        aria-hidden="true"
      />
      <button
        v-else
        type="button"
        class="inline-flex min-w-0 items-center gap-1 rounded-lg px-2 py-1 transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-primary)]"
        :title="workspaceTitle"
        aria-haspopup="menu"
        :aria-expanded="workspaceMenuOpen"
        @click="toggleWorkspaceMenu"
      >
        <span class="truncate">{{ workspaceLabel }}</span>
        <ChevronDown :size="12" class="shrink-0 opacity-70" aria-hidden="true" />
      </button>

      <div
        v-if="workspaceMenuOpen"
        class="absolute bottom-10 left-2.5 right-2.5 z-30 min-w-[210px] overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-3)] py-1 text-xs text-[var(--chrome-text-primary)] shadow-[var(--shadow-popover)]"
        role="menu"
      >
        <div v-if="workspace.knownRoots.length" v-velo-scroll class="max-h-56 overflow-auto py-0.5">
          <button
            v-for="root in workspace.knownRoots"
            :key="root"
            type="button"
            class="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-1.5 text-left transition-colors hover:bg-[var(--surface-hover)]"
            :class="{ 'bg-[var(--surface-hover)] font-medium text-[var(--chrome-text-active)]': root === workspace.activeRoot }"
            :title="normalizeDisplayPath(root)"
            role="menuitem"
            @click="selectRoot(root)"
          >
            <span class="truncate">{{ normalizeDisplayPath(root) }}</span>
            <span v-if="root === workspace.activeRoot" class="shrink-0 text-[10px] opacity-65">当前</span>
          </button>
        </div>
        <div v-else class="px-3 py-2 text-[var(--chrome-text-secondary)]">暂无历史工作区</div>
        <div class="my-1 border-t border-[var(--surface-border)]" />
        <button
          type="button"
          class="flex w-full items-center px-3 py-1.5 text-left transition-colors hover:bg-[var(--surface-hover)]"
          role="menuitem"
          @click="pickWorkspace"
        >
          打开文件夹…
        </button>
        <button
          type="button"
          class="flex w-full items-center px-3 py-1.5 text-left transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-default disabled:opacity-40"
          role="menuitem"
          :disabled="!workspace.activeRoot"
          @click="selectRoot(null)"
        >
          关闭工作区
        </button>
      </div>
    </div>
  </div>
</template>
