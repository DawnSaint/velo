<script setup lang="ts">
// 编辑器正文右键菜单 —— 基础剪贴板操作（剪切 / 复制 / 粘贴）+ 级联「插入表格」尺寸网格。
//
// 壳走 ContextMenuShell，样式走 _context-menu.scss 的 .ctx-menu-item / .velo-kbd。
// 级联子菜单复用共享组件 TableSizePicker，悬停或点击「插入表格」时在右侧展开（空间不足自动左翻）。

import { computed, ref } from 'vue'
import { ChevronRight } from '@lucide/vue'
import ContextMenuShell from '../ContextMenuShell.vue'
import TableSizePicker from '../editor/TableSizePicker.vue'
import { formatShortcutKey } from './editor/shortcuts/registry'
import { t } from '@/i18n'

export type EditorMenuAction = 'cut' | 'copy' | 'paste'

const SUBMENU_GAP = 4
const PICKER_EST_WIDTH = 188

const props = defineProps<{
  x: number
  y: number
  editable: boolean
  hasSelection: boolean
  canInsertTable: boolean
}>()

const emit = defineEmits<{
  action: [action: EditorMenuAction]
  insertTable: [rows: number, cols: number]
  close: []
}>()

const shellRef = ref<InstanceType<typeof ContextMenuShell> | null>(null)
const tableTriggerRef = ref<HTMLButtonElement | null>(null)
const pickerRef = ref<InstanceType<typeof TableSizePicker> | null>(null)

const showTableSubmenu = ref(false)
const submenuX = ref(0)
const submenuY = ref(0)

const rootEl = computed(() => shellRef.value?.rootEl ?? null)
const submenuEl = computed(() => pickerRef.value?.rootEl ?? null)

defineExpose({ rootEl, submenuEl })

const cutShortcut = computed(() => formatShortcutKey('Mod-x'))
const copyShortcut = computed(() => formatShortcutKey('Mod-c'))
const pasteShortcut = computed(() => formatShortcutKey('Mod-v'))
const tableShortcut = computed(() => formatShortcutKey('Mod-t'))

function openTableSubmenu() {
  if (!props.canInsertTable) return
  const menuEl = shellRef.value?.rootEl
  const rowEl = tableTriggerRef.value
  if (menuEl && rowEl) {
    const menuRect = menuEl.getBoundingClientRect()
    const rowRect = rowEl.getBoundingClientRect()
    const rightSpace = window.innerWidth - menuRect.right - SUBMENU_GAP - 8
    submenuX.value = rightSpace >= PICKER_EST_WIDTH
      ? menuRect.right + SUBMENU_GAP
      : Math.max(8, menuRect.left - PICKER_EST_WIDTH - SUBMENU_GAP)
    submenuY.value = rowRect.top - 4
  }
  else {
    submenuX.value = props.x + 196
    submenuY.value = props.y
  }
  showTableSubmenu.value = true
}

function closeTableSubmenu() {
  showTableSubmenu.value = false
}

function fire(action: EditorMenuAction) {
  emit('action', action)
  emit('close')
}

function onTableSelect(rows: number, cols: number) {
  emit('insertTable', rows, cols)
  emit('close')
}
</script>

<template>
  <ContextMenuShell ref="shellRef" :x="x" :y="y" data-editor-context-menu>
    <button
      v-if="editable"
      class="ctx-menu-item disabled:opacity-40 disabled:pointer-events-none"
      :disabled="!hasSelection"
      data-testid="editor-ctx-cut"
      @mouseenter="closeTableSubmenu"
      @click="fire('cut')"
    >
      <span class="ctx-menu-item__label">{{ t('editor.contextMenu.cut') }}</span>
      <span class="velo-kbd">{{ cutShortcut }}</span>
    </button>

    <button
      class="ctx-menu-item disabled:opacity-40 disabled:pointer-events-none"
      :disabled="!hasSelection"
      data-testid="editor-ctx-copy"
      @mouseenter="closeTableSubmenu"
      @click="fire('copy')"
    >
      <span class="ctx-menu-item__label">{{ t('editor.contextMenu.copy') }}</span>
      <span class="velo-kbd">{{ copyShortcut }}</span>
    </button>

    <button
      v-if="editable"
      class="ctx-menu-item"
      data-testid="editor-ctx-paste"
      @mouseenter="closeTableSubmenu"
      @click="fire('paste')"
    >
      <span class="ctx-menu-item__label">{{ t('editor.contextMenu.paste') }}</span>
      <span class="velo-kbd">{{ pasteShortcut }}</span>
    </button>

    <template v-if="editable && canInsertTable">
      <div class="ctx-menu-separator" />
      <button
        ref="tableTriggerRef"
        class="ctx-menu-item"
        :class="{ 'bg-[var(--surface-hover)]': showTableSubmenu }"
        data-testid="editor-ctx-insert-table"
        @mouseenter="openTableSubmenu"
        @click="openTableSubmenu"
      >
        <span class="ctx-menu-item__label">{{ t('editor.contextMenu.insertTable') }}</span>
        <span class="velo-kbd">{{ tableShortcut }}</span>
        <ChevronRight class="ml-1 h-3.5 w-3.5 shrink-0 opacity-60" />
      </button>
    </template>
  </ContextMenuShell>

  <TableSizePicker
    v-if="showTableSubmenu && canInsertTable"
    ref="pickerRef"
    :x="submenuX"
    :y="submenuY"
    :auto-focus="false"
    @select="onTableSelect"
    @close="closeTableSubmenu"
  />
</template>
