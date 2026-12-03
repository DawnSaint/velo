// 查找替换纯文本正则构造与单段替换工具（引擎无关，供各查找后端与工作区搜索共享）。

import type { FindOptions } from './types'

export type { FindOptions, Match } from './types'

/** 转义正则元字符。普通（非 regex）模式下包裹用户输入。 */
export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 构造搜索用的全局正则。
 *  - 空 query → null（没东西可搜）
 *  - 编译失败（invalid regex）→ null
 *  - wholeWord：在 pattern 外层加 \b 边界
 *  - caseSensitive 控制 i flag
 */
export function buildPattern(query: string, options: FindOptions): RegExp | null {
  if (!query) return null
  try {
    const body = options.regex ? query : escapeRegex(query)
    const pat = options.wholeWord ? `\\b(?:${body})\\b` : body
    return new RegExp(pat, options.caseSensitive ? 'g' : 'gi')
  }
  catch {
    return null
  }
}

/**
 * 在单段 text 上做"匹配 → 替换"。支持 regex 模式下的 $1, $2 反向引用。
 */
export function replaceInText(
  text: string,
  query: string,
  options: FindOptions,
  replacement: string,
): string {
  const pat = buildPattern(query, options)
  if (!pat) return text
  return text.replace(pat, replacement)
}
