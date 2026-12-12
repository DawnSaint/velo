import type { Locale, MessageKey, MessageParams } from './types'

const numberFormatters = new Map<Locale, Intl.NumberFormat>()

function getNumberFormatter(locale: Locale): Intl.NumberFormat {
  let fmt = numberFormatters.get(locale)
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale)
    numberFormatters.set(locale, fmt)
  }
  return fmt
}

export function formatNumberForLocale(n: number, locale: Locale): string {
  return getNumberFormatter(locale).format(n)
}

export function formatRelativeTimeWith(
  timestamp: number,
  translate: (key: MessageKey, params?: MessageParams) => string,
  now = Date.now(),
): string {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (diffSec < 60) return translate('sidebar.history.justNow')
  if (diffSec < 3600) return translate('sidebar.history.minutesAgo', { count: Math.floor(diffSec / 60) })
  if (diffSec < 86400) return translate('sidebar.history.hoursAgo', { count: Math.floor(diffSec / 3600) })
  return translate('sidebar.history.daysAgo', { count: Math.floor(diffSec / 86400) })
}

const DEFAULT_DATETIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
}

export function formatDateTimeForLocale(
  timestamp: number,
  locale: Locale,
  options?: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(locale, options ?? DEFAULT_DATETIME_OPTIONS).format(timestamp)
}
