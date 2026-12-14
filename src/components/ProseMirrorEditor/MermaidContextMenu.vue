<script setup lang="ts">
// Mermaid 预览节点右键菜单 —— 样式与 TableContextMenu 完全同一套
// (ContextMenuShell + .ctx-menu-item / .ctx-menu-separator / --danger)。
//
// 触发流:plugins/mermaidContextMenu.ts 拦截 contextmenu → EditorInner 缓存
// 上下文并置 showMermaidMenu → 本组件 emit(action) → runMermaidMenuAction。
//
// 只读模式隐藏写操作(展开 / 剪切 / 删除节点),复制与导出保留 —— 只读也能带走图。

import { computed, ref } from 'vue'
import ContextMenuShell from '../ContextMenuShell.vue'
import type { MermaidMenuAction } from './nodes/mermaidContextActions'
import { t } from '@/i18n'

defineProps<{
  /** 视口坐标(mouseEvent.clientX/Y,ContextMenuShell 内部再翻转 / clamp) */
  x: number
  y: number
  /** 当前是否展开源码态 → 「展开」/「收起」文案切换 */
  isEditing: boolean
  /** 编辑器是否可写 → 只读模式隐藏写操作 */
  editable: boolean
}>()

const emit = defineEmits<{
  (e: 'action', action: MermaidMenuAction): void
  (e: 'close'): void
}>()

const shellRef = ref<InstanceType<typeof ContextMenuShell> | null>(null)
const rootEl = computed(() => shellRef.value?.rootEl ?? null)
defineExpose({ rootEl })

function fire(action: MermaidMenuAction) {
  emit('action', action)
  emit('close')
}
</script>

<template>
  <ContextMenuShell ref="shellRef" :x="x" :y="y" data-mermaid-context-menu>
    <!-- 编辑组 -->
    <button
      v-if="editable"
      class="ctx-menu-item"
      data-testid="mermaid-toggle-source"
      @click="fire('toggle-source')"
    >
      {{ isEditing ? t('editor.mermaidMenu.collapseSource') : t('editor.mermaidMenu.expandSource') }}
    </button>
    <button
      class="ctx-menu-item"
      data-testid="mermaid-copy"
      :title="t('editor.mermaidMenu.copyTitle')"
      @click="fire('copy')"
    >
      {{ t('editor.contextMenu.copy') }}
    </button>
    <button
      v-if="editable"
      class="ctx-menu-item"
      data-testid="mermaid-cut"
      :title="t('editor.mermaidMenu.cutTitle')"
      @click="fire('cut')"
    >
      {{ t('editor.contextMenu.cut') }}
    </button>
    <button class="ctx-menu-item" data-testid="mermaid-copy-source" @click="fire('copy-source')">
      {{ t('editor.mermaidMenu.copySource') }}
    </button>

    <div class="ctx-menu-separator" />

    <!-- 图片 / 导出组 -->
    <button class="ctx-menu-item" data-testid="mermaid-copy-image" @click="fire('copy-image')">
      {{ t('editor.mermaidMenu.copyImage') }}
    </button>
    <button class="ctx-menu-item" data-testid="mermaid-copy-svg" @click="fire('copy-svg')">
      {{ t('editor.mermaidMenu.copySvg') }}
    </button>
    <button class="ctx-menu-item" data-testid="mermaid-save-png" @click="fire('save-png')">
      {{ t('editor.mermaidMenu.savePng') }}
    </button>
    <button class="ctx-menu-item" data-testid="mermaid-save-svg" @click="fire('save-svg')">
      {{ t('editor.mermaidMenu.saveSvg') }}
    </button>
    <button class="ctx-menu-item" data-testid="mermaid-save-source" @click="fire('save-source')">
      {{ t('editor.mermaidMenu.saveSource') }}
    </button>

    <template v-if="editable">
      <div class="ctx-menu-separator" />
      <button
        class="ctx-menu-item ctx-menu-item--danger"
        data-testid="mermaid-delete"
        @click="fire('delete')"
      >
        {{ t('editor.mermaidMenu.deleteNode') }}
      </button>
    </template>
  </ContextMenuShell>
</template>
