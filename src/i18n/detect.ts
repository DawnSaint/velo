import type { Locale, LocalePreference } from './types'

/** localStorage 镜像 key。与 public/theme-boot.js 保持一致。 */
export const LOCALE_STORAGE_KEY = 'velo.locale'

function isLocalePreference(value: unknown): value is LocalePreference {
  return value === 'system' || value === 'zh-CN' || value === 'en-US'
}

export function detectSystemLocale(): Locale {
  if (typeof navigator === 'undefined') return 'zh-CN'
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language]
  for (const raw of langs) {
    const lower = (raw ?? '').toLowerCase()
    if (lower.startsWith('zh')) return 'zh-CN'
    if (lower.startsWith('en')) return 'en-US'
  }
  // 非中英文系统默认回落英文
  return 'en-US'
}

export function resolveLocale(pref: LocalePreference): Locale {
  if (pref === 'zh-CN' || pref === 'en-US') return pref
  return detectSystemLocale()
}

function readLocaleMirror(): LocalePreference {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY)
    if (isLocalePreference(raw)) return raw
  }
  catch { /* 存储被禁用：按默认偏好走 */ }
  return 'system'
}

export function saveLocaleMirror(pref: LocalePreference): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, pref)
  }
  catch { /* 存储被禁用：静默降级 */ }
}

export function resolveInitialLocale(): { preference: LocalePreference; resolved: Locale } {
  const preference = readLocaleMirror()
  return {
    preference,
    resolved: resolveLocale(preference),
  }
}
