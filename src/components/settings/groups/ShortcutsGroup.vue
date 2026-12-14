<script setup lang="ts">
// 快捷键展示与编辑设置页
//
// 支持：
//   - 顶部搜索框按中文名 / 英文别名 / 键位文本实时过滤
//   - 按功能分组展示圆角卡片，支持单动作多键位纵向排列
//   - 点击快捷键胶囊进入录制态（Esc 取消，自动屏蔽 WebView 默认热键）
//   - 垃圾桶图标删除单条绑定、悬浮 + 追加绑定、冲突检测与一键替换、单条 / 全部恢复默认

import { computed, onBeforeUnmount, ref } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { Plus, RotateCcw, Search, Trash2, X } from '@lucide/vue'
import { useI18n } from '@/i18n'
import { useShortcutsStore } from '@/stores/shortcuts'
import {
  SHORTCUT_CATEGORIES,
  SHORTCUT_DEFS,
  formatShortcutLabel,
  formatShortcutTokens,
  keyboardEventToKeySpec,
  type ShortcutDef,
} from '@/utils/shortcuts'
import SettingsItem from '../SettingsItem.vue'
import SettingsSection from '../SettingsSection.vue'

interface RecordingTarget {
  actionId: string
  /** 非负整数表示替换指定下标；-1 表示追加新绑定 */
  index: number
}

interface ConflictPrompt {
  actionId: string
  index: number
  keySpec: string
  conflictActionId: string
  conflictLabel: string
}

const { t } = useI18n()
const shortcutsStore = useShortcutsStore()
const tauri = isTauri()

const searchQuery = ref('')
const searchInputRef = ref<HTMLInputElement | null>(null)
const recording = ref<RecordingTarget | null>(null)
const conflict = ref<ConflictPrompt | null>(null)

const visibleDefs = computed(() =>
  SHORTCUT_DEFS.filter(def => !def.tauriOnly || tauri),
)

function matchesQuery(def: ShortcutDef, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  if (t(def.labelKey).toLowerCase().includes(q)) return true
  if (def.keywords.some(kw => kw.toLowerCase().includes(q))) return true
  const keys = shortcutsStore.getBindings(def.id)
  if (keys.some(k => formatShortcutLabel(k).toLowerCase().includes(q) || k.toLowerCase().includes(q))) {
    return true
  }
  return false
}

const visibleGroups = computed(() => {
  const q = searchQuery.value
  return SHORTCUT_CATEGORIES
    .map(cat => ({
      category: cat,
      items: visibleDefs.value.filter(d => d.category === cat.id && matchesQuery(d, q)),
    }))
    .filter(g => g.items.length > 0)
})

const hasAnyMatch = computed(() => visibleGroups.value.length > 0)

function isRecordingSlot(actionId: string, index: number): boolean {
  return recording.value?.actionId === actionId && recording.value?.index === index
}

function stopRecording() {
  if (!recording.value) return
  recording.value = null
  shortcutsStore.isRecording = false
  window.removeEventListener('keydown', onRecordKeydown, true)
  window.removeEventListener('pointerdown', onOutsidePointerDown, true)
}

function startRecording(actionId: string, index: number) {
  conflict.value = null
  if (isRecordingSlot(actionId, index)) {
    stopRecording()
    return
  }
  recording.value = { actionId, index }
  shortcutsStore.isRecording = true
  window.addEventListener('keydown', onRecordKeydown, true)
  window.addEventListener('pointerdown', onOutsidePointerDown, true)
}

function applyRecordedKey(actionId: string, index: number, keySpec: string) {
  if (index >= 0) {
    shortcutsStore.replaceBinding(actionId, index, keySpec)
  }
  else {
    shortcutsStore.addBinding(actionId, keySpec)
  }
}

function onRecordKeydown(e: KeyboardEvent) {
  const target = recording.value
  if (!target) return

  e.preventDefault()
  e.stopPropagation()

  // 纯 Escape 取消录制（不关闭设置浮层）
  if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    stopRecording()
    return
  }

  const keySpec = keyboardEventToKeySpec(e)
  if (!keySpec) return

  const { actionId, index } = target
  stopRecording()

  const hit = shortcutsStore.findConflict(keySpec, actionId)
  if (hit) {
    conflict.value = {
      actionId,
      index,
      keySpec,
      conflictActionId: hit.id,
      conflictLabel: t(hit.labelKey),
    }
    return
  }

  applyRecordedKey(actionId, index, keySpec)
}

function onOutsidePointerDown(e: PointerEvent) {
  const el = e.target as HTMLElement | null
  if (el?.closest('[data-shortcut-pill]')) return
  stopRecording()
}

function confirmConflictReplace() {
  const c = conflict.value
  if (!c) return
  shortcutsStore.unbindKey(c.conflictActionId, c.keySpec)
  applyRecordedKey(c.actionId, c.index, c.keySpec)
  conflict.value = null
}

