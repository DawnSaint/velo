<script setup lang="ts">
// 表格尺寸选择器（共享浮层）—— 供 WYSIWYG（Mod-t / 右键子菜单）与源码模式（Mod-t）共用。
//
// 交互：
// - 8×8 网格矩阵：悬停实时更新 M×N，点击直接确认插入；首行略深色暗示表头行。
// - 键盘流（autoFocus=true，快捷键触发）：默认预选 2×2，方向键调整行列，Enter 直接确认，
//   Escape 关闭，Tab 进入底部行/列数字框可输入超出 8×8 的大尺寸（上限 50×20）。
// - 样式完全走海拔变量（--surface-3 / --shadow-popover / --surface-border / --md-primary-color），
//   零硬编码颜色，亮暗自动翻面。

import { nextTick, onMounted, ref, watch } from 'vue'
import {
  TABLE_DEFAULT_COLS,
  TABLE_DEFAULT_ROWS,
  TABLE_MAX_COLS,
  TABLE_MAX_ROWS,
  TABLE_MIN_COLS,
  TABLE_MIN_ROWS,
  clampTableCols,
  clampTableRows,
} from './tableInsert'
import { t } from '@/i18n'

defineOptions({ inheritAttrs: false })

const GRID_ROWS = 8
const GRID_COLS = 8

const props = withDefaults(defineProps<{
  /** 视口坐标（快捷键走光标 bottom/left，子菜单走父菜单右缘） */
  x: number
  y: number
  /** 挂载后自动聚焦根元素以接管方向键 / Enter（快捷键弹层 true，悬停子菜单 false） */
  autoFocus?: boolean
}>(), {
  autoFocus: true,
})

const emit = defineEmits<{
  select: [rows: number, cols: number]
  close: []
}>()

const rootEl = ref<HTMLDivElement | null>(null)
defineExpose({ rootEl })

const selectedRows = ref(TABLE_DEFAULT_ROWS)
const selectedCols = ref(TABLE_DEFAULT_COLS)
const rowsInput = ref(String(TABLE_DEFAULT_ROWS))
const colsInput = ref(String(TABLE_DEFAULT_COLS))

const posLeft = ref(props.x)
const posTop = ref(props.y)

function adjustPosition() {
  const el = rootEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const margin = 8
  let left = props.x
  let top = props.y

  if (top + rect.height > window.innerHeight - margin) {
    const flippedTop = top - rect.height
    top = flippedTop >= margin ? flippedTop : margin
  }
  if (left + rect.width > window.innerWidth - margin) {
    left = Math.max(margin, window.innerWidth - rect.width - margin)
  }
  posLeft.value = Math.max(margin, left)
  posTop.value = Math.max(margin, top)
}

watch(() => [props.x, props.y], () => {
  posLeft.value = props.x
  posTop.value = props.y
  void nextTick(adjustPosition)
})

onMounted(async () => {
  await nextTick()
  adjustPosition()
  if (props.autoFocus) {
    rootEl.value?.focus({ preventScroll: true })
  }
})

function setDims(r: number, c: number) {
  const clampedR = clampTableRows(r)
  const clampedC = clampTableCols(c)
  selectedRows.value = clampedR
  selectedCols.value = clampedC
  rowsInput.value = String(clampedR)
  colsInput.value = String(clampedC)
}

function onCellHover(r: number, c: number) {
  setDims(r, c)
}

function onCellClick(r: number, c: number) {
  emit('select', clampTableRows(r), clampTableCols(c))
}

function onRowsInputChange(event: Event) {
  const raw = (event.target as HTMLInputElement).value
  rowsInput.value = raw
  const parsed = Number.parseInt(raw, 10)
  if (Number.isFinite(parsed) && parsed >= TABLE_MIN_ROWS) {
    selectedRows.value = clampTableRows(parsed)
  }
}

function onColsInputChange(event: Event) {
  const raw = (event.target as HTMLInputElement).value
  colsInput.value = raw
  const parsed = Number.parseInt(raw, 10)
  if (Number.isFinite(parsed) && parsed >= TABLE_MIN_COLS) {
    selectedCols.value = clampTableCols(parsed)
  }
}

function normalizeInputs() {
  const r = clampTableRows(Number.parseInt(rowsInput.value, 10) || selectedRows.value)
  const c = clampTableCols(Number.parseInt(colsInput.value, 10) || selectedCols.value)
  setDims(r, c)
}

function submit() {
  normalizeInputs()
  emit('select', selectedRows.value, selectedCols.value)
}

