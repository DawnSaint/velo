<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { relaunch } from '@tauri-apps/plugin-process'
import { useI18n, interpolateSegments } from '@/i18n'
import SettingsItem from '../SettingsItem.vue'
import SettingsSection from '../SettingsSection.vue'
import { useUpdater } from '@/composables/useUpdater'
import { useSystemStore } from '@/stores/system'
import { useDocumentStore } from '@/stores/document'
import { useNotifyStore } from '@/stores/notify'
import { renderMarkdown } from '@/lib/renderMarkdown'

const { t, locale } = useI18n()
const appVersion = ref('')

const tauri = isTauri()
const platform = computed<'windows' | 'macos' | 'linux' | 'none'>(() => {
  if (!tauri) return 'none'
  const ua = navigator.userAgent
  if (/Win/.test(ua)) return 'windows'
  if (/Mac/.test(ua)) return 'macos'
  if (/Linux/.test(ua)) return 'linux'
  return 'none'
})

const hasSystemIntegration = computed(() => platform.value === 'windows' || platform.value === 'linux')

const folderMenuOn = ref(true)
const mdMenuOn = ref(true)

async function refreshShellState() {
  if (platform.value === 'none') return
  try {
    const state = await invoke<{ folder_menu: boolean, md_menu: boolean }>('shell_integration_state')
    folderMenuOn.value = state.folder_menu
    mdMenuOn.value = state.md_menu
  } catch (e) {
    console.warn('[settings] 读取 shell 状态失败', e)
  }
}

async function toggleFolderMenu() {
  try {
    await invoke('set_shell_integration', { kind: 'folder', enabled: folderMenuOn.value, locale: locale.value })
  } catch (e) {
    console.warn('[settings] 切换文件夹菜单失败', e)
  }
}

async function toggleMdMenu() {
  try {
    await invoke('set_shell_integration', { kind: 'md', enabled: mdMenuOn.value, locale: locale.value })
  } catch (e) {
    console.warn('[settings] 切换 .md 菜单失败', e)
  }
}

async function openDefaultApps() {
  if (platform.value !== 'windows') return
  try {
    await invoke('open_default_apps_settings')
  } catch (e) {
    console.warn('[settings] 打开默认应用设置失败', e)
  }
}

const gpuAccelOn = ref(true)
const notify = useNotifyStore()

async function refreshGpuAccelState() {
  if (platform.value !== 'windows') return
  try {
    gpuAccelOn.value = await invoke<boolean>('gpu_accel_state')
  } catch (e) {
    console.warn('[settings] 读取 GPU 加速状态失败', e)
  }
}

async function relaunchApp() {
  try {
    const documentStore = useDocumentStore()
    if (documentStore.tabs.some(t => t.dirty)) {
      await documentStore.saveAllDrafts().catch(() => {})
    }
    await relaunch()
  } catch (e) {
    notify.error(t('settings.system.relaunchFailed', { error: String(e) }))
  }
}

async function toggleGpuAccel() {
  try {
    await invoke('set_gpu_accel', { enabled: gpuAccelOn.value })
    notify.info(
      interpolateSegments(t('settings.system.gpuRestartNotice'), {
        restart: { label: t('settings.system.restartNow'), onClick: () => { void relaunchApp() } },
      }),
      8000,
    )
  } catch (e) {
    console.warn('[settings] 切换 GPU 加速失败', e)
  }
}

// ========== 自动更新 ==========
const systemStore = useSystemStore()
const {
  status: updateStatus,
  updateInfo,
  downloadProgress,
  downloadSpeed,
  checkForUpdate,
  startDownload,
  installNow,
  dismissUpdate,
} = useUpdater()

async function onCheckUpdate() {
  await checkForUpdate(false)
}

const releaseNotesHtml = computed(() => {
  if (!updateInfo.value?.body) return ''
  return renderMarkdown(updateInfo.value.body)
})

async function onStartDownload() {
  await startDownload()
}

async function onInstallNow() {
  await installNow()
}

onMounted(async () => {
  if (tauri) {
    try {
      appVersion.value = await getVersion()
    } catch (e) {
      console.warn('[settings] 读取版本号失败', e)
    }
  }
  await refreshShellState()
  await refreshGpuAccelState()
})
</script>