function dismissConflict() {
  conflict.value = null
}

function onRemoveBinding(actionId: string, index: number) {
  if (recording.value?.actionId === actionId) stopRecording()
  if (conflict.value?.actionId === actionId) conflict.value = null
  shortcutsStore.removeBinding(actionId, index)
}

function onResetAction(actionId: string) {
  if (recording.value?.actionId === actionId) stopRecording()
  if (conflict.value?.actionId === actionId) conflict.value = null
  shortcutsStore.resetAction(actionId)
}

function onResetAll() {
  stopRecording()
  conflict.value = null
  shortcutsStore.resetAll()
}

function clearSearch() {
  searchQuery.value = ''
  searchInputRef.value?.focus()
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && searchQuery.value) {
    e.preventDefault()
    clearSearch()
  }
}

onBeforeUnmount(() => {
  stopRecording()
})
</script>

<template>
  <div class="space-y-6" data-shortcut-group>
    <!-- 顶部快捷键搜索框 + 恢复默认按钮 -->
    <div class="flex items-center gap-2.5">
      <div class="relative min-w-0 flex-1">
        <Search
          :size="15"
          :stroke-width="1.75"
          class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[var(--chrome-text-secondary)]"
          aria-hidden="true"
        />
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          :placeholder="t('settings.shortcuts.searchPlaceholder')"
          :aria-label="t('settings.shortcuts.searchAria')"
          data-testid="shortcuts-search-input"
          class="h-10 w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-1)] pr-9 pl-10 text-[13px] text-[var(--chrome-text-active)] placeholder:text-[var(--chrome-text-secondary)] outline-none transition-colors focus:border-[var(--md-primary-color)] focus:bg-[var(--surface-2)]"
          @keydown="onSearchKeydown"
        >
        <button
          v-if="searchQuery"
          type="button"
          class="absolute top-1/2 right-2.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-pressed)] hover:text-[var(--chrome-text-active)]"
          :title="t('settings.clearSearchAria')"
          :aria-label="t('settings.clearSearchAria')"
          @click="clearSearch"
        >
          <X :size="12" :stroke-width="2.25" aria-hidden="true" />
        </button>
      </div>

      <button
        v-if="shortcutsStore.hasCustomizations"
        type="button"
        class="velo-text-btn gap-1.5"
        data-testid="shortcuts-reset-all"
        @click="onResetAll"
      >
        <RotateCcw :size="13" :stroke-width="2" aria-hidden="true" />
        <span>{{ t('common.resetDefault') }}</span>
      </button>
    </div>

    <!-- 空态 -->
    <div
      v-if="!hasAnyMatch"
      class="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-1)] py-10 text-center text-[13px] text-[var(--chrome-text-secondary)]"
      data-testid="shortcuts-empty"
    >
      {{ t('settings.shortcuts.empty') }}
    </div>

    <!-- 分组快捷键卡片 -->
    <SettingsSection
      v-for="group in visibleGroups"
      :key="group.category.id"
      :title="t(group.category.titleKey)"
    >
      <SettingsItem
        v-for="def in group.items"
        :key="def.id"
        :label="t(def.labelKey)"
        :keywords="[...def.keywords, '快捷键', 'shortcut']"
        variant="block"
      >
        <div
          class="group px-4 py-3"
          :data-testid="`shortcut-row-${def.id}`"
        >
          <div class="flex min-h-[30px] items-center justify-between gap-4">
            <!-- 左侧动作名称 + 已修改复位入口 -->
            <div class="flex min-w-0 items-center gap-2">
              <span class="velo-setting-label truncate">{{ t(def.labelKey) }}</span>
              <button
                v-if="shortcutsStore.isModified(def.id)"
                type="button"
                class="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-active)]"
                :title="t('settings.shortcuts.resetDefaultTitle')"
                :aria-label="t('settings.shortcuts.resetDefaultAria', { label: t(def.labelKey) })"
                :data-testid="`shortcut-reset-${def.id}`"
                @click="onResetAction(def.id)"
              >
                <RotateCcw :size="12" :stroke-width="2" aria-hidden="true" />
              </button>
            </div>

            <!-- 右侧键位胶囊列表（支持多绑定纵向堆叠） -->
            <div class="flex shrink-0 flex-col items-end gap-1.5">
              <template v-if="shortcutsStore.getBindings(def.id).length > 0">
                <div
                  v-for="(keySpec, idx) in shortcutsStore.getBindings(def.id)"
                  :key="`${def.id}-${idx}-${keySpec}`"
                  class="flex items-center gap-1.5"
                >
                  <!-- 悬浮追加按钮仅挂在首行左侧，避免多行重复 -->
                  <button
                    v-if="idx === 0 && shortcutsStore.getBindings(def.id).length < 3 && !isRecordingSlot(def.id, -1)"
                    type="button"
                    class="flex size-6 items-center justify-center rounded-md text-[var(--chrome-text-secondary)] opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-active)]"
                    :title="t('settings.shortcuts.addTitle')"
                    :aria-label="t('settings.shortcuts.addAria', { label: t(def.labelKey) })"
                    :data-testid="`shortcut-add-${def.id}`"
                    @click="startRecording(def.id, -1)"
                  >
                    <Plus :size="13" :stroke-width="2" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    data-shortcut-pill
                    :data-testid="`shortcut-pill-${def.id}-${idx}`"
                    class="inline-flex min-h-[28px] items-center gap-1 rounded-full border px-3 py-0.5 text-xs font-medium transition-colors"
                    :class="isRecordingSlot(def.id, idx)
                      ? 'border-[var(--md-primary-color)] bg-[var(--surface-2)] text-[var(--md-primary-color)] ring-2 ring-[var(--md-primary-color)]/20'
                      : 'border-[var(--surface-border)] bg-[var(--surface-1)] text-[var(--chrome-text-primary)] hover:border-[var(--chrome-text-secondary)] hover:bg-[var(--surface-hover)]'"
                    :title="isRecordingSlot(def.id, idx) ? t('settings.shortcuts.recordingHint') : t('settings.shortcuts.clickToEdit')"
                    @click="startRecording(def.id, idx)"
                  >
                    <template v-if="isRecordingSlot(def.id, idx)">
                      <span>{{ t('settings.shortcuts.pressKey') }}</span>
                    </template>
                    <template v-else>
                      <template v-for="(tok, tIdx) in formatShortcutTokens(keySpec)" :key="tIdx">
                        <span v-if="tIdx > 0" class="text-[var(--chrome-text-secondary)]">+</span>
                        <span>{{ tok }}</span>
                      </template>
                    </template>
                  </button>

                  <button
                    type="button"
                    class="flex size-7 items-center justify-center rounded-md text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-red-500 dark:hover:text-red-400"
                    :title="t('settings.shortcuts.removeTitle')"
                    :aria-label="t('settings.shortcuts.removeAria', { label: t(def.labelKey), key: formatShortcutLabel(keySpec) })"
                    :data-testid="`shortcut-delete-${def.id}-${idx}`"
                    @click="onRemoveBinding(def.id, idx)"
                  >
                    <Trash2 :size="14" :stroke-width="1.75" aria-hidden="true" />
                  </button>
                </div>
              </template>

              <!-- 追加录制中的占位胶囊 -->
              <div
                v-if="isRecordingSlot(def.id, -1)"
                class="flex items-center gap-1.5"
              >
                <button
                  type="button"
                  data-shortcut-pill
                  :data-testid="`shortcut-recording-add-${def.id}`"
                  class="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-[var(--md-primary-color)] bg-[var(--surface-2)] px-3 py-0.5 text-xs font-medium text-[var(--md-primary-color)] ring-2 ring-[var(--md-primary-color)]/20"
                  @click="stopRecording()"
                >
                  {{ t('settings.shortcuts.pressKey') }}
                </button>
                <span class="size-7 shrink-0" aria-hidden="true" />
              </div>

              <!-- 未绑定时的录制入口 -->
              <div
                v-else-if="shortcutsStore.getBindings(def.id).length === 0"
                class="flex items-center gap-1.5"
              >
                <button
                  type="button"
                  data-shortcut-pill
                  :data-testid="`shortcut-unbound-${def.id}`"
                  class="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-dashed border-[var(--surface-border)] bg-transparent px-3 py-0.5 text-xs text-[var(--chrome-text-secondary)] transition-colors hover:border-[var(--chrome-text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-primary)]"
                  @click="startRecording(def.id, -1)"
                >
                  {{ t('settings.shortcuts.clickToRecord') }}
                </button>
                <span class="size-7 shrink-0" aria-hidden="true" />
              </div>
            </div>
          </div>

          <!-- 冲突提示条 -->
          <div
            v-if="conflict && conflict.actionId === def.id"
            class="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-[var(--chrome-text-primary)]"
            data-testid="shortcut-conflict-banner"
          >
            <span>
              {{ t('settings.shortcuts.conflictMessage', { key: formatShortcutLabel(conflict.keySpec), label: conflict.conflictLabel }) }}
            </span>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="rounded-md bg-[var(--md-primary-color)] px-2.5 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90"
                data-testid="shortcut-conflict-replace"
                @click="confirmConflictReplace"
              >
                {{ t('common.replace') }}
              </button>
              <button
                type="button"
                class="rounded-md border border-[var(--surface-border)] bg-[var(--surface-2)] px-2.5 py-1 text-xs text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
                data-testid="shortcut-conflict-cancel"
                @click="dismissConflict"
              >
                {{ t('common.cancel') }}
              </button>
            </div>
          </div>
        </div>
      </SettingsItem>
    </SettingsSection>
  </div>
</template>
