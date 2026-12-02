<script setup lang="ts">
// 侧栏各面板统一头部:固定高度与左右留白,与顶部 SidebarSegmentedNav (px-2.5)
// 和底部栏 (px-2.5) 对齐;右侧通过 #actions 插槽放面板专属操作按钮。
defineProps<{
  title: string
}>()
</script>

<template>
  <div class="mx-2.5 flex h-8 shrink-0 items-center justify-between px-1.5 select-none">
    <span class="truncate text-[13px] font-medium text-[var(--chrome-text-primary)]">
      {{ title }}
    </span>
    <div v-if="$slots.actions" class="flex shrink-0 items-center gap-0.5">
      <slot name="actions" />
    </div>
  </div>
</template>
