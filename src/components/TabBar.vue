<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { X, Plus } from '@lucide/vue'
import { useI18n } from '@/i18n'
import { useDocumentStore } from '@/stores/document'
import { useWorkspaceStore } from '@/stores/workspace'
import { useNotifyStore } from '@/stores/notify'
import { writeClipboardText } from '@/utils/clipboard'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { relativePathWithinRoot } from '@/utils/statusPath'
import { basename } from '@/components/Sidebar/treeUtils'
import { useContextMenu } from '@/composables/useContextMenu'
import TabContextMenu from './TabContextMenu.vue'

const { t } = useI18n()
const documentStore = useDocumentStore()
const workspaceStore = useWorkspaceStore()
const notify = useNotifyStore()

const emit = defineEmits<{
  /** 在文件树中高亮并定位到当前标签对应的文件 —— App.vue 拼装
   *  showSidebarTab('files') + sidebarRef.revealFile(path)。TabBar 不持有
   *  sidebarRef,emit 上去由 App.vue 持有侧栏引用。 */
  (e: 'reveal-in-tree', path: string): void
  /** 点文档 tab 时携带文件路径上报 —— App.vue 在侧栏已显示文件树时
   *  自动展开目录 + 定位高亮,不切 tab 不强制开侧栏。 */
  (e: 'tab-clicked', filePath: string): void
}>()

async function onClose(id: string) {
  freezeTabWidths()
  await documentStore.closeTab(id)
}

interface DisplayTab {
  id: string
  displayActive: boolean
  fileName: string
  dirty: boolean
  active: boolean
  readOnlyLocked: boolean
}

const displayTabs = computed<DisplayTab[]>(() =>
  documentStore.tabs.map(t => ({
    id: t.id,
    displayActive: t.active,
    fileName: t.fileName,
    // 自动保存模式下不显示 tab dirty 点 —— save() 同步推进 lastSavedContent
    // 导致 dirty 在 true/false 之间反复横跳，tab 点闪烁割裂感。
    dirty: t.dirty && documentStore.saveMode !== 'auto',
    active: t.active,
    readOnlyLocked: t.readOnlyLocked,
  })),
)

// ===== Chrome 式关闭:关 tab 时冻结当前列宽,鼠标移开 tab 区才恢复自动分配 =====
//
// 默认 .tab 走 flex(0 1 auto,基准 200px)等分收缩,关一个 tab 其余会立即
// 再平分变宽 —— 想连点 X 连续关时,X 会从光标下"跑掉"。这里在关闭那一刻把
// 当前渲染宽度锁成固定 flex(0 0 Npx),后续关闭不再重算;鼠标离开 tab 区
// (.tab-bar 的 mouseleave)才解冻。新增 tab 会使总宽变大,冻结值可能溢出,
// 所以 tab 数增加时也主动解冻。
const tabStripRef = ref<HTMLElement | null>(null)
const frozenTabWidth = ref<number | null>(null)

const tabStyle = computed(() => {
  const w = frozenTabWidth.value
  if (w == null) return undefined
  return { flex: `0 0 ${w}px`, width: `${w}px`, minWidth: '0' }
})

function freezeTabWidths() {
  if (frozenTabWidth.value != null) return
  const firstTab = tabStripRef.value?.querySelector('.tab') as HTMLElement | null
  if (firstTab) frozenTabWidth.value = firstTab.getBoundingClientRect().width
}

function onTabStripLeave() {
  frozenTabWidth.value = null
}

/** 鼠标滚轮(垂直)→ 横向滚动 tab 条;触摸板横向滚动(deltaX)交给浏览器。 */
function onTabStripWheel(event: WheelEvent) {
  if (event.deltaY !== 0 && event.deltaX === 0 && tabStripRef.value) {
    event.preventDefault()
    tabStripRef.value.scrollLeft += event.deltaY
  }
}

watch(
  () => displayTabs.value.length,
  (next, prev) => {
    if (next > prev) frozenTabWidth.value = null
  },
)

/** 文档 tab 点击:切到该文档,并在侧栏已显示文件树时上报文件路径自动展开目录 + 定位高亮。 */
function onTabClick(id: string) {
  documentStore.switchTab(id)
  const filePath = documentStore.documents.get(id)?.currentFilePath
  if (filePath) emit('tab-clicked', filePath)
}

// ===== 拖拽重排(v0.6.x) =====
const draggingId = ref<string | null>(null)
const dropTarget = ref<{ tabId: string, side: 'before' | 'after' } | null>(null)

