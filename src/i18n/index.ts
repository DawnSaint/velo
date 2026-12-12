import { ref, computed, readonly } from 'vue'
import type { Locale, LocalePreference, MessageKey, MessageParams } from './types'
import { resolveInitialLocale, resolveLocale, saveLocaleMirror } from './detect'
import {
  formatNumberForLocale,
  formatRelativeTimeWith,
  formatDateTimeForLocale,
} from './formatters'
import zhCN from './locales/zh-CN'
import enUS from './locales/en-US'

export type { Locale, LocalePreference, MessageKey, MessageParams }

// 启动期扁平化词条表，避免每次 t() 重复 split('.') 遍历对象
function flatten(obj: Record<string, unknown>, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') flatten(v as Record<string, unknown>, key, out)
  }
  return out
}

const CATALOGS: Record<Locale, Record<string, string>> = {
  'zh-CN': flatten(zhCN),
  'en-US': flatten(enUS),
}

const initial = resolveInitialLocale()
const preferenceRef = ref<LocalePreference>(initial.preference)
const localeRef = ref<Locale>(initial.resolved)

if (typeof document !== 'undefined') {
  document.documentElement.lang = initial.resolved
}

// 订阅者列表（供 ProseMirror NodeView 等非 Vue 命令式模块监听）
const listeners = new Set<(locale: Locale) => void>()

export const currentLocale = readonly(localeRef)
export const localePreference = readonly(preferenceRef)

export function setLocalePreference(pref: LocalePreference): void {
  preferenceRef.value = pref
  const next = resolveLocale(pref)
  saveLocaleMirror(pref)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next
  }
  if (localeRef.value !== next) {
    localeRef.value = next
    listeners.forEach(fn => fn(next))
  }
}

export function onLocaleChange(cb: (locale: Locale) => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/**
 * 翻译函数：支持命名插值 `{name}` 与轻量英文复数 `singular | plural`（当传入数字 count 时自动择一）。
 * 在 Vue 模板、computed 中调用会自动建立对 localeRef 的响应式依赖。
 */
export function t(key: MessageKey, params?: MessageParams): string {
  const loc = localeRef.value
  let template = CATALOGS[loc][key] ?? CATALOGS['zh-CN'][key] ?? key

  if (params && typeof params.count === 'number' && template.includes(' | ')) {
    const [singular, plural] = template.split(' | ')
    template = params.count === 1 ? singular : plural
  }

  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    params[name] !== undefined ? String(params[name]) : `{${name}}`,
  )
}

export function useI18n() {
  return {
    t,
    locale: currentLocale,
    localePreference,
    isZh: computed(() => localeRef.value === 'zh-CN'),
    setLocalePreference,
  }
}

export function formatNumber(n: number): string {
  return formatNumberForLocale(n, localeRef.value)
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  return formatRelativeTimeWith(timestamp, t, now)
}

export function formatDateTime(timestamp: number, options?: Intl.DateTimeFormatOptions): string {
  return formatDateTimeForLocale(timestamp, localeRef.value, options)
}

export type InterpolatedSegment<T> = string | T

/** 将翻译模板按 `{slot}` 拆分为纯文本与交互节点的有序数组，解耦中英文语序差异。 */
export function interpolateSegments<T>(
  template: string,
  slots: Record<string, T>,
): InterpolatedSegment<T>[] {
  const out: InterpolatedSegment<T>[] = []
  const re = /\{(\w+)\}/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(template)) !== null) {
    if (match.index > last) out.push(template.slice(last, match.index))
    const name = match[1]
    if (Object.prototype.hasOwnProperty.call(slots, name)) {
      out.push(slots[name])
    } else {
      out.push(match[0])
    }
    last = re.lastIndex
  }
  if (last < template.length) out.push(template.slice(last))
  return out
}
