<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { currentLocale, useI18n } from '@/i18n'
import { useEditorStore } from '@/stores/editor'
import {
  BUNDLED_THEMES,
  CODE_THEME_PAIRS,
  NO_THEME,
  findCodeThemePair,
} from '@/lib/codeHighlight/codeBlockLangs'
import { THEME_PALETTES } from '@/lib/codeHighlight/themePalettes'
import {
  extractSystemFontFamily,
  fontStacks,
  getDefaultFontKeys,
  isFontAvailableOnPlatform,
  makeSystemFontKey,
  quoteFontFamily,
} from '@/utils/fontStacks'
import { currentPlatform } from '@/utils/platform'
import { listSystemFonts, type SystemFontInfo } from '@/tauri/fonts'
import SettingsItem from '../SettingsItem.vue'
import SettingsSection from '../SettingsSection.vue'
import VeloSelect, { type VeloSelectOption } from '../VeloSelect.vue'

const { t } = useI18n()
const store = useEditorStore()

const themeModeOptions = computed<{ value: 'system' | 'light' | 'dark', label: string }[]>(() => [
  { value: 'system', label: t('common.followSystem') },
  { value: 'light', label: t('settings.appearance.themeLight') },
  { value: 'dark', label: t('settings.appearance.themeDark') },
])

const shellLayoutOptions: {
  value: 'island' | 'zen'
  label: string
}[] = [
  {
    value: 'island',
    label: 'Island',
  },
  {
    value: 'zen',
    label: 'Zen',
  },
]

/* ---------- 字体选配 ---------- */
// 三类字体独立选择：拉丁（西文正文）/ 中日韩 / 等宽（代码）。
// 上半部分为跨平台精选预设，下半部分按槽位特征（latin / cjk / mono）过滤挂载本机系统字体。
const DEFAULT_FONT_KEYS = getDefaultFontKeys(currentPlatform)
const systemFonts = ref<SystemFontInfo[]>([])

onMounted(() => {
  void listSystemFonts().then((list) => {
    systemFonts.value = list
  })
})

/** 预设条目在各平台上对应的系统字体族名（用于系统字体分组去重，避免推荐项与系统项重复出现）。 */
const PRESET_EQUIVALENT_FAMILIES: Record<string, readonly string[]> = {
  songti: ['songti sc', 'stsong', 'simsun', 'nsimsun'],
  kaiti: ['kaiti sc', 'stkaiti', 'kaiti'],
  yahei: ['microsoft yahei'],
  pingfang: ['pingfang sc', 'pingfang tc'],
  sourcehans: ['noto sans sc', 'source han sans sc', 'noto sans cjk sc'],
}