function onDragStart(event: DragEvent, id: string) {
  if (!event.dataTransfer) return
  // 拖拽源关掉可能挂着的菜单 —— 否则拖拽中途菜单残留,drop 时全局 pointerdown
  // 会把菜单误关闭后又冒出新菜单(FileTree 同款范式,见 file-tree.md)。
  closeContextMenu()
  event.dataTransfer.setData('application/x-velo-tab-id', id)
  event.dataTransfer.effectAllowed = 'move'
  draggingId.value = id
}

function onDragOver(event: DragEvent, tabId: string) {
  if (draggingId.value === null) return
  if (draggingId.value === tabId) {
    dropTarget.value = null
    return
  }
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const el = event.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const isAfter = event.clientX - rect.left > rect.width / 2

  if (isAfter) {
    const idx = documentStore.tabs.findIndex(t => t.id === tabId)
    const nextTab = documentStore.tabs[idx + 1]
    if (nextTab) {
      dropTarget.value = { tabId: nextTab.id, side: 'before' }
    }
    else {
      dropTarget.value = { tabId, side: 'after' }
    }
  }
  else {
    dropTarget.value = { tabId, side: 'before' }
  }
}

function onDragLeave(_tabId: string) {
  // 不可信:子元素冒泡也会触发 → 用 dragend 全局兜底清
}

function onTabDrop(event: DragEvent) {
  event.preventDefault()
  const fromId = draggingId.value
  const target = dropTarget.value
  if (!fromId || !target) {
    resetDragState()
    return
  }

  documentStore.reorderTabs(fromId, target.tabId, target.side)
  resetDragState()
}

function onDragOverNewTab(event: DragEvent) {
  if (draggingId.value === null) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const tabs = documentStore.tabs
  const last = tabs[tabs.length - 1]
  if (last && last.id !== draggingId.value) {
    dropTarget.value = { tabId: last.id, side: 'after' }
  }
}

function onDropToEnd(event: DragEvent) {
  event.preventDefault()
  onTabDrop(event)
}

function onDragEnd() {
  resetDragState()
}

function resetDragState() {
  draggingId.value = null
  dropTarget.value = null
}

// ===== 右键菜单(v0.6.x) =====
//
// 走 useContextMenu composable 统一管「点外部关闭」+「Escape 关闭」的全局
// listener + 视口 clamp。菜单元件 (TabContextMenu.vue) 只负责展示与 emit。
// composable 不持有菜单状态——本组件自管 contextMenu ref（含 tabId + 坐标），
// 通过 isOpen / getMenuEl / close 三个 callback 与 composable 交互。

interface ContextMenuState {
  tabId: string
  /** 视口坐标 */
  x: number
  y: number
}

const contextMenu = ref<ContextMenuState | null>(null)
const contextMenuRef = ref<InstanceType<typeof TabContextMenu> | null>(null)

useContextMenu({
  isOpen: () => contextMenu.value !== null,
  getMenuEl: () => contextMenuRef.value?.rootEl ?? null,
  close: () => { contextMenu.value = null },
})

/** 触发菜单的 tab 元数据(同时算 currentFilePath / active / dirty / readOnly),
 *  给 TabContextMenu 用 —— store 没有暴露 DocState 的入口,这里从 tabs 列表推。 */
const tabMenuPayload = computed(() => {
  const cm = contextMenu.value
  if (!cm) return null
  const tab = documentStore.tabs.find(t => t.id === cm.tabId)
  if (!tab) return null
  return {
    tabId: tab.id,
    filePath: documentStore.documents.get(tab.id)?.currentFilePath ?? null,
    active: tab.active,
    dirty: tab.dirty,
    readOnly: tab.readOnlyLocked,
    activeRoot: workspaceStore.activeRoot,
  }
})

/** 当前右键 tab 在 tabs 列表的索引(用于「关闭右侧」项的可见性)。 */
const tabMenuIndex = computed(() => {
  const cm = contextMenu.value
  if (!cm) return -1
  return documentStore.tabs.findIndex(t => t.id === cm.tabId)
})

function closeContextMenu() {
  contextMenu.value = null
}

function onTabContextMenu(event: MouseEvent, tabId: string) {
  event.preventDefault()
  contextMenu.value = { tabId, x: event.clientX, y: event.clientY }
}

// —— 菜单动作 ——

async function onCloseThis() {
  const id = contextMenu.value?.tabId
  closeContextMenu()
  if (id) await documentStore.closeTab(id)
}

async function onCloseOthers() {
  const id = contextMenu.value?.tabId
  closeContextMenu()
  if (!id) return
  await documentStore.closeOtherTabs(id)
}

async function onCloseRight() {
  const id = contextMenu.value?.tabId
  closeContextMenu()
  if (!id) return
  await documentStore.closeTabsToRight(id)
}

