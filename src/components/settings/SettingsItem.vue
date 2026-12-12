<script setup lang="ts">
// 设置项包装组件（Antigravity 卡片行风格 + 设置搜索自动注册）
//
// 职责：
//   1. 布局 —— 承担设置卡片内的单行设置（左主标题+灰色副标题，右控件）或全宽块级设置。
//   2. 搜索注册 —— onMounted 时经 provide/inject 把自身 label + keywords 注册到
//      搜索索引，onBeforeUnmount 注销。新增设置项只需用 <SettingsItem> 包裹即
//      自动纳入搜索，无需手动维护元数据。
//
// variant:
//   - 'row'      卡片内行布局：左 label(+hint) 右控件（clickable 时渲染为 <label>，整行可点切换 switch）
//   - 'block'    独立块级布局（如界面布局双卡片），同样自动注册进搜索索引

import { getCurrentInstance, inject, onBeforeUnmount, onMounted, watch } from 'vue'
import type { SettingsSearchEntry } from '@/composables/useSettingsSearchIndex'

const props = withDefaults(defineProps<{
  /** 设置项显示名称（用户看到的 label 文本，同时作为搜索主文本） */
  label: string
  /** 搜索别名：英文、拼音、缩写等 label 之外的补充词 */
  keywords?: string[]
  /** 布局变体：row=卡片行(左文右控件) / block=独立区块(仅包裹与搜索注册) */
  variant?: 'row' | 'block'
  /** 是否整行可点击切换（switch 行设为 true，渲染为 <label> 原生联动内部 checkbox） */
  clickable?: boolean
  /** label 下方的一行灰色说明文案 */
  hint?: string
}>(), {
  variant: 'row',
  clickable: false,
  keywords: () => [],
  hint: '',
})

// 稳定 id：仅依赖 Vue 实例 uid，避免语言热切换导致 label 变化时索引 key 漂移
const uid = getCurrentInstance()?.uid ?? 0
const itemId = `settings-item-${uid}`

// SettingsGroupWrapper provide 的分组 id。
const groupId = inject<string>('settingsGroupId', '')

// SettingsPage provide 的注册 / 注销函数（独立挂载 / 测试时无 provide 安全回退）。
const register = inject<(item: SettingsSearchEntry) => void>('settingsSearchRegister', () => {})
const unregister = inject<(id: string) => void>('settingsSearchUnregister', () => {})

function syncEntry() {
  register({
    id: itemId,
    label: props.label,
    keywords: props.keywords ?? [],
    groupId,
  })
}

onMounted(syncEntry)

watch([() => props.label, () => props.keywords], syncEntry)

onBeforeUnmount(() => {
  unregister(itemId)
})
</script>

<template>
  <!-- variant="row"：卡片内单行布局，clickable 时用 <label> 原生触发内部 switch -->
  <component
    :is="clickable ? 'label' : 'div'"
    v-if="variant === 'row'"
    :data-settings-item="itemId"
    class="velo-setting-row flex min-h-[54px] items-center justify-between gap-6 px-4 py-3"
    :class="{ 'cursor-pointer transition-[background-color] hover:bg-[var(--surface-hover)]': clickable }"
  >
    <div class="flex min-w-0 flex-1 flex-col justify-center">
      <span class="velo-setting-label">{{ label }}</span>
      <span v-if="hint" class="velo-setting-hint mt-0.5">{{ hint }}</span>
    </div>
    <div class="flex shrink-0 items-center">
      <slot />
    </div>
  </component>
  <!-- variant="block"：独立区块（如界面布局双卡片），仅提供搜索定位锚点 -->
  <div
    v-else
    :data-settings-item="itemId"
  >
    <slot />
  </div>
</template>
