<script setup lang="ts">
// 设置页自定义下拉组件,替代原生 <select>。
//
// 设计要点:
// - **色块预览**:option.swatches 传入 hex 数组,在选项右侧渲染小圆点;
//   代码块主题用此功能预览各主题代表色,避免来回切 tab 看效果。
// - **Teleport to body**:面板 fixed 定位,防设置页 overflow 裁切(同 ContextMenuShell 范式)。
// - **键盘导航**:ArrowUp/Down 移动高亮、Enter 选中、Escape 关闭、Home/End 跳首尾。
// - **关闭时机**:点击外部 / 滚动 / 窗口 resize(触发器位置已变,面板需重新定位或关闭)。
// - **样式**:触发器走 .velo-select-trigger + Tailwind 宽度;面板 / 选项 / 色块走 _settings.scss 全局类(Teleport 内容不走 scoped)。

import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'

export interface VeloSelectOption {
  value: string
  label: string
  /** 色块预览:hex 颜色数组,渲染为小圆点(代码块主题用) */
  swatches?: string[]
  /** 字体预览:CSS font-family 字符串,选项文字用此字体渲染(字体选配用) */
  fontFamily?: string
  /** 可选分组标题(如 "推荐" / "系统字体");连续相同 group 只在首项上方渲染一次分组头 */
  group?: string
  /** 额外搜索关键字(如系统字体的英文族名 / 中文别名),仅 searchable 时参与匹配 */
  searchText?: string
}

const props = withDefaults(defineProps<{
  modelValue: string
  options: VeloSelectOption[]
  /** Tailwind 宽度 class,如 'w-48' / 'w-40' */
  widthClass?: string
  /** ARIA label */
  ariaLabel?: string
  /** 是否在下拉面板顶部显示搜索框(系统字体等长列表用) */
  searchable?: boolean
  /** 搜索框占位文案 */
  searchPlaceholder?: string
  /** 搜索无匹配时的空态文案 */
  emptyText?: string
  /**
   * 下拉面板 z-index。面板 Teleport 到 body，若触发器位于高层级弹窗内
   * （如设置浮层 z-[1250] 或 PDF 预览 z-[1400]），默认 1100 会被弹窗盖住；
   * 设置页经 provide('settingsSelectZIndex', 1350) 自动抬升，调用方也可显式覆盖。
   */
  panelZIndex?: number
}>(), {
  widthClass: 'w-44',
  ariaLabel: '',
  searchable: false,
  searchPlaceholder: '',
  emptyText: '',
  panelZIndex: undefined,
})

const injectedZIndex = inject<number>('settingsSelectZIndex', 1100)
const effectiveZIndex = computed(() => props.panelZIndex ?? injectedZIndex)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const open = ref(false)
const triggerRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const searchQuery = ref('')
const highlightIndex = ref(-1)

const selectedOption = computed(() =>
  props.options.find(o => o.value === props.modelValue) ?? props.options[0],
)

const filteredOptions = computed(() => {
  if (!props.searchable) return props.options
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return props.options
  return props.options.filter((o) => {
    if (o.label.toLowerCase().includes(q)) return true
    if (o.value.toLowerCase().includes(q)) return true
    if (o.searchText && o.searchText.toLowerCase().includes(q)) return true
    return false
  })
})

function showGroupHeader(idx: number): boolean {
  const list = filteredOptions.value
  const current = list[idx]?.group
  if (!current) return false
  if (idx === 0) return true
  return list[idx - 1]?.group !== current
}

// 面板 fixed 定位坐标 + 最小宽度(跟随触发器)
const panelTop = ref(0)
const panelLeft = ref(0)
const panelMinWidth = ref(0)

function updatePosition() {
  const el = triggerRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  panelMinWidth.value = rect.width
  panelLeft.value = rect.left
  // 默认在触发器下方展开;测量面板实际高度后,若下方空间不足且上方更宽裕则向上翻转
  const panel = panelRef.value
  const panelHeight = panel?.offsetHeight ?? 300
  const spaceBelow = window.innerHeight - rect.bottom
  if (spaceBelow < panelHeight + 8 && rect.top > spaceBelow) {
    panelTop.value = Math.max(8, rect.top - panelHeight - 4)
  } else {
    panelTop.value = rect.bottom + 4
  }
}

function openDropdown() {
  if (open.value || props.options.length === 0) return
  searchQuery.value = ''
  open.value = true
  highlightIndex.value = Math.max(0, filteredOptions.value.findIndex(o => o.value === props.modelValue))
  nextTick(() => {
    updatePosition()
    scrollHighlightIntoView()
    if (props.searchable) {
      searchInputRef.value?.focus()
    }
  })
}

function closeDropdown() {
  open.value = false
  searchQuery.value = ''
}

function toggleDropdown() {
  if (open.value) closeDropdown()
  else openDropdown()
}

function selectOption(option: VeloSelectOption) {
  emit('update:modelValue', option.value)
  closeDropdown()
  triggerRef.value?.focus()
}

function scrollHighlightIntoView() {
  nextTick(() => {
    const panel = panelRef.value
    if (!panel) return
    const items = panel.querySelectorAll<HTMLElement>('[role="option"]')
    const item = items[highlightIndex.value]
    if (item) item.scrollIntoView({ block: 'nearest' })
  })
}

watch(searchQuery, () => {
  if (!open.value) return
  const list = filteredOptions.value
  if (list.length === 0) {
    highlightIndex.value = -1
    return
  }
  const selectedIdx = list.findIndex(o => o.value === props.modelValue)
  highlightIndex.value = selectedIdx >= 0 ? selectedIdx : 0
  scrollHighlightIntoView()
})

