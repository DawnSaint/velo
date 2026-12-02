<script setup lang="ts">
// 右下悬浮状态胶囊(替代旧底部通栏 StatusBar 右侧区段):
// 收纳未保存 Diff 入口 / 源码模式切换 / 阅读只读锁 / 字数统计浮层 / 光标行列号。
// 工作区切换已迁至 Sidebar 底栏。

import { computed, onBeforeUnmount, ref } from 'vue'
import { Code2, Eye, PenLine, PenOff, Terminal } from '@lucide/vue'
import { computeDocumentStats } from '@/utils/documentStats'
import type { CursorPosition } from '@/utils/editorCursor'

const props = withDefaults(defineProps<{
  content: string
  dirty: boolean
  /** 自动保存模式 —— 不显示「未保存」标记，避免 save() 推进基线导致 dirty 闪烁 */
  autoSaveEnabled: boolean
  sourceMode: boolean
  readOnly: boolean
  readOnlyLocked: boolean
  cursor: CursorPosition
  settingsActive?: boolean
  diffViewActive?: boolean
  /** 'capsule' = Island 右下悬浮胶囊; 'zen-header' = Zen 顶栏右上精简状态条 */
  variant?: 'capsule' | 'zen-header'
  isMacOS?: boolean
}>(), {
  variant: 'capsule',
  isMacOS: false,
})

const emit = defineEmits<{
  'toggle-source-mode': []
  'toggle-read-only': []
  'open-unsaved-diff': []
  'open-quick-open': []
}>()

const statsOpen = ref(false)
const fmt = new Intl.NumberFormat('zh-CN')
const stats = computed(() => computeDocumentStats(props.content))

function closePopover() {
  statsOpen.value = false
}

function toggleStats() {
  statsOpen.value = !statsOpen.value
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') closePopover()
}

function onRootPointerdown(event: PointerEvent) {
  const target = event.target as HTMLElement | null
  if (!target?.closest('[data-status-capsule]')) closePopover()
}