function onCloseSaved() {
  documentStore.closeSavedTabs()
  closeContextMenu()
}

async function onCloseAll() {
  closeContextMenu()
  await documentStore.closeAllTabs()
}

async function onSave() {
  const id = contextMenu.value?.tabId
  closeContextMenu()
  if (id) await documentStore.saveTabById(id)
}

function currentFilePath(): string | null {
  const id = contextMenu.value?.tabId
  if (!id) return null
  return documentStore.documents.get(id)?.currentFilePath ?? null
}

async function copyToClipboardWithToast(text: string, what: string) {
  const ok = await writeClipboardText(text)
  if (!ok) {
    // 写不进剪贴板时给个 Toast;静默吞则用户以为复制了
    notify.error(t('shell.tabBar.copyFailed', { what }))
  }
  closeContextMenu()
}

function onCopyPath() {
  const p = currentFilePath()
  if (!p) return
  void copyToClipboardWithToast(p, t('shell.tabBar.copyWhatPath'))
}

function onCopyFilename() {
  const p = currentFilePath()
  if (!p) return
  void copyToClipboardWithToast(basename(p), t('shell.tabBar.copyWhatFilename'))
}

function onCopyRelativePath() {
  const p = currentFilePath()
  if (!p) return
  void copyToClipboardWithToast(relativePathWithinRoot(p, workspaceStore.activeRoot) ?? basename(p), t('shell.tabBar.copyWhatRelativePath'))
}

function onRevealInTree() {
  const p = currentFilePath()
  closeContextMenu()
  if (p) emit('reveal-in-tree', p)
}

async function onRevealInExplorer() {
  const p = currentFilePath()
  closeContextMenu()
  if (!p) return
  try {
    await revealItemInDir(p)
  }
  catch {
    notify.error(t('shell.tabBar.revealInExplorerFailed'))
  }
}

// 拖拽兜底:tab row 的 @dragend 可能丢,文档级 dragend 保险清拖拽状态。
// 菜单的全局 listener 已由 useContextMenu 管理,这里只管 dragend。
function onGlobalDragEnd() {
  resetDragState()
}

onMounted(() => {
  document.addEventListener('dragend', onGlobalDragEnd)
})

onBeforeUnmount(() => {
  document.removeEventListener('dragend', onGlobalDragEnd)
})
</script>

<template>
  <div class="flex h-full min-w-0 flex-1 items-center">
    <div ref="tabStripRef" class="tab-bar flex h-full min-w-0 items-center gap-1 px-1" @mouseleave="onTabStripLeave" @wheel="onTabStripWheel">
      <div
        v-for="(tab, i) in displayTabs"
        :key="tab.id"
        class="tab group"
        :style="tabStyle"
        :class="{
          'tab-active': tab.displayActive,
          'tab-divider': i > 0 && !tab.displayActive && !displayTabs[i - 1].displayActive,
          'tab-divider-left': i === 0 && !tab.displayActive,
          'tab-divider-right': i === displayTabs.length - 1 && !tab.displayActive,
          'tab-dragging': draggingId === tab.id,
          'tab-drop-before': dropTarget?.tabId === tab.id && dropTarget.side === 'before',
          'tab-drop-after': dropTarget?.tabId === tab.id && dropTarget.side === 'after',
        }"
        role="tab"
        :aria-selected="tab.displayActive"
        :title="tab.fileName + (tab.dirty ? ' •' : '')"
        tabindex="0"
        draggable="true"
        @click="onTabClick(tab.id)"
        @auxclick.middle.prevent="onClose(tab.id)"
        @keydown.enter="documentStore.switchTab(tab.id)"
        @dragstart="onDragStart($event, tab.id)"
        @dragover="onDragOver($event, tab.id)"
        @dragleave="onDragLeave(tab.id)"
        @drop="onTabDrop($event)"
        @dragend="onDragEnd"
        @contextmenu.prevent="onTabContextMenu($event, tab.id)"
      >
        <div class="tab-content flex w-full items-center gap-1.5">
          <span v-if="tab.dirty" class="tab-dot tab-dot-on" />
          <span class="tab-title">{{ tab.fileName.replace(/\.md$/i, '') }}</span>
          <button
            type="button"
            class="tab-close"
            :title="t('shell.tabBar.closeTab', { name: tab.fileName })"
            @click.stop="onClose(tab.id)"
          >
            <X :size="12" />
          </button>
        </div>
      </div>

      <button
        type="button"
        class="tab-new"
        :title="t('shell.tabBar.newTabTitle')"
        @click="documentStore.newDoc()"
        @dragover="onDragOverNewTab"
        @drop="onDropToEnd"
      >
        <Plus :size="14" />
      </button>
    </div>
    <!-- 拖拽区(填满标签右侧空白);标签溢出时缩到 0 -->
    <span data-tauri-drag-region class="h-full flex-1" />
  </div>

  <!-- 右键菜单(Teleport 在子组件内)。 -->
  <TabContextMenu
    v-if="contextMenu && tabMenuPayload"
    ref="contextMenuRef"
    :x="contextMenu.x"
    :y="contextMenu.y"
    :total-tabs="documentStore.tabs.length"
    :tab-index="tabMenuIndex"
    :tab="tabMenuPayload"
    @close="onCloseThis"
    @close-others="onCloseOthers"
    @close-right="onCloseRight"
    @close-saved="onCloseSaved"
    @close-all="onCloseAll"
    @save="onSave"
    @copy-path="onCopyPath"
    @copy-filename="onCopyFilename"
    @copy-relative-path="onCopyRelativePath"
    @reveal-in-tree="onRevealInTree"
    @reveal-in-explorer="onRevealInExplorer"
  />
