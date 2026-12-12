<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n, type MessageKey } from '@/i18n'
import { useEditorStore, ZOOM_LEVEL_MIN, ZOOM_LEVEL_MAX, clampZoomLevel } from '@/stores/editor'
import SettingsItem from '../SettingsItem.vue'
import SettingsSection from '../SettingsSection.vue'
import VeloMultiSelect, { type VeloMultiSelectOption } from '../VeloMultiSelect.vue'

const { t } = useI18n()
const store = useEditorStore()

/* ---------- 字号滑块 ---------- */
const FONT_SIZE_MIN = 12
const FONT_SIZE_MAX = 24
const FONT_SIZE_DEFAULT = 16

function fontSizeToIndex(v: string): number {
  const n = Number.parseInt(v, 10)
  if (!Number.isFinite(n)) return FONT_SIZE_DEFAULT
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, n))
}

const sliderTrackRef = ref<HTMLElement | null>(null)
const dragPointerId = ref<number | null>(null)
const draggingRatio = ref<number | null>(null)

const activeSize = computed(() => {
  if (draggingRatio.value !== null) {
    return Math.round(FONT_SIZE_MIN + draggingRatio.value * (FONT_SIZE_MAX - FONT_SIZE_MIN))
  }
  return fontSizeToIndex(store.fontSize)
})

const knobRatio = computed(() => {
  const size = draggingRatio.value !== null
    ? activeSize.value
    : fontSizeToIndex(store.fontSize)
  return (size - FONT_SIZE_MIN) / (FONT_SIZE_MAX - FONT_SIZE_MIN)
})

function ratioFromClientX(clientX: number): number {
  const el = sliderTrackRef.value
  if (!el) return 0
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return 0
  return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
}

function commitRatio(r: number) {
  const size = Math.round(FONT_SIZE_MIN + r * (FONT_SIZE_MAX - FONT_SIZE_MIN))
  const clamped = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size))
  store.fontSize = `${clamped}px`
}

function onTrackPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  e.preventDefault()
  sliderTrackRef.value?.setPointerCapture(e.pointerId)
  dragPointerId.value = e.pointerId
  draggingRatio.value = ratioFromClientX(e.clientX)
}

function onTrackPointerMove(e: PointerEvent) {
  if (dragPointerId.value !== e.pointerId) return
  e.preventDefault()
  draggingRatio.value = ratioFromClientX(e.clientX)
}

function endDrag(e: PointerEvent) {
  if (dragPointerId.value !== e.pointerId) return
  if (draggingRatio.value !== null) commitRatio(draggingRatio.value)
  draggingRatio.value = null
  dragPointerId.value = null
  sliderTrackRef.value?.releasePointerCapture(e.pointerId)
}

/* ---------- 缩放滑块 ---------- */
const zoomTrackRef = ref<HTMLElement | null>(null)
const zoomDragPointerId = ref<number | null>(null)
const zoomDraggingRatio = ref<number | null>(null)

const activeZoom = computed(() => {
  if (zoomDraggingRatio.value !== null) {
    const v = ZOOM_LEVEL_MIN + zoomDraggingRatio.value * (ZOOM_LEVEL_MAX - ZOOM_LEVEL_MIN)
    return Math.round(v * 10) / 10
  }
  return store.zoomLevel
})

const zoomKnobRatio = computed(() => {
  const v = zoomDraggingRatio.value !== null
    ? activeZoom.value
    : store.zoomLevel
  return (v - ZOOM_LEVEL_MIN) / (ZOOM_LEVEL_MAX - ZOOM_LEVEL_MIN)
})

const zoomPercent = computed(() => `${Math.round(activeZoom.value * 100)}%`)

function zoomRatioFromClientX(clientX: number): number {
  const el = zoomTrackRef.value
  if (!el) return 0
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return 0
  return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
}

function commitZoomRatio(r: number) {
  const v = ZOOM_LEVEL_MIN + r * (ZOOM_LEVEL_MAX - ZOOM_LEVEL_MIN)
  store.zoomLevel = clampZoomLevel(Math.round(v * 10) / 10)
}

function onZoomPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  e.preventDefault()
  zoomTrackRef.value?.setPointerCapture(e.pointerId)
  zoomDragPointerId.value = e.pointerId
  zoomDraggingRatio.value = zoomRatioFromClientX(e.clientX)
}

function onZoomPointerMove(e: PointerEvent) {
  if (zoomDragPointerId.value !== e.pointerId) return
  e.preventDefault()
  zoomDraggingRatio.value = zoomRatioFromClientX(e.clientX)
}