document.addEventListener('pointerdown', onRootPointerdown)
document.addEventListener('keydown', onKeydown)

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onRootPointerdown)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <!-- Zen 模式:顶栏右上精简状态条(命令面板 / 源码切换 / 字数统计) -->
  <div
    v-if="!settingsActive && variant === 'zen-header'"
    class="status-capsule relative flex shrink-0 items-center gap-1.5 text-xs text-[var(--chrome-text-secondary)] select-none"
    data-status-capsule
    data-testid="zen-status-bar"
  >
    <button
      type="button"
      class="capsule-btn"
      :title="isMacOS ? '命令面板 (⌘⇧P)' : '命令面板 (Ctrl+Shift+P)'"
      aria-label="命令面板"
      @click="emit('open-quick-open')"
    >
      <Terminal :size="14" aria-hidden="true" />
    </button>

    <button
      type="button"
      class="capsule-btn"
      :title="sourceMode ? '切换到所见即所得 (Ctrl+`)' : '切换到源码模式 (Ctrl+`)'"
      :aria-label="sourceMode ? '切换到所见即所得' : '切换到源码模式'"
      :aria-pressed="sourceMode"
      @click="emit('toggle-source-mode')"
    >
      <Eye v-if="sourceMode" :size="14" aria-hidden="true" />
      <Code2 v-else :size="14" aria-hidden="true" />
    </button>

    <button
      v-if="readOnly"
      type="button"
      class="capsule-btn text-amber-600 dark:text-amber-400"
      :title="readOnlyLocked
        ? '示例文档为只读,请使用「另存为」保存到工作区后再编辑'
        : diffViewActive
          ? 'diff 视图期间为只读'
          : '当前为阅读模式(只读),点击切换到可编辑 (Ctrl+Shift+R)'"
      aria-label="切换到可编辑"
      :aria-disabled="readOnlyLocked || diffViewActive"
      :aria-pressed="readOnly"
      :disabled="readOnlyLocked || diffViewActive"
      @click="emit('toggle-read-only')"
    >
      <PenOff :size="13" aria-hidden="true" />
    </button>

    <button
      type="button"
      class="capsule-btn px-1 tabular-nums"
      aria-haspopup="dialog"
      :aria-expanded="statsOpen"
      @click="toggleStats"
    >
      {{ fmt.format(stats.words) }} 字
    </button>

    <div
      v-if="statsOpen"
      class="absolute top-full right-0 z-30 mt-1.5 w-56 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-3)] p-3 text-left shadow-[var(--shadow-popover)]"
      role="dialog"
      aria-label="文档统计"
    >
      <div class="mb-2 text-xs font-semibold text-[var(--chrome-text-primary)]">文档统计</div>
      <dl class="space-y-1.5 text-xs">
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">字数</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ fmt.format(stats.words) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">字符数</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ fmt.format(stats.characters) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">段落数</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ fmt.format(stats.paragraphs) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">预计阅读</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">
            {{ stats.estimatedReadingMinutes === 0 ? '0 分钟' : `${fmt.format(stats.estimatedReadingMinutes)} 分钟` }}
          </dd>
        </div>
      </dl>
    </div>
  </div>

  <!-- Island 模式:画布右下悬浮状态胶囊 -->
  <div
    v-else-if="!settingsActive"
    class="status-capsule absolute right-3.5 bottom-3 z-10 flex items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-0)]/90 px-2.5 py-1 text-[11px] text-[var(--chrome-text-secondary)] shadow-[var(--shadow-card)] backdrop-blur-sm select-none"
    data-status-capsule
  >
    <button
      v-if="dirty && !autoSaveEnabled"
      type="button"
      class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-amber-600 transition-colors hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50 dark:text-amber-400"
      title="查看未保存修改的 diff（对比上一版本）"
      aria-label="查看未保存修改的 diff"
      @click="emit('open-unsaved-diff')"
    >
      <span class="size-1.5 rounded-full bg-amber-500" />
      <span>未保存</span>
    </button>

    <span v-if="dirty && !autoSaveEnabled" class="capsule-sep" aria-hidden="true">·</span>

    <button
      type="button"
      class="capsule-btn"
      :title="sourceMode ? '切换到所见即所得 (Ctrl+`)' : '切换到源码模式 (Ctrl+`)'"
      :aria-label="sourceMode ? '切换到所见即所得' : '切换到源码模式'"
      :aria-pressed="sourceMode"
      @click="emit('toggle-source-mode')"
    >
      <Eye v-if="sourceMode" :size="13" aria-hidden="true" />
      <Code2 v-else :size="13" aria-hidden="true" />
    </button>

    <button
      type="button"
      class="capsule-btn"
      :title="readOnlyLocked
        ? '示例文档为只读,请使用「另存为」保存到工作区后再编辑'
        : diffViewActive
          ? 'diff 视图期间为只读'
          : readOnly
            ? '切换到可编辑 (Ctrl+Shift+R)'
            : '切换到阅读模式(只读) (Ctrl+Shift+R)'"
      :aria-label="readOnly ? '切换到可编辑' : '切换到阅读模式'"
      :aria-disabled="readOnlyLocked || diffViewActive"
      :aria-pressed="readOnly"
      :disabled="readOnlyLocked || diffViewActive"
      @click="emit('toggle-read-only')"
    >
      <PenOff v-if="readOnly" :size="12" aria-hidden="true" />
      <PenLine v-else :size="12" aria-hidden="true" />
    </button>

    <span class="capsule-sep" aria-hidden="true">·</span>

    <button
      type="button"
      class="capsule-btn px-1 tabular-nums"
      aria-haspopup="dialog"
      :aria-expanded="statsOpen"
      @click="toggleStats"
    >
      {{ fmt.format(stats.words) }} 字
    </button>

    <span class="capsule-sep" aria-hidden="true">·</span>

    <span
      class="shrink-0 px-0.5 tabular-nums"
      :title="`行 ${fmt.format(cursor.line)}, 列 ${fmt.format(cursor.column)}`"
    >
      {{ fmt.format(cursor.line) }}:{{ fmt.format(cursor.column) }}
    </span>

    <div
      v-if="statsOpen"
      class="absolute right-0 bottom-9 z-30 w-56 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-3)] p-3 text-left shadow-[var(--shadow-popover)]"
      role="dialog"
      aria-label="文档统计"
    >
      <div class="mb-2 text-xs font-semibold text-[var(--chrome-text-primary)]">文档统计</div>
      <dl class="space-y-1.5 text-xs">
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">字数</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ fmt.format(stats.words) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">字符数</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ fmt.format(stats.characters) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">段落数</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ fmt.format(stats.paragraphs) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">预计阅读</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">
            {{ stats.estimatedReadingMinutes === 0 ? '0 分钟' : `${fmt.format(stats.estimatedReadingMinutes)} 分钟` }}
          </dd>
        </div>
      </dl>
    </div>
  </div>
</template>

<style scoped>
.status-capsule {
  font-family: var(--font-chrome-mono);
}

.capsule-sep {
  opacity: 0.45;
  user-select: none;
}

.capsule-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  border-radius: 9999px;
  padding: 0.125rem 0.25rem;
  transition: background-color 120ms ease, color 120ms ease;
}

.capsule-btn:not(:disabled):hover,
.capsule-btn:not(:disabled):focus-visible {
  background: var(--surface-hover);
  color: var(--chrome-text-active);
  outline: none;
}

.capsule-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}
</style>
