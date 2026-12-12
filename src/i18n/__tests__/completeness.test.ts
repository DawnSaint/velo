import { describe, it, expect } from 'vitest'
import zhCN from '../locales/zh-CN'
import enUS from '../locales/en-US'

function flatten(obj: Record<string, unknown>, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') flatten(v as Record<string, unknown>, key, out)
  }
  return out
}

function extractPlaceholders(str: string): string[] {
  const names = new Set<string>()
  for (const match of str.matchAll(/\{(\w+)\}/g)) {
    names.add(match[1])
  }
  return [...names].sort()
}

describe('i18n 词条完整性', () => {
  const zhFlat = flatten(zhCN)
  const enFlat = flatten(enUS)

  it('zh-CN 与 en-US 的 Key 集合 100% 一致', () => {
    expect(Object.keys(enFlat).sort()).toEqual(Object.keys(zhFlat).sort())
  })

  it('所有词条均为非空字符串', () => {
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim().length, `zh-CN key "${key}" should not be empty`).toBeGreaterThan(0)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en-US key "${key}" should not be empty`).toBeGreaterThan(0)
    }
  })

  it('zh-CN 与 en-US 对应词条的 {param} 占位符集合完全一致', () => {
    for (const key of Object.keys(zhFlat)) {
      expect(
        extractPlaceholders(enFlat[key]),
        `placeholder mismatch at "${key}"`,
      ).toEqual(extractPlaceholders(zhFlat[key]))
    }
  })
})