function collectPresetFamilies(category: 'latin' | 'cjk' | 'mono', keys: string[]): Set<string> {
  const set = new Set<string>()
  const stacks = fontStacks[category] as Record<string, { stack: string }>
  for (const key of keys) {
    const aliases = PRESET_EQUIVALENT_FAMILIES[key]
    if (aliases) {
      for (const a of aliases) set.add(a)
    }
    const primary = stacks[key]?.stack.split(',')[0]?.trim().replace(/^["']|["']$/g, '').toLowerCase()
    if (primary) set.add(primary)
  }
  return set
}

function buildFontOptions(
  category: 'latin' | 'cjk' | 'mono',
  labels: Record<string, string>,
  currentValue: string,
): VeloSelectOption[] {
  const stacks = fontStacks[category]
  const defaultKey = DEFAULT_FONT_KEYS[category]
  const presetEntries = Object.entries(stacks)
    .filter(([key]) => key !== 'system' && isFontAvailableOnPlatform(category, key, currentPlatform))
    .sort(([a], [b]) => (a === defaultKey ? -1 : b === defaultKey ? 1 : 0))

  const dedupeFamilies = collectPresetFamilies(category, presetEntries.map(([k]) => k))
  const isZh = currentLocale.value.startsWith('zh')

  const matchedSystem = systemFonts.value.filter((f) => {
    if (dedupeFamilies.has(f.family.toLowerCase())) return false
    if (category === 'cjk') return f.hasCjk
    if (category === 'mono') return f.isMono
    // 西文字体槽位排除含 CJK 字形与等宽字体，防止中文字体混入西文栈截胡后续中文设置
    return f.hasLatin && !f.hasCjk && !f.isMono
  })

  const systemOptions: VeloSelectOption[] = matchedSystem.map((f) => {
    const displayLabel = isZh && f.localizedName ? f.localizedName : f.family
    const extraSearch = isZh && f.localizedName ? f.family : f.localizedName
    const quoted = quoteFontFamily(f.family)
    return {
      value: makeSystemFontKey(f.family),
      label: displayLabel,
      fontFamily: category === 'cjk'
        ? `${quoted}, sans-serif`
        : category === 'mono'
          ? `${quoted}, monospace`
          : `${quoted}, sans-serif`,
      searchText: extraSearch,
    }
  })

  // 当前已选中的 sys:<Family> 若尚未在列表中（异步加载前或跨机配置），兜底补一条防止回显错位
  const currentSysFamily = extractSystemFontFamily(currentValue)
  if (currentSysFamily && !systemOptions.some(o => o.value === currentValue)) {
    systemOptions.unshift({
      value: currentValue,
      label: currentSysFamily,
      fontFamily: quoteFontFamily(currentSysFamily),
    })
  }

  const hasGroups = systemOptions.length > 0
  const recGroup = hasGroups ? t('settings.appearance.fontGroupRecommended') : undefined
  const sysGroup = hasGroups ? t('settings.appearance.fontGroupSystem') : undefined

  const presetOptions: VeloSelectOption[] = presetEntries.map(([key, entry]) => ({
    value: key,
    label: labels[key] ?? key,
    fontFamily: entry.stack,
    group: recGroup,
    searchText: entry.stack,
  }))

  if (sysGroup) {
    for (const opt of systemOptions) opt.group = sysGroup
  }

  return [...presetOptions, ...systemOptions]
}

const latinFontOptions = computed(() => buildFontOptions('latin', {
  googlesans: 'Google Sans',
  georgia: 'Georgia',
  palatino: 'Palatino',
  charter: 'Charter',
  sfpro: 'SF Pro',
  cambria: 'Cambria',
  constantia: 'Constantia',
  segoe: 'Segoe UI',
  ubuntu: 'Ubuntu',
  notoserif: 'Noto Serif',
  dejavuserif: 'DejaVu Serif',
}, store.latinFont))

const cjkFontOptions = computed(() => buildFontOptions('cjk', {
  pingfang: 'PingFang SC',
  songti: t('settings.appearance.cjkFontSongti'),
  kaiti: t('settings.appearance.cjkFontKaiti'),
  yahei: t('settings.appearance.cjkFontYahei'),
  sourcehans: t('settings.appearance.cjkFontSourceHans'),
}, store.cjkFont))

const monoFontOptions = computed(() => buildFontOptions('mono', {
  googlesanscode: 'Google Sans Code',
  jetbrains: 'JetBrains Mono',
  consolas: 'Consolas',
  sfmono: 'SF Mono',
  menlo: 'Menlo',
  monaco: 'Monaco',
  cascadiacode: 'Cascadia Code',
  firacode: 'Fira Code',
  hack: 'Hack',
  ibmplexmono: 'IBM Plex Mono',
  inconsolata: 'Inconsolata',
  sourcecodepro: 'Source Code Pro',
}, store.monoFont))

const hasSystemFonts = computed(() => systemFonts.value.length > 0)

/* ---------- 代码块主题 ---------- */
// 从主题色板提取 4 个代表色(keyword / string / func / comment)作为色块预览
function themeSwatches(id: string): string[] {
  const p = THEME_PALETTES[id]
  if (!p) return []
  return [p.keyword, p.string, p.func, p.comment].filter(c => c)
}

const noThemeOption = computed<VeloSelectOption>(() => ({
  value: NO_THEME,
  label: t('settings.appearance.codeNoTheme'),
}))
const CUSTOM_PAIR_VALUE = '__custom__'

const isCustomCodeTheme = computed(() => {
  if (store.codeLightTheme === NO_THEME && store.codeDarkTheme === NO_THEME) return false
  return !findCodeThemePair(store.codeLightTheme, store.codeDarkTheme)
})

// 若当前持久化配置为非成对自定义组合（如老用户独立配置），默认进入自定义态
const customCodeThemeOpen = ref(isCustomCodeTheme.value)
const codeThemeSectionRef = ref<HTMLElement | null>(null)

const codeThemePairValue = computed<string>({
  get() {
    if (customCodeThemeOpen.value || isCustomCodeTheme.value) return CUSTOM_PAIR_VALUE
    if (store.codeLightTheme === NO_THEME && store.codeDarkTheme === NO_THEME) return NO_THEME
    const pair = findCodeThemePair(store.codeLightTheme, store.codeDarkTheme)
    return pair ? pair.id : CUSTOM_PAIR_VALUE
  },
  set(val) {
    if (val === CUSTOM_PAIR_VALUE) {
      const wasOpen = customCodeThemeOpen.value || isCustomCodeTheme.value
      customCodeThemeOpen.value = true
      if (!wasOpen) {
        void nextTick(() => {
          const el = codeThemeSectionRef.value
          if (!el) return
          let scroller: HTMLElement | null = el.parentElement
          while (scroller) {
            const { overflowY } = getComputedStyle(scroller)
            if ((overflowY === 'auto' || overflowY === 'scroll') && scroller.scrollHeight > scroller.clientHeight) {
              scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' })
              return
            }
            scroller = scroller.parentElement
          }
          el.scrollIntoView({ behavior: 'smooth', block: 'end' })
        })
      }
      return
    }
    customCodeThemeOpen.value = false
    if (val === NO_THEME) {
      store.codeLightTheme = NO_THEME
      store.codeDarkTheme = NO_THEME
      return
    }
    const pair = CODE_THEME_PAIRS.find(p => p.id === val)
    if (!pair) return
    store.codeLightTheme = pair.light
    store.codeDarkTheme = pair.dark
  },
})

const pairThemeOptions = computed<VeloSelectOption[]>(() => {
  const isDark = store.darkMode
  return [
    noThemeOption.value,
    ...CODE_THEME_PAIRS.map(p => ({
      value: p.id,
      label: p.label,
      swatches: themeSwatches(isDark ? p.dark : p.light),
    })),
    {
      value: CUSTOM_PAIR_VALUE,
      label: t('common.custom'),
      swatches: isCustomCodeTheme.value
        ? themeSwatches(isDark ? store.codeDarkTheme : store.codeLightTheme)
        : undefined,
    },
  ]
})

const lightThemeOptions = computed<VeloSelectOption[]>(() => [
  noThemeOption.value,
  ...BUNDLED_THEMES.filter(th => th.type === 'light').map(th => ({
    value: th.id,
    label: th.displayName || th.id,
    swatches: themeSwatches(th.id),
  })),
])
const darkThemeOptions = computed<VeloSelectOption[]>(() => [
  noThemeOption.value,
  ...BUNDLED_THEMES.filter(th => th.type === 'dark').map(th => ({
    value: th.id,
    label: th.displayName || th.id,
    swatches: themeSwatches(th.id),
  })),
])
</script>

<template>
  <div class="space-y-6">
    <!-- 界面布局：Antigravity 风格双卡片单选 -->
    <SettingsSection :title="t('settings.appearance.layoutSection')" :card="false">
      <SettingsItem
        :label="t('settings.appearance.layoutSection')"
        variant="block"
        :keywords="['layout', 'shell', 'island', 'zen', '布局', '界面']"
      >
        <div class="grid grid-cols-2 gap-3">
          <button
            v-for="opt in shellLayoutOptions"
            :key="opt.value"
            type="button"
            class="layout-choice-card flex flex-col gap-3 rounded-xl border p-4 text-left transition-colors"
            :class="store.shellLayout === opt.value
              ? 'layout-choice-card--active'
              : 'border-[var(--surface-border)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] dark:bg-[var(--surface-3)]/40'"
            :aria-pressed="store.shellLayout === opt.value"
            @click="store.shellLayout = opt.value"
          >
            <!-- 缩略布局示意图 -->
            <div
              v-if="opt.value === 'island'"
              class="flex h-24 w-full gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-0)] p-2"
              aria-hidden="true"
            >
              <div class="w-1/4 rounded-md bg-[var(--surface-pressed)]" />
              <div class="flex flex-1 flex-col gap-1.5">
                <div class="flex gap-1">
                  <div class="h-2 w-1/3 rounded-sm bg-[var(--surface-2)]" />
                  <div class="h-2 w-1/4 rounded-sm bg-[var(--surface-hover)]" />
                </div>
                <div class="flex-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-2)] p-2">
                  <div class="h-1.5 w-2/5 rounded-full bg-[var(--surface-pressed)]" />
                  <div class="mt-1.5 h-1.5 w-3/4 rounded-full bg-[var(--surface-hover)]" />
                  <div class="mt-1 h-1.5 w-3/5 rounded-full bg-[var(--surface-hover)]" />
                </div>
              </div>
            </div>
            <div
              v-else
              class="relative flex h-24 w-full flex-col rounded-lg border border-[var(--surface-border)] bg-[var(--surface-2)] p-2"
              aria-hidden="true"
            >
              <div class="flex items-center justify-between px-0.5">
                <div class="h-1.5 w-1/3 rounded-full bg-[var(--surface-pressed)]" />
                <div class="h-1.5 w-1/6 rounded-full bg-[var(--surface-pressed)]" />
              </div>
              <div class="mx-auto my-auto flex w-3/5 flex-col gap-1.5">
                <div class="h-2 w-1/2 rounded-full bg-[var(--surface-pressed)]" />
                <div class="h-1.5 w-full rounded-full bg-[var(--surface-hover)]" />
                <div class="h-1.5 w-4/5 rounded-full bg-[var(--surface-hover)]" />
              </div>
              <div class="absolute top-6 bottom-2 left-2 w-1/4 rounded-md border border-[var(--surface-border)] bg-[var(--surface-1)]/95 shadow-xs" />
            </div>

            <div class="text-[13px] font-semibold text-[var(--chrome-text-active)]">
              {{ opt.label }}
            </div>
          </button>
        </div>
      </SettingsItem>
    </SettingsSection>

    <!-- 主题与配色 -->
    <SettingsSection :title="t('settings.appearance.themeSection')">
      <SettingsItem
        :label="t('settings.appearance.themeMode')"
        :hint="t('settings.appearance.themeModeHint')"
        :keywords="['dark', 'mode', '夜间', '深色', '浅色', 'theme', 'system', '系统', '跟随']"
      >
        <div
          class="inline-flex items-center rounded-full border border-[var(--surface-border)] bg-[var(--surface-1)] p-0.5 dark:bg-[var(--surface-0)]"
          role="radiogroup"
          :aria-label="t('settings.appearance.themeMode')"
        >
          <button
            v-for="opt in themeModeOptions"
            :key="opt.value"
            type="button"
            role="radio"
            :aria-checked="store.themeMode === opt.value"
            class="rounded-full px-3 py-1 text-xs transition-colors"
            :class="store.themeMode === opt.value
              ? 'bg-[var(--surface-2)] font-medium text-[var(--chrome-text-active)] shadow-xs dark:bg-[var(--surface-3)]'
              : 'text-[var(--chrome-text-secondary)] hover:text-[var(--chrome-text-active)]'"
            @click="store.setThemeMode(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </SettingsItem>

      <SettingsItem
        :label="t('settings.appearance.primaryColor')"
        :hint="t('settings.appearance.primaryColorHint')"
        :keywords="['primary', 'color', '主题色', 'accent', '主色']"
      >
        <span class="flex items-center gap-2.5">
          <span class="text-xs tabular-nums text-[var(--chrome-text-secondary)]">{{ store.primaryColor }}</span>
          <input
            v-model="store.primaryColor"
            type="color"
            :aria-label="t('settings.appearance.primaryColor')"
            class="velo-color-circle h-6 w-6 cursor-pointer rounded-full border border-[var(--surface-border)] p-0"
          >
        </span>
      </SettingsItem>

      <SettingsItem
        :label="t('settings.appearance.themeColorAffectsDoc')"
        :hint="t('settings.appearance.themeColorAffectsDocHint')"
        :keywords="['primary', 'color', '文档', '主题色', '标题', '影响']"
        clickable
      >
        <input
          v-model="store.themeColorAffectsDoc"
          type="checkbox"
          role="switch"
          class="velo-switch"
        >
      </SettingsItem>
    </SettingsSection>

    <!-- 字体选配 -->
    <SettingsSection :title="t('settings.appearance.fontsSection')">
      <SettingsItem
        :label="t('settings.appearance.latinFont')"
        :hint="t('settings.appearance.latinFontHint')"
        :keywords="['font', '字体', 'latin', '西文', '正文', 'serif', '衬线', 'google', 'sans']"
      >
        <VeloSelect
          v-model="store.latinFont"
          :options="latinFontOptions"
          :searchable="hasSystemFonts"
          :search-placeholder="t('settings.appearance.fontSearchPlaceholder')"
          :empty-text="t('settings.appearance.fontSearchEmpty')"
          :aria-label="t('settings.appearance.latinFont')"
        />
      </SettingsItem>

      <SettingsItem
        :label="t('settings.appearance.cjkFont')"
        :hint="t('settings.appearance.cjkFontHint')"
        :keywords="['font', '字体', 'cjk', '中文', '汉字', '黑体', '宋体', '楷体', '雅黑']"
      >
        <VeloSelect
          v-model="store.cjkFont"
          :options="cjkFontOptions"
          :searchable="hasSystemFonts"
          :search-placeholder="t('settings.appearance.fontSearchPlaceholder')"
          :empty-text="t('settings.appearance.fontSearchEmpty')"
          :aria-label="t('settings.appearance.cjkFont')"
        />
      </SettingsItem>

      <SettingsItem
        :label="t('settings.appearance.monoFont')"
        :hint="t('settings.appearance.monoFontHint')"
        :keywords="['font', '字体', 'mono', '等宽', '代码', 'code', 'google', 'jetbrains', 'consolas', 'firacode', 'source']"
      >
        <VeloSelect
          v-model="store.monoFont"
          :options="monoFontOptions"
          :searchable="hasSystemFonts"
          :search-placeholder="t('settings.appearance.fontSearchPlaceholder')"
          :empty-text="t('settings.appearance.fontSearchEmpty')"
          :aria-label="t('settings.appearance.monoFont')"
        />
      </SettingsItem>
    </SettingsSection>

    <!-- 代码块主题 -->
    <div ref="codeThemeSectionRef">
      <SettingsSection :title="t('settings.appearance.codeThemeSection')">
        <SettingsItem
          :label="t('settings.appearance.codeTheme')"
          :hint="t('settings.appearance.codeThemeHint')"
          :keywords="['code', 'theme', 'light', 'dark', 'shiki', 'custom', '代码', '主题', '高亮', '配色', '自定义']"
        >
          <VeloSelect
            v-model="codeThemePairValue"
            :options="pairThemeOptions"
            :aria-label="t('settings.appearance.codeTheme')"
          />
        </SettingsItem>

        <template v-if="customCodeThemeOpen || isCustomCodeTheme">
          <SettingsItem
            :label="t('settings.appearance.codeLightTheme')"
            :hint="t('settings.appearance.codeLightThemeHint')"
            :keywords="['code', 'theme', 'light', 'shiki', '代码', '主题', '浅色']"
          >
            <VeloSelect
              v-model="store.codeLightTheme"
              :options="lightThemeOptions"
              :aria-label="t('settings.appearance.codeLightThemeAria')"
            />
          </SettingsItem>

          <SettingsItem
            :label="t('settings.appearance.codeDarkTheme')"
            :hint="t('settings.appearance.codeDarkThemeHint')"
            :keywords="['code', 'theme', 'dark', 'shiki', '代码', '主题', '深色']"
          >
            <VeloSelect
              v-model="store.codeDarkTheme"
              :options="darkThemeOptions"
              :aria-label="t('settings.appearance.codeDarkThemeAria')"
            />
          </SettingsItem>
        </template>
      </SettingsSection>
    </div>
  </div>
</template>

<style scoped>
.layout-choice-card--active {
  border-color: color-mix(in srgb, var(--md-primary-color, #1F71D9) 55%, var(--surface-border));
  background: color-mix(in srgb, var(--md-primary-color, #1F71D9) 7%, var(--surface-2));
}
</style>
