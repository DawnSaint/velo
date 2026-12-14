<script setup lang="ts">
// 行首 `/` 功能速览下拉菜单（参考飞书实现）。
//
// 由 slashCommand ProseMirror 插件推导状态并透传坐标/条目，本组件负责：
// - 分组渲染（基础 / 常用）与高亮跟随滚动
// - 图标渲染：优先使用 @lucide/vue，缺失或辨识度不足的项（H1-H6 / 分隔线 / Mermaid / Front Matter）用自绘 SVG 补齐
// - 视口边界夹紧与底部空间不足时自动向上翻转
// - mousedown.prevent 防止点击或拖拽滚动条时抢走编辑器焦点

import { computed, nextTick, ref, watch, type Component } from 'vue'
import {
  Bookmark,
  Braces,
  Image,
  Info,
  Link2,
  List,
  ListOrdered,
  ListTree,
  Quote,
  Sigma,
  SquareCheck,
  Table,
} from '@lucide/vue'
import {
  SLASH_GROUP_LABEL_KEYS,
  type SlashCommandGroup,
  type SlashCommandItem,
  type SlashIconName,
  type SlashIconTone,
} from './plugins/slashCommands'
import { t } from '@/i18n'

const MENU_WIDTH = 224
const MENU_MAX_HEIGHT = 320
const VIEWPORT_PADDING = 8

const props = defineProps<{
  x: number
  y: number
  anchorTop: number
  items: SlashCommandItem[]
  highlightIndex: number
}>()

const emit = defineEmits<{
  select: [item: SlashCommandItem]
  hover: [index: number]
}>()

const rootEl = ref<HTMLDivElement | null>(null)
const menuHeight = ref(MENU_MAX_HEIGHT)

defineExpose({ rootEl })

// @lucide/vue 图标映射（缺失项走模板内自绘 SVG）
const LUCIDE_ICON_MAP: Partial<Record<SlashIconName, Component>> = {
  'ordered-list': ListOrdered,
  'bullet-list': List,
  'code-block': Braces,
  quote: Quote,
  link: Link2,
  'task-list': SquareCheck,
  image: Image,
  table: Table,
  math: Sigma,
  alert: Info,
  toc: ListTree,
  footnote: Bookmark,
}

const TONE_CLASS_MAP: Record<SlashIconTone, string> = {
  blue: 'text-blue-500 dark:text-blue-400',
  indigo: 'text-indigo-500 dark:text-indigo-400',
  emerald: 'text-emerald-500 dark:text-emerald-400',
  amber: 'text-amber-500 dark:text-amber-400',
  orange: 'text-orange-500 dark:text-orange-400',
  violet: 'text-violet-500 dark:text-violet-400',
  cyan: 'text-cyan-600 dark:text-cyan-400',
  rose: 'text-rose-500 dark:text-rose-400',
}

interface RenderEntry {
  item: SlashCommandItem
  flatIndex: number
  groupHeader: string | null
}

const renderEntries = computed<RenderEntry[]>(() => {
  const entries: RenderEntry[] = []
  let lastGroup: SlashCommandGroup | null = null
  for (let i = 0; i < props.items.length; i++) {
    const item = props.items[i]
    const groupHeader = item.group !== lastGroup ? t(SLASH_GROUP_LABEL_KEYS[item.group]) : null
    lastGroup = item.group
    entries.push({ item, flatIndex: i, groupHeader })
  }
  return entries
})

const menuStyle = computed(() => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const left = Math.max(VIEWPORT_PADDING, Math.min(props.x, vw - MENU_WIDTH - VIEWPORT_PADDING))

  const measuredH = Math.min(menuHeight.value, MENU_MAX_HEIGHT)
  const spaceBelow = vh - props.y - VIEWPORT_PADDING
  const spaceAbove = props.anchorTop - VIEWPORT_PADDING

  const top = spaceBelow < measuredH && spaceAbove > spaceBelow
    ? Math.max(VIEWPORT_PADDING, props.anchorTop - measuredH - 4)
    : Math.max(VIEWPORT_PADDING, Math.min(props.y, vh - measuredH - VIEWPORT_PADDING))

  return {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
  }
})

function measureHeight() {
  if (rootEl.value) {
    menuHeight.value = rootEl.value.offsetHeight || MENU_MAX_HEIGHT
  }
}

watch(
  () => props.items.length,
  () => {
    void nextTick(measureHeight)
  },
  { immediate: true },
)

