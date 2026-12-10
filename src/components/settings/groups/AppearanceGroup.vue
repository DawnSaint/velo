<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useEditorStore } from '@/stores/editor'
import {
  BUNDLED_THEMES,
  CODE_THEME_PAIRS,
  NO_THEME,
  findCodeThemePair,
} from '@/lib/codeHighlight/codeBlockLangs'
import { THEME_PALETTES } from '@/lib/codeHighlight/themePalettes'
import { fontStacks } from '@/utils/fontStacks'
import { isMacOS } from '@/utils/platform'
import SettingsItem from '../SettingsItem.vue'
import SettingsSection from '../SettingsSection.vue'
import VeloSelect, { type VeloSelectOption } from '../VeloSelect.vue'

const store = useEditorStore()

const themeModeOptions: { value: 'system' | 'light' | 'dark', label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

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
// 按平台过滤:只显示当前平台原生可用的字体,开源字体跨平台可见。
const currentPlatform = isMacOS ? 'macos' : 'windows'

const DEFAULT_FONT_KEYS = {
  latin: isMacOS ? 'charter' : 'cambria',
  cjk: isMacOS ? 'pingfang' : 'yahei',
  mono: isMacOS ? 'sfmono' : 'cascadiacode',
} as const

function isFontAvailable(platforms: 'all' | readonly string[]): boolean {
  if (platforms === 'all') return true
  return platforms.includes(currentPlatform)
}

function buildFontOptions(
  category: 'latin' | 'cjk' | 'mono',
  labels: Record<string, string>,
): VeloSelectOption[] {
  const stacks = fontStacks[category]
  const defaultKey = DEFAULT_FONT_KEYS[category]
  return Object.entries(stacks)
    .filter(([key, entry]) => key !== 'system' && isFontAvailable(entry.platforms))
    .map(([key, entry]) => ({
      value: key,
      label: labels[key] ?? key,
      fontFamily: entry.stack,
    }))
    .sort((a, b) => (a.value === defaultKey ? -1 : b.value === defaultKey ? 1 : 0))
}

const latinFontOptions = buildFontOptions('latin', {
  googlesans: 'Google Sans',
  georgia: 'Georgia',
  palatino: 'Palatino',
  charter: 'Charter',
  sfpro: 'SF Pro',
  cambria: 'Cambria',
  constantia: 'Constantia',
  segoe: 'Segoe UI',
})

const cjkFontOptions = buildFontOptions('cjk', {
  pingfang: 'PingFang SC',
  songti: '宋体',
  kaiti: '楷体',
  yahei: '微软雅黑',
  sourcehans: '思源黑体',
})

const monoFontOptions = buildFontOptions('mono', {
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
  dejavu: 'DejaVu Sans Mono',
})

/* ---------- 代码块主题 ---------- */
// 从主题色板提取 4 个代表色(keyword / string / func / comment)作为色块预览
function themeSwatches(id: string): string[] {
  const p = THEME_PALETTES[id]
  if (!p) return []
  return [p.keyword, p.string, p.func, p.comment].filter(c => c)
}

const NO_THEME_OPTION: VeloSelectOption = { value: NO_THEME, label: '无主题' }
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
    NO_THEME_OPTION,
    ...CODE_THEME_PAIRS.map(p => ({
      value: p.id,
      label: p.label,
      swatches: themeSwatches(isDark ? p.dark : p.light),
    })),
    {
      value: CUSTOM_PAIR_VALUE,
      label: '自定义',
      swatches: isCustomCodeTheme.value
        ? themeSwatches(isDark ? store.codeDarkTheme : store.codeLightTheme)
        : undefined,
    },
  ]
})

const lightThemeOptions = computed<VeloSelectOption[]>(() => [
  NO_THEME_OPTION,
  ...BUNDLED_THEMES.filter(t => t.type === 'light').map(t => ({
    value: t.id,
    label: t.displayName || t.id,
    swatches: themeSwatches(t.id),
  })),
])
const darkThemeOptions = computed<VeloSelectOption[]>(() => [
  NO_THEME_OPTION,
  ...BUNDLED_THEMES.filter(t => t.type === 'dark').map(t => ({
    value: t.id,
    label: t.displayName || t.id,
    swatches: themeSwatches(t.id),
  })),
])
</script>

