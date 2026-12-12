<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '@/i18n'
import { useEditorStore } from '@/stores/editor'
import { useDocumentStore } from '@/stores/document'
import SettingsItem from '../SettingsItem.vue'
import SettingsSection from '../SettingsSection.vue'
import VeloSelect from '../VeloSelect.vue'

const { t } = useI18n()
const store = useEditorStore()
const documentStore = useDocumentStore()

// 简体中文与 English 始终以原语言名称显示，防止误切外语后找不到切回入口
const localeOptions = computed(() => [
  { value: 'system', label: t('settings.general.languageSystem') },
  { value: 'zh-CN', label: '简体中文' }, // i18n-ignore
  { value: 'en-US', label: 'English' },
])

const startupModeOptions = [
  { value: 'last-file', label: '上次打开的文件' },
  { value: 'new-doc', label: '新文档' },
]
</script>

<template>
  <div class="space-y-6">
    <SettingsSection :title="t('settings.general.languageSection')">
      <SettingsItem
        :label="t('settings.general.language')"
        :hint="t('settings.general.languageHint')"
        :keywords="['language', 'locale', 'i18n', '语言', '中文', '英文', 'english']"
      >
        <VeloSelect
          v-model="store.locale"
          :options="localeOptions"
          :aria-label="t('settings.general.language')"
        />
      </SettingsItem>
    </SettingsSection>

    <SettingsSection title="启动与保存">
      <SettingsItem
        label="启动时打开"
        hint="选择每次启动 Velo 时的默认文档状态"
        :keywords="['startup', '启动', 'open', '常规']"
      >
        <VeloSelect
          v-model="store.startupMode"
          :options="startupModeOptions"
          aria-label="启动时打开"
        />
      </SettingsItem>

      <SettingsItem
        label="自动保存"
        hint="编辑内容后自动写入磁盘，无需手动保存"
        :keywords="['auto', 'save', '自动', '保存']"
        clickable
      >
        <input
          v-model="documentStore.autoSaveEnabled"
          type="checkbox"
          role="switch"
          class="velo-switch"
        >
      </SettingsItem>

      <SettingsItem
        label="失焦保存"
        hint="切换标签或窗口失去焦点时自动保存当前文档"
        :keywords="['blur', 'focus', 'save', '失焦', '保存']"
        clickable
      >
        <input
          v-model="documentStore.autoSaveOnBlur"
          type="checkbox"
          role="switch"
          class="velo-switch"
        >
      </SettingsItem>
    </SettingsSection>

    <SettingsSection title="导航显示">
      <SettingsItem
        label="面包屑导航"
        hint="在编辑器顶部显示当前文件与标题层级路径"
        :keywords="['breadcrumb', '面包屑', '导航', '标题']"
        clickable
      >
        <input
          v-model="store.showBreadcrumbs"
          type="checkbox"
          role="switch"
          class="velo-switch"
        >
      </SettingsItem>
    </SettingsSection>
  </div>
</template>
