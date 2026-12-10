<script setup lang="ts">
// 设置分组内的小节容器（Antigravity 风格卡片分组）：
// 顶部小节标题 + 可选简短说明 + 可选圆角卡片外框（内部子项由细分隔线隔开）。

withDefaults(defineProps<{
  /** 小节标题 */
  title: string
  /** 小节标题下方的补充说明（可选） */
  description?: string
  /** 是否用圆角卡片框起内部设置项（默认开启；界面布局双卡片等独立区块可关闭） */
  card?: boolean
}>(), {
  description: '',
  card: true,
})
</script>

<template>
  <section class="velo-settings-section">
    <div class="mb-2.5">
      <h2 class="text-[13px] font-semibold text-[var(--chrome-text-active)]">
        {{ title }}
      </h2>
      <p v-if="description" class="mt-0.5 text-xs leading-relaxed text-[var(--chrome-text-secondary)]">
        {{ description }}
      </p>
    </div>

    <div
      v-if="card"
      class="divide-y divide-[var(--surface-border)] overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-2)] dark:bg-[var(--surface-3)]/40"
    >
      <slot />
    </div>
    <div v-else>
      <slot />
    </div>
  </section>
</template>
