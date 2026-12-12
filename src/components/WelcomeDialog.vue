<script setup lang="ts">
// 空状态占位:无标签时作为编辑器主区域的填充,提供新建 / 打开 / 打开文件夹与最近文档入口。

import { computed } from 'vue'
import { FilePlusCorner, FileUp, FolderOpen } from '@lucide/vue'
import { useI18n } from '@/i18n'
import type { RecentFileEntry } from '@/stores/persistence'
import { basenameOfPath, normalizeDisplayPath, relativePathWithinRoot } from '@/utils/statusPath'

const { t } = useI18n()
const MAX_RECENT = 5
const MD_SUFFIX_RE = /\.(md|markdown|mdown|mkd|mkdown|mdwn|mdtxt|mdtext)$/i

const props = withDefaults(defineProps<{
  recentFiles?: readonly RecentFileEntry[]
  workspaceRoot?: string | null
}>(), {
  recentFiles: () => [],
  workspaceRoot: null,
})

defineEmits<{
  'create-blank': []
  'open-file': []
  'open-folder': []
  'open-recent': [path: string]
  'open-quick-open': []
}>()

interface RecentDisplayItem {
  path: string
  name: string
  dir: string
}

function formatRecentDir(fullPath: string, root: string | null): string {
  const rel = relativePathWithinRoot(fullPath, root)
  if (rel) {
    const idx = rel.lastIndexOf('/')
    return idx > 0 ? rel.slice(0, idx) : basenameOfPath(root ?? '')
  }
  const normalized = normalizeDisplayPath(fullPath)
  const parts = normalized.split('/').filter(Boolean)
  parts.pop()
  if (parts.length === 0) return ''
  return parts.slice(-2).join('/')
}

const recentItems = computed<RecentDisplayItem[]>(() =>
  props.recentFiles.slice(0, MAX_RECENT).map((entry) => {
    const base = basenameOfPath(entry.path)
    const stripped = base.replace(MD_SUFFIX_RE, '')
    return {
      path: entry.path,
      name: stripped || base,
      dir: formatRecentDir(entry.path, props.workspaceRoot),
    }
  }),
)

const hasRecent = computed(() => recentItems.value.length > 0)
</script>

<template>
  <div class="flex flex-1 min-w-0 items-center justify-center bg-[var(--surface-2)] px-6 py-10 select-none">
    <div
      class="w-full"
      :class="hasRecent ? 'max-w-[640px] grid grid-cols-1 sm:grid-cols-12 gap-9 items-start' : 'max-w-[290px]'"
    >
      <!-- 左栏：Velo 字标 + 启动动作 -->
      <div class="space-y-4" :class="hasRecent ? 'sm:col-span-5' : ''">
        <div class="px-3 text-base font-medium tracking-tight text-[var(--chrome-text-secondary)]/75">
          Velo
        </div>

        <div class="space-y-1">
          <button
            type="button"
            class="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover)]"
            @click="$emit('create-blank')"
          >
            <span class="flex items-center gap-2.5 text-sm font-medium text-[var(--chrome-text-active)]">
              <FilePlusCorner class="h-4 w-4 shrink-0 text-[var(--chrome-text-secondary)]" />
              {{ t('shell.welcome.newDoc') }}
            </span>
            <span class="text-xs tracking-[0.02em] text-[var(--chrome-text-secondary)]/70">
              Ctrl+N
            </span>
          </button>

          <button
            type="button"
            class="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover)]"
            @click="$emit('open-file')"
          >
            <span class="flex items-center gap-2.5 text-sm font-medium text-[var(--chrome-text-active)]">
              <FileUp class="h-4 w-4 shrink-0 text-[var(--chrome-text-secondary)]" />
              {{ t('shell.welcome.openFile') }}
            </span>
            <span class="text-xs tracking-[0.02em] text-[var(--chrome-text-secondary)]/70">
              Ctrl+O
            </span>
          </button>

          <button
            type="button"
            class="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover)]"
            @click="$emit('open-folder')"
          >
            <span class="flex items-center gap-2.5 text-sm font-medium text-[var(--chrome-text-active)]">
              <FolderOpen class="h-4 w-4 shrink-0 text-[var(--chrome-text-secondary)]" />
              {{ t('shell.welcome.openFolder') }}
            </span>
          </button>
        </div>
      </div>

      <!-- 右栏：最近打开 -->
      <div
        v-if="hasRecent"
        class="space-y-1.5 sm:col-span-7 sm:border-l sm:border-[var(--surface-border)] sm:pl-8"
      >
        <div class="px-3 pb-1 text-sm text-[var(--chrome-text-secondary)]/75">
          {{ t('shell.welcome.recent') }}
        </div>
        <div class="space-y-0.5">
          <button
            v-for="item in recentItems"
            :key="item.path"
            type="button"
            :title="item.path"
            class="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[var(--surface-hover)]"
            @click="$emit('open-recent', item.path)"
          >
            <span class="truncate text-sm text-[var(--chrome-text-primary)]">
              {{ item.name }}
            </span>
            <span
              v-if="item.dir"
              class="max-w-[160px] shrink-0 truncate text-xs text-[var(--chrome-text-secondary)]/65"
            >
              {{ item.dir }}
            </span>
          </button>

          <button
            v-if="workspaceRoot"
            type="button"
            class="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)]"
            @click="$emit('open-quick-open')"
          >
            <span>{{ t('shell.welcome.more') }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