watch(
  () => props.highlightIndex,
  (idx) => {
    void nextTick(() => {
      const el = rootEl.value?.querySelector<HTMLElement>(`[data-slash-idx="${idx}"]`)
      el?.scrollIntoView({ block: 'nearest' })
    })
  },
)

function headingDigit(icon: SlashIconName): string | null {
  if (icon.length === 2 && icon[0] === 'h') return icon[1]
  return null
}
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootEl"
      v-velo-scroll
      class="fixed z-[9999] w-56 max-h-80 overflow-y-auto rounded-xl border border-[var(--surface-border)] bg-[var(--surface-3)] p-1.5 shadow-[var(--shadow-popover)] select-none"
      :style="menuStyle"
      role="listbox"
      data-testid="slash-command-menu"
      @mousedown.prevent
    >
      <template v-if="renderEntries.length > 0">
        <template v-for="(entry, idx) in renderEntries" :key="entry.item.id">
          <div
            v-if="entry.groupHeader"
            class="px-2.5 pb-1 text-xs font-medium text-[var(--chrome-text-secondary)]"
            :class="idx === 0 ? 'pt-1' : 'pt-2.5'"
          >
            {{ entry.groupHeader }}
          </div>
          <button
            type="button"
            role="option"
            :aria-selected="entry.flatIndex === highlightIndex"
            :data-slash-idx="entry.flatIndex"
            :data-testid="`slash-item-${entry.item.id}`"
            class="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] leading-5 text-[var(--chrome-text-primary)] transition-colors"
            :class="entry.flatIndex === highlightIndex ? 'bg-[var(--surface-hover)]' : 'bg-transparent hover:bg-[var(--surface-hover)]'"
            @mouseenter="emit('hover', entry.flatIndex)"
            @click="emit('select', entry.item)"
          >
            <span
              class="flex h-[18px] w-[18px] shrink-0 items-center justify-center"
              :class="TONE_CLASS_MAP[entry.item.iconTone]"
              aria-hidden="true"
            >
              <!-- Lucide 图标 -->
              <component
                :is="LUCIDE_ICON_MAP[entry.item.icon]"
                v-if="LUCIDE_ICON_MAP[entry.item.icon]"
                class="h-[17px] w-[17px]"
                :stroke-width="2"
              />

              <!-- 自绘：飞书风 H1–H6 -->
              <svg
                v-else-if="headingDigit(entry.item.icon)"
                viewBox="0 0 20 20"
                class="h-[18px] w-[18px]"
                fill="none"
              >
                <path
                  d="M3.5 4.25v11.5M10.5 4.25v11.5M3.5 10h7"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                />
                <text
                  x="13.2"
                  y="16.2"
                  fill="currentColor"
                  font-size="8.5"
                  font-weight="700"
                  font-family="system-ui, -apple-system, sans-serif"
                >{{ headingDigit(entry.item.icon) }}</text>
              </svg>

              <!-- 自绘：飞书风虚线分隔线 -->
              <svg
                v-else-if="entry.item.icon === 'hr'"
                viewBox="0 0 20 20"
                class="h-[18px] w-[18px]"
                fill="none"
              >
                <path
                  d="M4.5 5.5h11M3.5 10h3M8.5 10h3M13.5 10h3M4.5 14.5h11"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                />
              </svg>

              <!-- 自绘：Mermaid 流程图 -->
              <svg
                v-else-if="entry.item.icon === 'mermaid'"
                viewBox="0 0 20 20"
                class="h-[18px] w-[18px]"
                fill="none"
              >
                <rect x="6.5" y="2.5" width="7" height="4" rx="1.2" stroke="currentColor" stroke-width="1.7" />
                <rect x="2.5" y="13.5" width="6" height="4" rx="1.2" stroke="currentColor" stroke-width="1.7" />
                <rect x="11.5" y="13.5" width="6" height="4" rx="1.2" stroke="currentColor" stroke-width="1.7" />
                <path
                  d="M10 6.5v3.5M10 10H5.5v3.5M10 10h4.5v3.5"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </span>

            <span class="truncate">{{ t(entry.item.labelKey) }}</span>
          </button>
        </template>
      </template>

      <div
        v-else
        class="px-3 py-3 text-center text-xs text-[var(--chrome-text-secondary)]"
        data-testid="slash-command-empty"
      >
        {{ t('editor.slash.empty') }}
      </div>
    </div>
  </Teleport>
</template>
