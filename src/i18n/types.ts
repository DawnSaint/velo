import type zhCN from './locales/zh-CN'

export type Locale = 'zh-CN' | 'en-US'
export type LocalePreference = 'system' | Locale

/** 递归将嵌套词条对象展开为点分路径联合类型，如 'settings.general.language' */
type DeepKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : T[K] extends Record<string, unknown>
      ? DeepKeys<T[K], `${Prefix}${K}.`>
      : never
}[keyof T & string]

/** 约束其他语言包必须与 zh-CN 具有完全一致的嵌套结构 */
type DeepStringRecord<T> = {
  [K in keyof T]: T[K] extends string
    ? string
    : T[K] extends Record<string, unknown>
      ? DeepStringRecord<T[K]>
      : never
}

export type MessageSchema = DeepStringRecord<typeof zhCN>
export type MessageKey = DeepKeys<typeof zhCN>
export type MessageParams = Record<string, string | number>
