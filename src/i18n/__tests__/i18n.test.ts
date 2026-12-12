import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  t,
  useI18n,
  currentLocale,
  localePreference,
  setLocalePreference,
  onLocaleChange,
  formatNumber,
  formatRelativeTime,
  formatDateTime,
  interpolateSegments,
  type MessageKey,
} from '../index'
import { detectSystemLocale, resolveLocale, LOCALE_STORAGE_KEY } from '../detect'

describe('src/i18n 核心引擎', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('按当前语言返回对应词条，支持热切换与 html[lang] 同步', () => {
    expect(currentLocale.value).toBe('zh-CN')
    expect(t('common.untitled')).toBe('未命名')
    expect(document.documentElement.lang).toBe('zh-CN')

    setLocalePreference('en-US')
    expect(currentLocale.value).toBe('en-US')
    expect(localePreference.value).toBe('en-US')
    expect(t('common.untitled')).toBe('Untitled')
    expect(document.documentElement.lang).toBe('en-US')
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US')
  })

  it('支持命名插值与英文单复数切换（singular | plural）', () => {
    setLocalePreference('zh-CN')
    expect(t('sidebar.history.minutesAgo', { count: 1 })).toBe('1 分钟前')
    expect(t('sidebar.history.minutesAgo', { count: 5 })).toBe('5 分钟前')

    setLocalePreference('en-US')
    expect(t('sidebar.history.minutesAgo', { count: 1 })).toBe('1 min ago')
    expect(t('sidebar.history.minutesAgo', { count: 0 })).toBe('0 mins ago')
    expect(t('sidebar.history.minutesAgo', { count: 5 })).toBe('5 mins ago')
  })

  it('缺失插值参数原样保留，未知 key 原样回落', () => {
    setLocalePreference('en-US')
    expect(t('sidebar.history.minutesAgo')).toBe('{count} min ago | {count} mins ago')
    expect(t('non.existent.key' as MessageKey)).toBe('non.existent.key')
  })

  it('onLocaleChange 仅在有效语言变化时触发并支持取消订阅', () => {
    const spy = vi.fn()
    const unsub = onLocaleChange(spy)

    setLocalePreference('zh-CN')
    expect(spy).not.toHaveBeenCalled()

    setLocalePreference('en-US')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith('en-US')

    unsub()
    setLocalePreference('zh-CN')
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('useI18n 暴露响应式 isZh 与统一接口', () => {
    const { isZh, locale } = useI18n()
    expect(isZh.value).toBe(true)
    expect(locale.value).toBe('zh-CN')

    setLocalePreference('en-US')
    expect(isZh.value).toBe(false)
    expect(locale.value).toBe('en-US')
  })

  it('interpolateSegments 按占位符顺序切分中英文不同语序的复合 Toast', () => {
    const settingsSlot = { label: 'Settings > System' }
    const installSlot = { label: 'Install Now' }

    setLocalePreference('zh-CN')
    const zhSegs = interpolateSegments(
      t('updater.readyToInstall', { version: '1.0.0' }),
      { settings: settingsSlot, install: installSlot },
    )
    expect(zhSegs).toEqual(['新版本 v1.0.0 已下载完成，可在「', settingsSlot, '」中', installSlot])

    setLocalePreference('en-US')
    const enSegs = interpolateSegments(
      t('updater.readyToInstall', { version: '1.0.0' }),
      { settings: settingsSlot, install: installSlot },
    )
    expect(enSegs).toEqual(['Version v1.0.0 is ready. Open ', settingsSlot, ' to ', installSlot, '.'])
  })
})

describe('src/i18n 系统语言探测与回落', () => {
  const originalLanguages = Object.getOwnPropertyDescriptor(navigator, 'languages')
  const originalLanguage = Object.getOwnPropertyDescriptor(navigator, 'language')

  function mockNavigatorLanguages(languages: string[], language = languages[0] ?? '') {
    Object.defineProperty(navigator, 'languages', { value: languages, configurable: true })
    Object.defineProperty(navigator, 'language', { value: language, configurable: true })
  }

  afterEach(() => {
    if (originalLanguages) Object.defineProperty(navigator, 'languages', originalLanguages)
    if (originalLanguage) Object.defineProperty(navigator, 'language', originalLanguage)
  })

  it('映射常见系统语言到 zh-CN / en-US，其他语言回落 en-US', () => {
    mockNavigatorLanguages(['zh-Hans-CN'])
    expect(detectSystemLocale()).toBe('zh-CN')

    mockNavigatorLanguages(['zh-TW'])
    expect(detectSystemLocale()).toBe('zh-CN')

    mockNavigatorLanguages(['en-GB'])
    expect(detectSystemLocale()).toBe('en-US')

    mockNavigatorLanguages(['fr-FR', 'de-DE'])
    expect(detectSystemLocale()).toBe('en-US')

    mockNavigatorLanguages(['ja-JP', 'zh-CN'])
    expect(detectSystemLocale()).toBe('zh-CN')
  })

  it('resolveLocale 在 system 时委托系统探测，显式语言原样返回', () => {
    mockNavigatorLanguages(['en-US'])
    expect(resolveLocale('system')).toBe('en-US')
    expect(resolveLocale('zh-CN')).toBe('zh-CN')
    expect(resolveLocale('en-US')).toBe('en-US')
  })
})

describe('src/i18n 本地化格式化器', () => {
  it('formatNumber 按当前语言格式化数字', () => {
    setLocalePreference('zh-CN')
    expect(formatNumber(12345)).toBe('12,345')
    setLocalePreference('en-US')
    expect(formatNumber(12345)).toBe('12,345')
  })

  it('formatRelativeTime 按中英文规则输出相对时间与单复数', () => {
    const now = 1_700_000_000_000

    setLocalePreference('zh-CN')
    expect(formatRelativeTime(now - 10_000, now)).toBe('刚刚')
    expect(formatRelativeTime(now - 60_000, now)).toBe('1 分钟前')
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe('3 小时前')
    expect(formatRelativeTime(now - 2 * 86_400_000, now)).toBe('2 天前')

    setLocalePreference('en-US')
    expect(formatRelativeTime(now - 10_000, now)).toBe('Just now')
    expect(formatRelativeTime(now - 60_000, now)).toBe('1 min ago')
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5 mins ago')
    expect(formatRelativeTime(now - 3_600_000, now)).toBe('1 hour ago')
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe('3 hours ago')
    expect(formatRelativeTime(now - 86_400_000, now)).toBe('1 day ago')
    expect(formatRelativeTime(now - 2 * 86_400_000, now)).toBe('2 days ago')
  })

  it('formatDateTime 返回非空格式化时间字符串', () => {
    const ts = Date.UTC(2026, 0, 15, 8, 30, 0)
    setLocalePreference('zh-CN')
    expect(formatDateTime(ts)).toContain('2026')
    setLocalePreference('en-US')
    expect(formatDateTime(ts)).toContain('2026')
  })
})
