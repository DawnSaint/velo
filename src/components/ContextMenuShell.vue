<script setup lang="ts">
// 右键菜单通用壳组件 —— 消除 4 份 *ContextMenu.vue 各写一遍的
// Teleport + fixed 定位 + 壳样式 + @contextmenu.prevent + rootEl expose。
//
// 调用方在自己的模板里 <ContextMenuShell :x="x" :y="y"> 包裹菜单项即可；
// 需要自定义 data 属性（如 data-tree-context-menu）走 $attrs 自动透传到
// 内层 div（inheritAttrs: false + v-bind="$attrs" 显式绑定）。
//
// **不抽"数据驱动的通用菜单"**：各菜单的"是否显示某项"逻辑差异太大
// （按 isDir / filePath / dirty / isTauri 等），强行 items 数组化会把
// 判断散到调用方。Shell 只管壳，菜单项由各 *ContextMenu 组件用 slot 写。
//
// 自适应定位：挂载后读取实际宽高，超出视口底部则向上翻转（top = y - height），
// 同时 clamp 左右/顶部防止溢出。调用方直接传原始 mouseEvent.clientX/Y，不要提前 clamp，
// 否则估算高度与真实高度不一致时会触发二次偏移（菜单远离触发项）。

import { ref, onMounted, watch } from 'vue'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
  /** 原始视口坐标（mouseEvent.clientX/Y，由本组件统一翻转 / clamp） */
  x: number
  y: number
  /** Tailwind 最小宽度 class，默认 min-w-48（192px） */
  minWidthClass?: string
}>()

const rootEl = ref<HTMLDivElement | null>(null)
defineExpose({ rootEl })

// 实际渲染后的定位坐标（可能从 x/y 翻转/clamp）
const posLeft = ref(props.x)
const posTop = ref(props.y)

function positionMenu() {
  const el = rootEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const margin = 8
  // 垂直：向下展开超出视口底部时向上翻转，让菜单底边紧贴点击位置
  if (props.y + rect.height > window.innerHeight - margin) {
    const flippedTop = props.y - rect.height
    posTop.value = flippedTop >= margin
      ? flippedTop
      : Math.max(margin, window.innerHeight - rect.height - margin)
  }
  else {
    posTop.value = Math.max(margin, props.y)
  }
  // 水平：clamp 防止左/右溢出
  let left = props.x
  if (left + rect.width > window.innerWidth - margin) {
    left = window.innerWidth - rect.width - margin
  }
  posLeft.value = Math.max(margin, left)
}

onMounted(positionMenu)
watch([() => props.x, () => props.y], positionMenu, { flush: 'post' })
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootEl"
      v-bind="$attrs"
      class="fixed z-[1100] min-w-48 max-w-[calc(100vw-16px)] text-gray-600 rounded-lg bg-[var(--surface-3)] py-1 text-xs shadow-[var(--shadow-popover)] dark:text-gray-200"
      :class="minWidthClass"
      :style="{ left: `${posLeft}px`, top: `${posTop}px` }"
      role="menu"
      @contextmenu.prevent
    >
      <slot />
    </div>
  </Teleport>
</template>
