<script setup lang="ts">
// 设置面板搜索框 + 下拉结果列表（左侧栏顶部胶囊输入框）
//
// 输入文字后 debounce 50ms 调 search(query) 得到 fuzzy 匹配结果，
// 下拉列表展示「设置项 label · 分组标题」。
// 点击 / Enter 选中 → emit select(entry)，由 SettingsPage 切分组 + 滚动 + 高亮。
// 键盘导航沿用 QuickCommandPanel 同款线性 ↑/↓ 语义；有内容时 Esc 清空，无内容时放行给设置面板关闭。

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Search, X } from '@lucide/vue'
import { useI18n } from '@/i18n'
import { buildCommandPaletteSegments, type HighlightSegment } from '@/utils/commandPalette'
import type { SettingsSearchEntry, SettingsSearchResult } from '@/composables/useSettingsSearchIndex'

const props = defineProps<{
  /** 搜索函数（来自 useSettingsSearchIndex） */
  search: (query: string) => SettingsSearchResult[]
}>()
const emit = defineEmits<{
  /** 选中某条结果：SettingsPage 切分组 + 滚动 + 高亮 */
  select: [entry: SettingsSearchEntry]
}>()

const { t, locale } = useI18n()
const query = ref('')
const inputRef = ref<HTMLInputElement | null>(null)
const boxRef = ref<HTMLElement | null>(null)
const open = ref(false)
const selectedIndex = ref(0)

const results = ref<SettingsSearchResult[]>([])

interface ResultRow {
  result: SettingsSearchResult
  labelSegments: HighlightSegment[]
}

const rows = computed<ResultRow[]>(() =>
  results.value.map(r => ({
    result: r,
    labelSegments: buildCommandPaletteSegments(r.entry.label, r.labelIndices),
  })),
)

let debounceTimer: ReturnType<typeof setTimeout> | null = null

function runSearch() {
  const q = query.value.trim()
  if (!q) {
    results.value = []
    open.value = false
    return
  }
  results.value = props.search(q)
  selectedIndex.value = 0
  open.value = results.value.length > 0
}

watch(query, () => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(runSearch, 50)
})

watch(locale, () => {
  if (query.value.trim()) runSearch()
})

function clampSelection() {
  const n = rows.value.length
  if (n === 0) { selectedIndex.value = 0; return }
  if (selectedIndex.value < 0) selectedIndex.value = 0
  else if (selectedIndex.value >= n) selectedIndex.value = n - 1
}

watch(rows, clampSelection)

function moveSelection(delta: number) {
  const n = rows.value.length
  if (n === 0) return
  selectedIndex.value = (selectedIndex.value + delta + n) % n
  scrollSelectedIntoView()
}

function scrollSelectedIntoView() {
  void nextTick(() => {
    const list = boxRef.value
    if (!list) return
    const el = list.querySelector<HTMLElement>(`[data-idx="${selectedIndex.value}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  })
}

function commitSelection() {
  const row = rows.value[selectedIndex.value]
  if (!row) return
  emit('select', row.result.entry)
  query.value = ''
  results.value = []
  open.value = false
}

function clearQuery() {
  query.value = ''
  results.value = []
  open.value = false
  inputRef.value?.focus()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    moveSelection(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    moveSelection(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    commitSelection()
  } else if (e.key === 'Escape') {
    // 有 query 时 Esc 清空搜索（并 preventDefault 阻止设置面板关闭）；
    // 无 query 时放行，让设置面板关闭。
    if (query.value) {
      e.preventDefault()
      clearQuery()
    }
  }
}

function onDocumentPointerDown(e: PointerEvent) {
  if (!boxRef.value) return
  if (boxRef.value.contains(e.target as Node)) return
  open.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  if (debounceTimer) clearTimeout(debounceTimer)
})
</script>

<template>
  <div ref="boxRef" class="relative w-full">
    <div class="relative">
      <Search
        :size="14"
        :stroke-width="1.75"
        class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--chrome-text-secondary)]"
        aria-hidden="true"
      />
      <input
        ref="inputRef"
        v-model="query"
        data-settings-search-input
        type="text"
        :placeholder="t('settings.searchPlaceholder')"
        class="h-8.5 w-full rounded-full border border-transparent bg-[var(--surface-hover)] pr-7 pl-8.5 text-[13px] text-[var(--chrome-text-active)] placeholder:text-[var(--chrome-text-secondary)] outline-none transition-colors focus:border-[var(--md-primary-color)] focus:bg-[var(--surface-2)]"
        @keydown="onKeydown"
        @focus="open = results.length > 0"
      >
      <button
        v-if="query"
        type="button"
        class="absolute top-1/2 right-2 flex size-4.5 -translate-y-1/2 items-center justify-center rounded-full text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-pressed)] hover:text-[var(--chrome-text-active)]"
        :title="t('common.clear')"
        :aria-label="t('settings.clearSearchAria')"
        @click="clearQuery"
      >
        <X :size="11" :stroke-width="2.5" aria-hidden="true" />
      </button>
    </div>

    <!-- 下拉结果列表：左对齐向左栏外自然延展，确保不被左栏窄宽截断 -->
    <div
      v-if="open && rows.length > 0"
      v-velo-scroll
      class="absolute top-full left-0 z-30 mt-1.5 max-h-80 w-72 overflow-y-auto rounded-xl border border-[var(--surface-border)] bg-[var(--surface-3)] p-1 shadow-[var(--shadow-popover)]"
    >
      <button
        v-for="(row, idx) in rows"
        :key="row.result.entry.id"
        :data-idx="idx"
        type="button"
        class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors"
        :class="idx === selectedIndex
          ? 'bg-[var(--surface-pressed)] text-[var(--chrome-text-active)]'
          : 'text-[var(--chrome-text-primary)] hover:bg-[var(--surface-hover)]'"
        @click="selectedIndex = idx; commitSelection()"
        @mouseenter="selectedIndex = idx"
      >
        <span class="min-w-0 flex-1 truncate">
          <template v-for="(seg, i) in row.labelSegments" :key="i">
            <span :class="seg.match ? 'font-semibold text-[var(--md-primary-color)]' : ''">{{ seg.text }}</span>
          </template>
        </span>
        <span class="shrink-0 text-[11px] text-[var(--chrome-text-secondary)]">{{ row.result.groupTitle }}</span>
      </button>
    </div>
  </div>
</template>