function handleOpenKeydown(e: KeyboardEvent) {
  const list = filteredOptions.value
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault()
      if (list.length > 0) {
        highlightIndex.value = Math.min(highlightIndex.value + 1, list.length - 1)
        scrollHighlightIntoView()
      }
      break
    case 'ArrowUp':
      e.preventDefault()
      if (list.length > 0) {
        highlightIndex.value = Math.max(highlightIndex.value - 1, 0)
        scrollHighlightIntoView()
      }
      break
    case 'Home':
      if (props.searchable && e.target === searchInputRef.value) return
      e.preventDefault()
      if (list.length > 0) {
        highlightIndex.value = 0
        scrollHighlightIntoView()
      }
      break
    case 'End':
      if (props.searchable && e.target === searchInputRef.value) return
      e.preventDefault()
      if (list.length > 0) {
        highlightIndex.value = list.length - 1
        scrollHighlightIntoView()
      }
      break
    case 'Enter':
      e.preventDefault()
      if (highlightIndex.value >= 0 && highlightIndex.value < list.length) {
        selectOption(list[highlightIndex.value])
      }
      break
    case 'Escape':
      e.preventDefault()
      closeDropdown()
      triggerRef.value?.focus()
      break
  }
}

function onTriggerKeydown(e: KeyboardEvent) {
  if (!open.value) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
      e.preventDefault()
      openDropdown()
    }
    return
  }
  handleOpenKeydown(e)
}

// 点击外部关闭(mousedown 早于 click,防止选项 click 被吞)
function onDocumentMousedown(e: MouseEvent) {
  if (!open.value) return
  const target = e.target as Node
  if (triggerRef.value?.contains(target)) return
  if (panelRef.value?.contains(target)) return
  closeDropdown()
}

// 滚动 / resize:关闭面板(触发器已移位)。
// 面板自身滚动不触发关闭(capture 阶段判断 e.target 是否面板内)。
function onWindowScroll(e: Event) {
  if (!open.value) return
  const target = e.target as Node
  if (panelRef.value?.contains(target)) return
  closeDropdown()
}
function onWindowResize() {
  if (open.value) closeDropdown()
}

watch(open, (isOpen) => {
  if (isOpen) {
    document.addEventListener('mousedown', onDocumentMousedown)
    window.addEventListener('scroll', onWindowScroll, { capture: true, passive: true })
    window.addEventListener('resize', onWindowResize)
  } else {
    document.removeEventListener('mousedown', onDocumentMousedown)
    window.removeEventListener('scroll', onWindowScroll, { capture: true } as EventListenerOptions)
    window.removeEventListener('resize', onWindowResize)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocumentMousedown)
  window.removeEventListener('scroll', onWindowScroll, { capture: true } as EventListenerOptions)
  window.removeEventListener('resize', onWindowResize)
})
</script>

<template>
  <button
    ref="triggerRef"
    type="button"
    class="velo-select-trigger"
    :class="widthClass"
    role="combobox"
    :aria-expanded="open"
    :aria-label="ariaLabel"
    :aria-haspopup="'listbox'"
    @click="toggleDropdown"
    @keydown="onTriggerKeydown"
  >
    <span class="velo-select-option__label" :style="selectedOption?.fontFamily ? { fontFamily: selectedOption.fontFamily } : undefined">{{ selectedOption?.label }}</span>
    <!-- chevron-down:12px SVG,opacity 0.45,展开时旋转 180°(见 _settings.scss) -->
    <svg class="velo-select-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>

  <Teleport to="body">
    <Transition name="velo-select-panel">
      <div
        v-if="open"
        ref="panelRef"
        class="velo-select-panel"
        :class="{ 'velo-select-panel--searchable': searchable }"
        :style="{
          top: `${panelTop}px`,
          left: `${panelLeft}px`,
          minWidth: `${panelMinWidth}px`,
          zIndex: effectiveZIndex,
        }"
      >
        <div v-if="searchable" class="velo-select-search">
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            type="text"
            class="velo-select-search__input"
            :placeholder="searchPlaceholder"
            :aria-label="searchPlaceholder || ariaLabel"
            @keydown="handleOpenKeydown"
          >
        </div>
        <div
          v-velo-scroll
          class="velo-select-list"
          role="listbox"
        >
          <template v-for="(option, idx) in filteredOptions" :key="option.value">
            <div v-if="showGroupHeader(idx)" class="velo-select-group-label" role="presentation">
              {{ option.group }}
            </div>
            <div
              class="velo-select-option"
              :class="{
                'velo-select-option--highlighted': idx === highlightIndex,
                'velo-select-option--selected': option.value === modelValue,
              }"
              role="option"
              :aria-selected="option.value === modelValue"
              @click="selectOption(option)"
              @mouseenter="highlightIndex = idx"
            >
              <span class="velo-select-option__label" :style="option.fontFamily ? { fontFamily: option.fontFamily } : undefined">{{ option.label }}</span>
              <!-- 色块预览:keyword / string / func / comment 四个代表色 -->
              <span v-if="option.swatches && option.swatches.length > 0" class="velo-select-swatches">
                <span
                  v-for="(color, ci) in option.swatches"
                  :key="ci"
                  class="velo-select-swatch"
                  :style="{ backgroundColor: color }"
                />
              </span>
            </div>
          </template>
          <div v-if="filteredOptions.length === 0" class="velo-select-empty">
            {{ emptyText || 'No results' }}
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