function endZoomDrag(e: PointerEvent) {
  if (zoomDragPointerId.value !== e.pointerId) return
  if (zoomDraggingRatio.value !== null) commitZoomRatio(zoomDraggingRatio.value)
  zoomDraggingRatio.value = null
  zoomDragPointerId.value = null
  zoomTrackRef.value?.releasePointerCapture(e.pointerId)
}

/* ---------- 辅助输入 ---------- */
const inputAssistOptions = computed<VeloMultiSelectOption[]>(() => [
  { value: 'spacing', label: t('settings.editor.assistSpacing'), desc: t('settings.editor.assistSpacingDesc') },
  { value: 'autopair', label: t('settings.editor.assistAutoPair'), desc: t('settings.editor.assistAutoPairDesc') },
  { value: 'punctuation', label: t('settings.editor.assistPunctuation'), desc: t('settings.editor.assistPunctuationDesc') },
  { value: 'dash', label: t('settings.editor.assistDash'), desc: t('settings.editor.assistDashDesc') },
])

const inputAssistValue = computed<string[]>({
  get() {
    const result: string[] = []
    if (store.cjkFormatting.cjkEnglishSpacing.auto) result.push('spacing')
    if (store.autoPairEnabled) result.push('autopair')
    if (store.cjkFormatting.fullwidthPunctuation.auto) result.push('punctuation')
    if (store.cjkFormatting.dashConversion.auto) result.push('dash')
    return result
  },
  set(v: string[]) {
    const set = new Set(v)
    store.cjkFormatting.cjkEnglishSpacing.auto = set.has('spacing')
    store.autoPairEnabled = set.has('autopair')
    store.cjkFormatting.fullwidthPunctuation.auto = set.has('punctuation')
    store.cjkFormatting.dashConversion.auto = set.has('dash')
  },
})

/* ---------- 格式化规则 ---------- */
interface FormatRuleGroup {
  id: string
  labelKey: MessageKey
  descKey: MessageKey
  keys: (keyof typeof store.cjkFormatting)[]
}
const FORMAT_RULE_GROUPS: FormatRuleGroup[] = [
  { id: 'spacing', labelKey: 'settings.editor.ruleSpacing', descKey: 'settings.editor.ruleSpacingDesc', keys: ['cjkEnglishSpacing'] },
  { id: 'symbol-spacing', labelKey: 'settings.editor.ruleSymbolSpacing', descKey: 'settings.editor.ruleSymbolSpacingDesc', keys: ['cjkParenthesisSpacing', 'currencySpacing', 'slashSpacing'] },
  { id: 'fullwidth-punctuation', labelKey: 'settings.editor.ruleFullwidthPunctuation', descKey: 'settings.editor.ruleFullwidthPunctuationDesc', keys: ['fullwidthPunctuation'] },
  { id: 'fullwidth-alphanumeric', labelKey: 'settings.editor.ruleFullwidthAlphanumeric', descKey: 'settings.editor.ruleFullwidthAlphanumericDesc', keys: ['fullwidthAlphanumeric'] },
  { id: 'dash', labelKey: 'settings.editor.ruleDash', descKey: 'settings.editor.ruleDashDesc', keys: ['dashConversion', 'emdashSpacing'] },
  { id: 'smart-quote', labelKey: 'settings.editor.ruleSmartQuote', descKey: 'settings.editor.ruleSmartQuoteDesc', keys: ['smartQuoteConversion'] },
  { id: 'quote-optimize', labelKey: 'settings.editor.ruleQuoteOptimize', descKey: 'settings.editor.ruleQuoteOptimizeDesc', keys: ['contextualQuotes', 'quoteSpacing', 'singleQuoteSpacing', 'cjkNestedQuotes'] },
  { id: 'ellipsis', labelKey: 'settings.editor.ruleEllipsis', descKey: 'settings.editor.ruleEllipsisDesc', keys: ['ellipsisNormalization'] },
  { id: 'whitespace-cleanup', labelKey: 'settings.editor.ruleWhitespaceCleanup', descKey: 'settings.editor.ruleWhitespaceCleanupDesc', keys: ['newlineCollapsing', 'spaceCollapsing', 'trailingSpaceRemoval'] },
]

const formatRuleOptions = computed<VeloMultiSelectOption[]>(() =>
  FORMAT_RULE_GROUPS.map(g => ({
    value: g.id,
    label: t(g.labelKey),
    desc: t(g.descKey),
  })),
)