<template>
  <div class="space-y-6">
    <!-- 界面布局：Antigravity 风格双卡片单选 -->
    <SettingsSection title="界面布局" :card="false">
      <SettingsItem
        label="界面布局"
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
    <SettingsSection title="主题与配色">
      <SettingsItem
        label="主题模式"
        hint="在浅色、暗色或跟随系统外观之间切换"
        :keywords="['dark', 'mode', '夜间', '深色', '浅色', 'theme', 'system', '系统', '跟随']"
      >
        <div
          class="inline-flex items-center rounded-full border border-[var(--surface-border)] bg-[var(--surface-1)] p-0.5 dark:bg-[var(--surface-0)]"
          role="radiogroup"
          aria-label="主题模式"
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
            @click="store.themeMode = opt.value"
          >
            {{ opt.label }}
          </button>
        </div>
      </SettingsItem>

      <SettingsItem
        label="主色"
        hint="控制侧栏高亮、开关与交互元素的强调色"
        :keywords="['primary', 'color', '主题色', 'accent', '主色']"
      >
        <span class="flex items-center gap-2.5">
          <span class="text-xs tabular-nums text-[var(--chrome-text-secondary)]">{{ store.primaryColor }}</span>
          <input
            v-model="store.primaryColor"
            type="color"
            aria-label="主色"
            class="velo-color-circle h-6 w-6 cursor-pointer rounded-full border border-[var(--surface-border)] p-0"
          >
        </span>
      </SettingsItem>

      <SettingsItem
        label="主题色影响文档颜色"
        hint="开启后文档内的标题、列表符号与强调元素同步跟随主色"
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
    <SettingsSection title="字体选配">
      <SettingsItem
        label="西文字体"
        hint="用于正文中的英文字符与数字渲染"
        :keywords="['font', '字体', 'latin', '西文', '正文', 'serif', '衬线', 'google', 'sans']"
      >
        <VeloSelect
          v-model="store.latinFont"
          :options="latinFontOptions"
          aria-label="西文字体"
        />
      </SettingsItem>

      <SettingsItem
        label="中文字体"
        hint="用于正文中的中文字符渲染"
        :keywords="['font', '字体', 'cjk', '中文', '汉字', '黑体', '宋体', '楷体', '雅黑']"
      >
        <VeloSelect
          v-model="store.cjkFont"
          :options="cjkFontOptions"
          aria-label="中文字体"
        />
      </SettingsItem>

      <SettingsItem
        label="等宽字体"
        hint="用于代码块、行内代码与按键标签"
        :keywords="['font', '字体', 'mono', '等宽', '代码', 'code', 'google', 'jetbrains', 'consolas', 'firacode', 'source', 'dejavu']"
      >
        <VeloSelect
          v-model="store.monoFont"
          :options="monoFontOptions"
          aria-label="等宽字体"
        />
      </SettingsItem>
    </SettingsSection>

    <!-- 代码块主题 -->
    <div ref="codeThemeSectionRef">
      <SettingsSection title="代码块主题">
        <SettingsItem
          label="代码主题"
          hint="代码块的语法高亮配色，自动适配浅色与深色外观"
          :keywords="['code', 'theme', 'light', 'dark', 'shiki', 'custom', '代码', '主题', '高亮', '配色', '自定义']"
        >
          <VeloSelect
            v-model="codeThemePairValue"
            :options="pairThemeOptions"
            aria-label="代码主题"
          />
        </SettingsItem>

        <template v-if="customCodeThemeOpen || isCustomCodeTheme">
          <SettingsItem
            label="浅色代码主题"
            hint="浅色外观下代码块的语法高亮配色方案"
            :keywords="['code', 'theme', 'light', 'shiki', '代码', '主题', '浅色']"
          >
            <VeloSelect
              v-model="store.codeLightTheme"
              :options="lightThemeOptions"
              aria-label="代码块浅色主题"
            />
          </SettingsItem>

          <SettingsItem
            label="深色代码主题"
            hint="暗色外观下代码块的语法高亮配色方案"
            :keywords="['code', 'theme', 'dark', 'shiki', '代码', '主题', '深色']"
          >
            <VeloSelect
              v-model="store.codeDarkTheme"
              :options="darkThemeOptions"
              aria-label="代码块深色主题"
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