</template>

<style scoped>

/* tab 条溢出处理:tab 总宽超过可用空间时横向滚动,不溢出到窗口控制按钮区。
 * 隐藏原生滚动条(滚轮 / 触摸板横向滚动),不引入浮动 thumb —— tab 条高 36px,
 * 浮动 thumb 反而干扰。 */
.tab-bar {
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  &::-webkit-scrollbar {
    display: none;
  }
}

/* Island 胶囊标签:平铺在白纸卡片正上方,相邻非活动标签之间及首尾用细竖线分隔。
 * 默认宽 176px,溢出时等比压缩至 80px;激活态为白底微描边胶囊。 */
.tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 32px;
  flex: 0 1 auto;
  width: 176px;
  min-width: 80px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--chrome-text-secondary);
  user-select: none;
  cursor: pointer;
  transition: background-color 100ms ease, color 100ms ease;

  &:not(.tab-active):hover {
    background: var(--surface-hover);
    color: var(--chrome-text-primary);
  }

  /* 伪元素同时承载非活动标签间的分割线(1px)与拖拽放置指示线(2px),
   * 落在 .tab-bar 的 4px gap 正中(相对含 1px transparent border 的 padding-box)。 */
  &::before,
  &::after {
    content: '';
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 1px;
    height: 15px;
    border-radius: 1px;
    background: transparent;
    pointer-events: none;
    transition: background-color 100ms ease;
  }
  &::before { left: -3px; }
  &::after { right: -3px; }

  &.tab-divider::before,
  &.tab-divider-left::before,
  &.tab-divider-right::after {
    background: color-mix(in srgb, var(--chrome-text-secondary) 28%, transparent);
  }

  /* hover 胶囊浮现时隐去紧贴左右两侧的分割线,避免视觉粘连 */
  &:not(.tab-active):not(.tab-drop-before):hover::before,
  &:not(.tab-active):not(.tab-drop-after):hover::after,
  &:not(.tab-active):hover + .tab:not(.tab-drop-before)::before {
    background: transparent;
  }

  &.tab-active {
    background: var(--surface-2);
    color: var(--chrome-text-active);
    border-color: var(--surface-border);
    box-shadow: var(--shadow-card);
    font-weight: 500;
    transition: none;
  }

  &.tab-dragging {
    opacity: 0.5;
  }

  &.tab-drop-before::before,
  &.tab-drop-after::after {
    width: 2px;
    height: 18px;
    background: var(--chrome-accent-blue);
    transition: none;
  }
  &.tab-drop-before::before { left: -4px; }
  &.tab-drop-after::after { right: -4px; }
}

.tab-content {
  padding: 0 0.5rem 0 0.625rem;
  min-width: 0;
}

.tab-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex-shrink: 0;
  background: transparent;
  &.tab-dot-on {
    background: var(--color-amber-500);
  }
}

.tab-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  color: inherit;
  opacity: 0;
  flex-shrink: 0;
  transition: opacity 100ms ease, background-color 100ms ease;
}
.tab:hover .tab-close,
.tab-active .tab-close {
  opacity: 0.55;
}
.tab-close:hover {
  opacity: 1 !important;
  background: var(--surface-hover);
}

.tab-new {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  color: var(--chrome-text-secondary);
  border-radius: 7px;
  transition: background-color 100ms ease, color 100ms ease;
  &:hover {
    background: var(--surface-hover);
    color: var(--chrome-text-primary);
  }
}

.dark .tab-dot-on {
  background: var(--color-amber-400);
}
</style>