<template>
  <div class="space-y-6">
    <!-- 版本与更新 -->
    <SettingsSection v-if="tauri" :title="t('settings.system.versionUpdateSection')">
      <SettingsItem
        :label="t('settings.system.versionInfo')"
        :hint="appVersion ? t('settings.system.installedVersion', { version: appVersion }) : t('settings.system.readingVersion')"
        :keywords="['version', '版本', 'update', '更新', '检查', 'current', '关于']"
      >
        <button
          type="button"
          class="velo-text-btn"
          :disabled="updateStatus === 'checking' || updateStatus === 'downloading' || updateStatus === 'installing'"
          @click="onCheckUpdate"
        >
          {{ updateStatus === 'checking' ? t('settings.system.checking') : t('settings.system.checkUpdate') }}
        </button>
      </SettingsItem>

      <SettingsItem
        :label="t('settings.system.autoUpdate')"
        :hint="t('settings.system.autoUpdateHint')"
        :keywords="['auto', 'update', '自动', '更新', '下载', '升级', '版本']"
        clickable
      >
        <input
          v-model="systemStore.autoUpdateEnabled"
          type="checkbox"
          role="switch"
          class="velo-switch"
        >
      </SettingsItem>
    </SettingsSection>

    <!-- 静默检查失败不弹 toast，在设置面板留一行温和提示 -->
    <p
      v-if="tauri && updateStatus === 'error'"
      class="-mt-3 px-1 text-xs text-[var(--chrome-text-secondary)]"
    >
      {{ t('settings.system.checkFailedHint') }}
    </p>

    <!-- 发现新版本更新卡片 -->
    <div
      v-if="tauri && updateInfo && ['available', 'downloading', 'downloaded', 'installing'].includes(updateStatus)"
      class="-mt-2 rounded-xl border p-4"
      :class="updateStatus === 'downloaded'
        ? 'border-green-500/30 bg-green-500/5'
        : 'border-[var(--md-primary-color)]/30 bg-[var(--md-primary-color)]/5'"
    >
      <div class="flex items-center gap-2 text-[13px] font-medium text-[var(--chrome-text-active)]">
        {{ updateStatus === 'downloaded'
          ? t('settings.system.downloadedTitle', { version: updateInfo.version })
          : t('settings.system.availableTitle', { version: updateInfo.version }) }}
      </div>
      <div v-if="releaseNotesHtml" class="release-notes mt-2 text-xs text-[var(--chrome-text-secondary)]" v-html="releaseNotesHtml" />
      <div class="mt-3 flex items-center gap-2.5">
        <button
          v-if="updateStatus === 'available'"
          type="button"
          class="velo-text-btn"
          @click="onStartDownload"
        >
          {{ t('settings.system.downloadAndInstall') }}
        </button>
        <template v-else-if="updateStatus === 'downloaded'">
          <button
            type="button"
            class="velo-text-btn"
            @click="onInstallNow"
          >
            {{ t('settings.system.installNow') }}
          </button>
          <button
            type="button"
            class="velo-text-btn opacity-70"
            @click="dismissUpdate"
          >
            {{ t('settings.system.later') }}
          </button>
        </template>
        <button
          v-else-if="updateStatus === 'installing'"
          type="button"
          class="velo-text-btn"
          disabled
        >
          {{ t('settings.system.installing') }}
        </button>
      </div>
      <div v-if="updateStatus === 'downloading'" class="mt-3">
        <div class="flex items-center justify-between text-xs text-[var(--chrome-text-secondary)]">
          <span>{{ t('settings.system.downloadingProgress', { progress: downloadProgress }) }}</span>
          <span v-if="downloadSpeed">{{ downloadSpeed }}</span>
        </div>
        <div class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
          <div
            class="h-full rounded-full bg-[var(--md-primary-color)] transition-all duration-150"
            :style="{ width: `${downloadProgress}%` }"
          />
        </div>
      </div>
    </div>

    <!-- 系统集成（Windows / Linux） -->
    <SettingsSection v-if="hasSystemIntegration" :title="t('settings.system.integrationSection')">
      <SettingsItem
        v-if="platform === 'windows'"
        :label="t('settings.system.defaultApp')"
        :hint="t('settings.system.defaultAppHint')"
        :keywords="['default', 'app', '默认', '程序']"
      >
        <button
          type="button"
          class="velo-text-btn"
          @click="openDefaultApps"
        >
          {{ t('settings.system.setAsDefault') }}
        </button>
      </SettingsItem>

      <SettingsItem
        v-if="platform !== 'macos'"
        :label="t('settings.system.folderContextMenu')"
        :hint="t('settings.system.folderContextMenuHint')"
        :keywords="['folder', 'context', 'menu', '右键', '文件夹']"
        clickable
      >
        <input
          v-model="folderMenuOn"
          type="checkbox"
          role="switch"
          class="velo-switch"
          @change="toggleFolderMenu"
        >
      </SettingsItem>

      <SettingsItem
        v-if="platform === 'windows'"
        :label="t('settings.system.mdContextMenu')"
        :hint="t('settings.system.mdContextMenuHint')"
        :keywords="['md', 'context', 'menu', '右键']"
        clickable
      >
        <input
          v-model="mdMenuOn"
          type="checkbox"
          role="switch"
          class="velo-switch"
          @change="toggleMdMenu"
        >
      </SettingsItem>

      <SettingsItem
        v-if="platform === 'windows'"
        :label="t('settings.system.gpuAccel')"
        :hint="t('settings.system.gpuAccelHint')"
        :keywords="['gpu', 'hardware', 'acceleration', 'graphics', '图形', '加速', '硬件']"
        clickable
      >
        <input
          v-model="gpuAccelOn"
          type="checkbox"
          role="switch"
          class="velo-switch"
          @change="toggleGpuAccel"
        >
      </SettingsItem>
    </SettingsSection>
  </div>
</template>

<style scoped>
.release-notes :deep() {
  & p {
    margin: 0.25rem 0;
    line-height: 1.5;
  }

  & h3 {
    margin: 0.5rem 0 0.25rem;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--md-primary-color);
  }

  & h4 {
    margin: 0.5rem 0 0.25rem;
    font-size: 0.75rem;
    font-weight: 600;
  }

  & ul {
    margin: 0.25rem 0;
    padding-left: 1.1rem;
    list-style: disc;
  }

  & ol {
    margin: 0.25rem 0;
    padding-left: 1.1rem;
    list-style: decimal;
  }

  & li {
    margin: 0.15rem 0;
    line-height: 1.5;
  }

  & li > p {
    margin: 0;
    display: inline;
  }

  & code {
    padding: 0.1rem 0.25rem;
    border-radius: 3px;
    background: color-mix(in srgb, currentColor 7%, transparent);
    font-size: 0.7rem;
    font-family: var(--font-mono, monospace);
  }

  & a {
    color: var(--md-primary-color);
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }

  & hr {
    margin: 0.5rem 0;
    border: none;
    border-top: 1px solid var(--surface-border);
  }
}
</style>
