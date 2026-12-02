<script setup lang="ts">
// 侧栏顶部水平分段胶囊导航（替代旧竖向 ActivityBar）：
//  - 承载工作区 / 大纲 / 全局搜索 / 资产 / 版本历史 5 个视图入口。
//  - 顺序与显隐态继续复用 editorStore（全局 UI 偏好，与 ActivityBar 同源持久化）。
//  - 支持横向 HTML5 拖拽重排（clientX 判 before/after，落点规范化对齐 TabBar）
//    与右键菜单勾选显隐 / 重置默认。

import { computed, ref, type Component } from 'vue'
import { Files, History, Image as ImageIcon, List, Search } from '@lucide/vue'
import ActivityBarContextMenu from '../ActivityBarContextMenu.vue'
import { clampToViewport, useContextMenu } from '@/composables/useContextMenu'
import { useEditorStore, type ActivityBarItem } from '@/stores/editor'
import type { SidebarTab } from '@/stores/persistence'

defineProps<{
  active: SidebarTab | null
}>()

const emit = defineEmits<{
  select: [tab: SidebarTab]
}>()

const editorStore = useEditorStore()

// 资产面板暂隐藏(待后续升级优化再重新放开)
const MENU_KEYS: readonly SidebarTab[] = ['files', 'outline', 'search', 'history']

const ITEM_LABELS: Record<SidebarTab, string> = {
  files: '工作区',
  outline: '大纲',
  search: '全局搜索',
  assets: '资产',
  history: '版本历史',
}

const ITEM_ICONS: Record<SidebarTab, Component> = {
  files: Files,
  outline: List,
  search: Search,
  assets: ImageIcon,
  history: History,
}

function isSidebarTab(key: ActivityBarItem): key is SidebarTab {
  return key !== 'settings' && key !== 'assets'
}

const visibleItems = computed<SidebarTab[]>(() =>
  editorStore.visibleActivityBarItems.filter(isSidebarTab),
)

// ===== 横向拖拽重排（对齐 TabBar 范式） =====
const draggingKey = ref<SidebarTab | null>(null)
const dropTarget = ref<{ key: SidebarTab, side: 'before' | 'after' } | null>(null)

function onDragStart(event: DragEvent, key: SidebarTab) {
  if (!event.dataTransfer) return
  closeContextMenu()
  event.dataTransfer.setData('application/x-velo-activity-key', key)
  event.dataTransfer.effectAllowed = 'move'
  draggingKey.value = key
}

function onDragOver(event: DragEvent, key: SidebarTab) {
  if (draggingKey.value === null) return
  if (draggingKey.value === key) {
    dropTarget.value = null
    return
  }
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const el = event.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const isAfter = event.clientX - rect.left > rect.width / 2
  // 落点规范化：相邻项之间的缝隙统一表示为「before 下一项」，仅末尾项用 after。
  if (isAfter) {
    const items = visibleItems.value
    const next = items[items.indexOf(key) + 1]
    dropTarget.value = next ? { key: next, side: 'before' } : { key, side: 'after' }
  } else {
    dropTarget.value = { key, side: 'before' }
  }
}

function onDrop(event: DragEvent) {
  event.preventDefault()
  const fromKey = draggingKey.value
  const target = dropTarget.value
  if (fromKey && target) {
    editorStore.reorderActivityBar(fromKey, target.key, target.side)
  }
  resetDragState()
}

function onDragEnd() {
  resetDragState()
}

function resetDragState() {
  draggingKey.value = null
  dropTarget.value = null
}

// ===== 右键菜单 =====
const contextMenu = ref<{ x: number, y: number } | null>(null)
const contextMenuRef = ref<InstanceType<typeof ActivityBarContextMenu> | null>(null)

function closeContextMenu() {
  contextMenu.value = null
}

useContextMenu({
  isOpen: () => contextMenu.value !== null,
  getMenuEl: () => contextMenuRef.value?.rootEl ?? null,
  close: closeContextMenu,
})

const contextMenuItems = computed(() =>
  MENU_KEYS.map(key => ({
    key,
    label: ITEM_LABELS[key],
    visible: !editorStore.isActivityBarItemHidden(key),
  })),
)

function onNavContextMenu(event: MouseEvent) {
  contextMenu.value = clampToViewport(event.clientX, event.clientY, 180, 220)
}

function onToggleItem(key: ActivityBarItem) {
  editorStore.toggleActivityBarHidden(key)
}

function onResetNav() {
  editorStore.resetActivityBar()
  closeContextMenu()
}
</script>

<template>
  <div class="shrink-0 px-2.5 pt-2 pb-1.5">
    <nav
      class="flex h-8 w-full items-center gap-0.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-1)] p-0.5 select-none"
      aria-label="侧栏视图切换"
      @contextmenu.prevent="onNavContextMenu"
    >
      <button
        v-for="item in visibleItems"
        :key="item"
        type="button"
        :data-nav-key="item"
        class="segmented-nav__btn relative inline-flex h-7 min-w-0 flex-1 items-center justify-center rounded-lg text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-primary)]"
        :class="{
          'bg-[var(--surface-pressed)] text-[var(--chrome-text-active)] hover:bg-[var(--surface-pressed)] hover:text-[var(--chrome-text-active)]': active === item,
          'segmented-nav__btn--dragging': draggingKey === item,
          'segmented-nav__btn--drop-before': dropTarget?.key === item && dropTarget?.side === 'before',
          'segmented-nav__btn--drop-after': dropTarget?.key === item && dropTarget?.side === 'after',
        }"
        :title="ITEM_LABELS[item]"
        :aria-label="ITEM_LABELS[item]"
        :aria-pressed="active === item"
        draggable="true"
        @click="emit('select', item)"
        @dragstart="onDragStart($event, item)"
        @dragover="onDragOver($event, item)"
        @drop="onDrop($event)"
        @dragend="onDragEnd"
      >
        <component :is="ITEM_ICONS[item]" :size="15" aria-hidden="true" />
      </button>
    </nav>
  </div>

  <ActivityBarContextMenu
    v-if="contextMenu"
    ref="contextMenuRef"
    :x="contextMenu.x"
    :y="contextMenu.y"
    :items="contextMenuItems"
    @toggle="onToggleItem"
    @reset="onResetNav"
  />
</template>

<style scoped>
.segmented-nav__btn:focus-visible {
  outline: 2px solid var(--md-primary-color, #1F71D9);
  outline-offset: 1px;
}

.segmented-nav__btn--dragging {
  opacity: 0.5;
}

.segmented-nav__btn--drop-before::before,
.segmented-nav__btn--drop-after::after {
  content: '';
  position: absolute;
  top: 4px;
  bottom: 4px;
  width: 2px;
  border-radius: 1px;
  background: var(--md-primary-color, #1F71D9);
  pointer-events: none;
  z-index: 1;
}

.segmented-nav__btn--drop-before::before {
  left: -2px;
}

.segmented-nav__btn--drop-after::after {
  right: -2px;
}
</style>
