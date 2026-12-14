<script setup lang="ts">
// 右下悬浮状态胶囊(替代旧底部通栏 StatusBar 右侧区段):
// 收纳未保存 Diff 入口 / 源码模式切换 / 阅读只读锁 / 字数统计浮层。
// 工作区切换已迁至 Sidebar 底栏。

import { computed, onBeforeUnmount, ref } from 'vue'
import { Code2, Eye, PenLine, PenOff, Terminal } from '@lucide/vue'
import { useI18n, formatNumber } from '@/i18n'
import { computeDocumentStats } from '@/utils/documentStats'

const props = withDefaults(defineProps<{
  content: string
  dirty: boolean
  /** 自动保存模式 —— 不显示「未保存」标记，避免 save() 推进基线导致 dirty 闪烁 */
  autoSaveEnabled: boolean
  sourceMode: boolean
  readOnly: boolean
  readOnlyLocked: boolean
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

const { t } = useI18n()
const statsOpen = ref(false)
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
    v-if="variant === 'zen-header'"
    class="status-capsule relative flex shrink-0 items-center gap-1.5 text-xs text-[var(--chrome-text-secondary)] select-none"
    data-status-capsule
    data-testid="zen-status-bar"
  >
    <button
      type="button"
      class="capsule-btn"
      :title="isMacOS ? t('shell.statusCapsule.commandPaletteMac') : t('shell.statusCapsule.commandPaletteWin')"
      :aria-label="t('shell.statusCapsule.commandPaletteAria')"
      @click="emit('open-quick-open')"
    >
      <Terminal :size="14" aria-hidden="true" />
    </button>

    <button
      type="button"
      class="capsule-btn"
      :title="sourceMode ? t('shell.statusCapsule.switchToWysiwygTitle') : t('shell.statusCapsule.switchToSourceTitle')"
      :aria-label="sourceMode ? t('shell.statusCapsule.switchToWysiwygAria') : t('shell.statusCapsule.switchToSourceAria')"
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
        ? t('shell.statusCapsule.sampleReadOnlyTitle')
        : diffViewActive
          ? t('shell.statusCapsule.diffReadOnlyTitle')
          : t('shell.statusCapsule.readingModeClickToEditTitle')"
      :aria-label="t('shell.statusCapsule.switchToEditableAria')"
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
      {{ t('shell.statusCapsule.wordCount', { count: stats.words, formatted: formatNumber(stats.words) }) }}
    </button>

    <div
      v-if="statsOpen"
      class="absolute top-full right-0 z-30 mt-1.5 min-w-56 w-max rounded-xl border border-[var(--surface-border)] bg-[var(--surface-3)] p-3 text-left shadow-[var(--shadow-popover)]"
      role="dialog"
      :aria-label="t('shell.statusCapsule.statsTitle')"
    >
      <div class="mb-2 text-xs font-semibold text-[var(--chrome-text-primary)]">{{ t('shell.statusCapsule.statsTitle') }}</div>
      <dl class="space-y-1.5 text-xs">
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsWords') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ formatNumber(stats.words) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsChars') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ formatNumber(stats.characters) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsParagraphs') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ formatNumber(stats.paragraphs) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsReadingTime') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">
            {{ t('shell.statusCapsule.minutes', { count: stats.estimatedReadingMinutes, formatted: formatNumber(stats.estimatedReadingMinutes) }) }}
          </dd>
        </div>
      </dl>
    </div>
  </div>

  <!-- Island 模式:画布右下悬浮状态胶囊 -->
  <div
    v-else
    class="status-capsule absolute right-3.5 bottom-3 z-10 flex items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-0)]/90 px-2.5 py-1 text-[11px] text-[var(--chrome-text-secondary)] shadow-[var(--shadow-card)] backdrop-blur-sm select-none"
    data-status-capsule
  >
    <button
      v-if="dirty && !autoSaveEnabled"
      type="button"
      class="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-amber-600 transition-colors hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50 dark:text-amber-400"
      :title="t('shell.statusCapsule.unsavedDiffTitle')"
      :aria-label="t('shell.statusCapsule.unsavedDiffAria')"
      @click="emit('open-unsaved-diff')"
    >
      <span class="size-1.5 rounded-full bg-amber-500" />
      <span>{{ t('shell.statusCapsule.unsaved') }}</span>
    </button>

    <span v-if="dirty && !autoSaveEnabled" class="capsule-sep" aria-hidden="true">·</span>

    <button
      type="button"
      class="capsule-btn"
      :title="sourceMode ? t('shell.statusCapsule.switchToWysiwygTitle') : t('shell.statusCapsule.switchToSourceTitle')"
      :aria-label="sourceMode ? t('shell.statusCapsule.switchToWysiwygAria') : t('shell.statusCapsule.switchToSourceAria')"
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
        ? t('shell.statusCapsule.sampleReadOnlyTitle')
        : diffViewActive
          ? t('shell.statusCapsule.diffReadOnlyTitle')
          : readOnly
            ? t('shell.statusCapsule.switchToEditableTitle')
            : t('shell.statusCapsule.switchToReadingTitle')"
      :aria-label="readOnly ? t('shell.statusCapsule.switchToEditableAria') : t('shell.statusCapsule.switchToReadingAria')"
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
      {{ t('shell.statusCapsule.wordCount', { count: stats.words, formatted: formatNumber(stats.words) }) }}
    </button>

    <div
      v-if="statsOpen"
      class="absolute right-0 bottom-9 z-30 min-w-56 w-max rounded-xl border border-[var(--surface-border)] bg-[var(--surface-3)] p-3 text-left shadow-[var(--shadow-popover)]"
      role="dialog"
      :aria-label="t('shell.statusCapsule.statsTitle')"
    >
      <div class="mb-2 text-xs font-semibold text-[var(--chrome-text-primary)]">{{ t('shell.statusCapsule.statsTitle') }}</div>
      <dl class="space-y-1.5 text-xs">
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsWords') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ formatNumber(stats.words) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsChars') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ formatNumber(stats.characters) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsParagraphs') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">{{ formatNumber(stats.paragraphs) }}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-[var(--chrome-text-secondary)]">{{ t('shell.statusCapsule.statsReadingTime') }}</dt>
          <dd class="tabular-nums text-[var(--chrome-text-active)]">
            {{ t('shell.statusCapsule.minutes', { count: stats.estimatedReadingMinutes, formatted: formatNumber(stats.estimatedReadingMinutes) }) }}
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
  white-space: nowrap;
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
