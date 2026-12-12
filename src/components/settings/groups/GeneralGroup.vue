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

const startupModeOptions = computed(() => [
  { value: 'last-file', label: t('settings.general.startupLastFile') },
  { value: 'new-doc', label: t('settings.general.startupNewDoc') },
])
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

    <SettingsSection :title="t('settings.general.startupSaveSection')">
      <SettingsItem
        :label="t('settings.general.startupOpen')"
        :hint="t('settings.general.startupOpenHint')"
        :keywords="['startup', '启动', 'open', '常规']"
      >
        <VeloSelect
          v-model="store.startupMode"
          :options="startupModeOptions"
          :aria-label="t('settings.general.startupOpen')"
        />
      </SettingsItem>

      <SettingsItem
        :label="t('settings.general.autoSave')"
        :hint="t('settings.general.autoSaveHint')"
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
        :label="t('settings.general.autoSaveOnBlur')"
        :hint="t('settings.general.autoSaveOnBlurHint')"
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

    <SettingsSection :title="t('settings.general.navigationSection')">
      <SettingsItem
        :label="t('settings.general.breadcrumbs')"
        :hint="t('settings.general.breadcrumbsHint')"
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