function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  const inInput = target?.tagName === 'INPUT'

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }

  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    submit()
    return
  }

  // 在数字输入框内时放行左右方向键与撤销快捷键
  if (inInput) return

  // 未选尺寸直接按 Ctrl/Cmd+Z 时视为取消弹窗，避免残留浮层与后续编辑冲突
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }

  switch (event.key) {
    case 'ArrowUp':
      event.preventDefault()
      event.stopPropagation()
      setDims(selectedRows.value - 1, selectedCols.value)
      break
    case 'ArrowDown':
      event.preventDefault()
      event.stopPropagation()
      setDims(selectedRows.value + 1, selectedCols.value)
      break
    case 'ArrowLeft':
      event.preventDefault()
      event.stopPropagation()
      setDims(selectedRows.value, selectedCols.value - 1)
      break
    case 'ArrowRight':
      event.preventDefault()
      event.stopPropagation()
      setDims(selectedRows.value, selectedCols.value + 1)
      break
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootEl"
      v-bind="$attrs"
      tabindex="-1"
      role="dialog"
      :aria-label="t('editor.tablePicker.dialogAria')"
      data-testid="table-size-picker"
      class="table-size-picker fixed z-[1150] select-none rounded-lg border border-[var(--surface-border)] bg-[var(--surface-3)] p-2.5 text-xs text-[var(--chrome-text-primary)] shadow-[var(--shadow-popover)] outline-none"
      :style="{ left: `${posLeft}px`, top: `${posTop}px` }"
      @keydown="onKeydown"
      @contextmenu.prevent
    >
      <!-- 8×8 交互网格 -->
      <div
        class="grid gap-1"
        :style="{ gridTemplateColumns: `repeat(${GRID_COLS}, 16px)` }"
        data-testid="table-size-grid"
      >
        <template v-for="r in GRID_ROWS" :key="r">
          <button
            v-for="c in GRID_COLS"
            :key="`${r}-${c}`"
            type="button"
            tabindex="-1"
            class="table-size-cell"
            :class="{
              'is-selected': r <= selectedRows && c <= selectedCols,
              'is-header': r === 1 && r <= selectedRows && c <= selectedCols,
            }"
            :aria-label="t('editor.tablePicker.cellAria', { rows: r, cols: c })"
            :data-testid="`table-cell-${r}-${c}`"
            @mouseenter="onCellHover(r, c)"
            @mousedown.prevent
            @click="onCellClick(r, c)"
          />
        </template>
      </div>

      <!-- 底部紧凑数字读数 / 自定义输入 + 确认 -->
      <div class="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-2">
        <div class="flex items-center gap-1 text-[var(--chrome-text-secondary)]">
          <input
            :value="rowsInput"
            type="number"
            :min="TABLE_MIN_ROWS"
            :max="TABLE_MAX_ROWS"
            :aria-label="t('editor.tablePicker.rowsAria')"
            data-testid="table-rows-input"
            class="table-size-input"
            @input="onRowsInputChange"
            @blur="normalizeInputs"
          >
          <span class="px-0.5 text-[11px]">×</span>
          <input
            :value="colsInput"
            type="number"
            :min="TABLE_MIN_COLS"
            :max="TABLE_MAX_COLS"
            :aria-label="t('editor.tablePicker.colsAria')"
            data-testid="table-cols-input"
            class="table-size-input"
            @input="onColsInputChange"
            @blur="normalizeInputs"
          >
        </div>
        <button
          type="button"
          data-testid="table-size-confirm"
          class="table-size-confirm"
          @mousedown.prevent
          @click="submit"
        >
          {{ t('editor.tablePicker.insert') }}
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.table-size-cell {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  border: 1px solid var(--surface-border);
  background: transparent;
  cursor: pointer;
  padding: 0;
  transition: background-color 80ms ease, border-color 80ms ease;
}

.table-size-cell:hover {
  border-color: var(--md-primary-color);
}

.table-size-cell.is-selected {
  border-color: color-mix(in srgb, var(--md-primary-color) 65%, transparent);
  background: color-mix(in srgb, var(--md-primary-color) 16%, transparent);
}

.table-size-cell.is-header {
  border-color: color-mix(in srgb, var(--md-primary-color) 85%, transparent);
  background: color-mix(in srgb, var(--md-primary-color) 30%, transparent);
}

.table-size-input {
  width: 2.5rem;
  height: 1.5rem;
  border-radius: 0.375rem;
  border: 1px solid var(--surface-border);
  background: var(--surface-2);
  color: var(--chrome-text-primary);
  font-family: var(--font-chrome-mono);
  font-variant-numeric: tabular-nums;
  font-size: 0.75rem;
  text-align: center;
  outline: none;
  padding: 0 0.25rem;
  -moz-appearance: textfield;
}

.table-size-input::-webkit-inner-spin-button,
.table-size-input::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.table-size-input:focus {
  border-color: var(--md-primary-color);
}

.table-size-confirm {
  height: 1.5rem;
  padding: 0 0.5rem;
  border-radius: 0.375rem;
  background: var(--md-primary-color);
  color: var(--color-white);
  font-size: 0.75rem;
  line-height: 1;
  cursor: pointer;
  transition: opacity 120ms ease;
}

.table-size-confirm:hover {
  opacity: 0.9;
}
</style>
