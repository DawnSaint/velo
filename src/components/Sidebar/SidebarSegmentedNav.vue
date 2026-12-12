<script setup lang="ts">
// 侧栏顶部水平分段胶囊导航（替代旧竖向 ActivityBar）：
//  - 承载工作区 / 大纲 / 全局搜索 / 资产 / 版本历史 5 个视图入口。
//  - 顺序继续复用 editorStore（全局 UI 偏好，与 ActivityBar 同源持久化）。
//  - 支持横向 HTML5 拖拽重排（clientX 判 before/after，落点规范化对齐 TabBar）。

import { computed, ref, type Component } from 'vue'
import { Files, History, Image as ImageIcon, List, Search } from '@lucide/vue'
import { useI18n, type MessageKey } from '@/i18n'
import { useEditorStore, type ActivityBarItem } from '@/stores/editor'
import type { SidebarTab } from '@/stores/persistence'

defineProps<{
  active: SidebarTab | null
}>()

const emit = defineEmits<{
  select: [tab: SidebarTab]
}>()

const { t } = useI18n()
const editorStore = useEditorStore()

const ITEM_LABEL_KEYS: Record<SidebarTab, MessageKey> = {
  files: 'sidebar.nav.files',
  outline: 'sidebar.nav.outline',
  search: 'sidebar.nav.search',
  assets: 'sidebar.nav.assets',
  history: 'sidebar.nav.history',
}

const ITEM_ICONS: Record<SidebarTab, Component> = {
  files: Files,
  outline: List,
  search: Search,
  assets: ImageIcon,
  history: History,
}

// 资产面板暂隐藏(待后续升级优化再重新放开)
function isSidebarTab(key: ActivityBarItem): key is SidebarTab {
  return key !== 'settings' && key !== 'assets'
}

const visibleItems = computed<SidebarTab[]>(() =>
  editorStore.activityBarOrder.filter(isSidebarTab),
)

// ===== 横向拖拽重排（对齐 TabBar 范式） =====
const draggingKey = ref<SidebarTab | null>(null)
const dropTarget = ref<{ key: SidebarTab, side: 'before' | 'after' } | null>(null)

function onDragStart(event: DragEvent, key: SidebarTab) {
  if (!event.dataTransfer) return
  event.dataTransfer.setData('application/x-velo-activity-key', key)
  event.dataTransfer.effectAllowed = 'move'
  draggingKey.value = key
}

function onNavDragOver(event: DragEvent) {
  if (draggingKey.value === null) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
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
</script>

<template>
  <div class="shrink-0 px-2.5 pt-2 pb-1.5">
    <nav
      class="flex h-8 w-full items-center gap-0.5 rounded-xl bg-[var(--surface-hover)] p-0.5 select-none"
      :aria-label="t('sidebar.nav.aria')"
      @dragenter="onNavDragOver"
      @dragover="onNavDragOver"
      @drop="onDrop($event)"
    >
      <button
        v-for="item in visibleItems"
        :key="item"
        type="button"
        :data-nav-key="item"
        class="segmented-nav__btn relative inline-flex h-7 min-w-0 flex-1 items-center justify-center rounded-lg text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-primary)]"
        :class="{
          'bg-[var(--surface-3)] text-[var(--chrome-text-active)] shadow-xs ring-1 ring-[var(--surface-border)] hover:bg-[var(--surface-3)] hover:text-[var(--chrome-text-active)] dark:shadow-none': active === item,
          'segmented-nav__btn--dragging': draggingKey === item,
          'segmented-nav__btn--drop-before': dropTarget?.key === item && dropTarget?.side === 'before',
          'segmented-nav__btn--drop-after': dropTarget?.key === item && dropTarget?.side === 'after',
        }"
        :title="t(ITEM_LABEL_KEYS[item])"
        :aria-label="t(ITEM_LABEL_KEYS[item])"
        :aria-pressed="active === item"
        draggable="true"
        @click="emit('select', item)"
        @dragstart="onDragStart($event, item)"
        @dragover="onDragOver($event, item)"
        @dragend="onDragEnd"
      >
        <component :is="ITEM_ICONS[item]" :size="15" class="pointer-events-none" aria-hidden="true" />
      </button>
    </nav>
  </div>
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