const formatRuleValue = computed<string[]>({
  get() {
    return FORMAT_RULE_GROUPS
      .filter(g => g.keys.every(k => (store.cjkFormatting[k] as { format: boolean }).format))
      .map(g => g.id)
  },
  set(v: string[]) {
    const set = new Set(v)
    for (const g of FORMAT_RULE_GROUPS) {
      const on = set.has(g.id)
      for (const k of g.keys) {
        ;(store.cjkFormatting[k] as { format: boolean }).format = on
      }
    }
  },
})
</script>

<template>
  <div class="space-y-6">
    <SettingsSection :title="t('settings.editor.readingZoomSection')">
      <SettingsItem
        :label="t('settings.editor.fontSize')"
        :hint="t('settings.editor.fontSizeHint')"
        :keywords="['font-size', 'size', '字号', '字体大小']"
      >
        <div class="flex items-center gap-3">
          <span
            class="velo-setting-value min-w-10 text-right whitespace-nowrap"
            :style="{ fontSize: `${activeSize}px` }"
          >{{ activeSize }}px</span>
          <div
            ref="sliderTrackRef"
            class="velo-slider-track relative h-8 w-40 touch-none select-none"
            :class="{ 'is-dragging': draggingRatio !== null }"
            role="slider"
            :aria-label="t('settings.editor.fontSize')"
            :aria-valuenow="activeSize"
            :aria-valuemin="FONT_SIZE_MIN"
            :aria-valuemax="FONT_SIZE_MAX"
            :aria-valuetext="t('settings.editor.fontSizeValueText', { size: activeSize })"
            tabindex="0"
            @pointerdown="onTrackPointerDown"
            @pointermove="onTrackPointerMove"
            @pointerup="endDrag"
            @pointercancel="endDrag"
          >
            <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
            <span
              class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
              :style="{ left: `${knobRatio * 100}%` }"
            />
          </div>
        </div>
      </SettingsItem>

      <SettingsItem
        :label="t('settings.editor.uiZoom')"
        :hint="t('settings.editor.uiZoomHint')"
        :keywords="['zoom', '缩放', 'scale']"
      >
        <div class="flex items-center gap-3">
          <span class="velo-setting-value min-w-10 text-right whitespace-nowrap">
            {{ zoomPercent }}
          </span>
          <div
            ref="zoomTrackRef"
            class="velo-slider-track relative h-8 w-40 touch-none select-none"
            :class="{ 'is-dragging': zoomDraggingRatio !== null }"
            role="slider"
            :aria-label="t('settings.editor.zoomAria')"
            :aria-valuenow="activeZoom"
            :aria-valuemin="ZOOM_LEVEL_MIN"
            :aria-valuemax="ZOOM_LEVEL_MAX"
            :aria-valuetext="t('settings.editor.zoomValueText', { percent: zoomPercent })"
            tabindex="0"
            @pointerdown="onZoomPointerDown"
            @pointermove="onZoomPointerMove"
            @pointerup="endZoomDrag"
            @pointercancel="endZoomDrag"
          >
            <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
            <span
              class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
              :style="{ left: `${zoomKnobRatio * 100}%` }"
            />
          </div>
        </div>
      </SettingsItem>

      <SettingsItem
        :label="t('settings.editor.cjkLetterSpacing')"
        :hint="t('settings.editor.cjkLetterSpacingHint')"
        :keywords="['中文', '字间距', 'letter', 'spacing', '汉字', '排版']"
        clickable
      >
        <input
          v-model="store.cjkLetterSpacing"
          type="checkbox"
          role="switch"
          class="velo-switch"
        >
      </SettingsItem>
    </SettingsSection>

    <SettingsSection :title="t('settings.editor.smartInputSection')">
      <SettingsItem
        :label="t('settings.editor.inputAssist')"
        :hint="t('settings.editor.inputAssistHint')"
        :keywords="['assist', 'input', '辅助', '输入', '间距', '括号', '配对', '全角', '标点', '破折号', '自动']"
      >
        <VeloMultiSelect
          v-model="inputAssistValue"
          :options="inputAssistOptions"
          width-class="w-44"
          :aria-label="t('settings.editor.inputAssist')"
          :all-label="t('common.all')"
          :none-label="t('common.none')"
        />
      </SettingsItem>

      <SettingsItem
        :label="t('settings.editor.formatRules')"
        :hint="t('settings.editor.formatRulesHint')"
        :keywords="['format', 'rule', '格式化', '规则', '排版', '间距', '标点', '引号', '空白', '破折号']"
      >
        <VeloMultiSelect
          v-model="formatRuleValue"
          :options="formatRuleOptions"
          width-class="w-44"
          :aria-label="t('settings.editor.formatRules')"
          :all-label="t('common.all')"
          :none-label="t('common.none')"
        />
      </SettingsItem>
    </SettingsSection>
  </div>
</template>
