<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { relaunch } from '@tauri-apps/plugin-process'
import SettingsItem from '../SettingsItem.vue'
import SettingsSection from '../SettingsSection.vue'
import { useUpdater } from '@/composables/useUpdater'
import { useSystemStore } from '@/stores/system'
import { useDocumentStore } from '@/stores/document'
import { useNotifyStore } from '@/stores/notify'
import { renderMarkdown } from '@/lib/renderMarkdown'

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
    await invoke('set_shell_integration', { kind: 'folder', enabled: folderMenuOn.value })
  } catch (e) {
    console.warn('[settings] 切换文件夹菜单失败', e)
  }
}

async function toggleMdMenu() {
  try {
    await invoke('set_shell_integration', { kind: 'md', enabled: mdMenuOn.value })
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
    notify.error(`重启失败: ${e}`)
  }
}

async function toggleGpuAccel() {
  try {
    await invoke('set_gpu_accel', { enabled: gpuAccelOn.value })
    notify.info([
      'GPU 加速设置已更改，',
      { label: '立即重启', onClick: () => { void relaunchApp() } },
      '后生效',
    ], 8000)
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
    <SettingsSection v-if="tauri" title="版本与更新">
      <SettingsItem
        label="版本信息"
        :hint="appVersion ? `当前已安装 Velo v${appVersion}` : '读取版本信息中…'"
        :keywords="['version', '版本', 'update', '更新', '检查', 'current', '关于']"
      >
        <button
          type="button"
          class="velo-text-btn"
          :disabled="updateStatus === 'checking' || updateStatus === 'downloading' || updateStatus === 'installing'"
          @click="onCheckUpdate"
        >
          {{ updateStatus === 'checking' ? '检查中…' : '检查更新' }}
        </button>
      </SettingsItem>

      <SettingsItem
        label="自动更新"
        hint="启动时自动检查并在后台下载新版本"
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
      更新检查未成功，可点击「检查更新」重试。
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
        {{ updateStatus === 'downloaded' ? `新版本 v${updateInfo.version} 已下载完成` : `发现新版本 v${updateInfo.version}` }}
      </div>
      <div v-if="releaseNotesHtml" class="release-notes mt-2 text-xs text-[var(--chrome-text-secondary)]" v-html="releaseNotesHtml" />
      <div class="mt-3 flex items-center gap-2.5">
        <button
          v-if="updateStatus === 'available'"
          type="button"
          class="velo-text-btn"
          @click="onStartDownload"
        >
          下载并安装
        </button>
        <template v-else-if="updateStatus === 'downloaded'">
          <button
            type="button"
            class="velo-text-btn"
            @click="onInstallNow"
          >
            立即安装
          </button>
          <button
            type="button"
            class="velo-text-btn opacity-70"
            @click="dismissUpdate"
          >
            稍后
          </button>
        </template>
        <button
          v-else-if="updateStatus === 'installing'"
          type="button"
          class="velo-text-btn"
          disabled
        >
          安装中…
        </button>
      </div>
      <div v-if="updateStatus === 'downloading'" class="mt-3">
        <div class="flex items-center justify-between text-xs text-[var(--chrome-text-secondary)]">
          <span>下载中 {{ downloadProgress }}%</span>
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
    <SettingsSection v-if="hasSystemIntegration" title="系统集成">
      <SettingsItem
        v-if="platform === 'windows'"
        label="Markdown 默认程序"
        hint="前往系统设置将 Velo 设为 .md 文件的默认打开方式"
        :keywords="['default', 'app', '默认', '程序']"
      >
        <button
          type="button"
          class="velo-text-btn"
          @click="openDefaultApps"
        >
          设为默认…
        </button>
      </SettingsItem>

      <SettingsItem
        v-if="platform !== 'macos'"
        label="文件夹右键菜单"
        hint="在系统文件夹右键菜单中添加「在 Velo 中打开」"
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
        label="Markdown 文件右键菜单"
        hint="在 .md 文件右键菜单中添加「在 Velo 中编辑」"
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
        label="使用图形加速功能"
        hint="启用 GPU 硬件加速以提升渲染流畅度，切换后需重启生效"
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
