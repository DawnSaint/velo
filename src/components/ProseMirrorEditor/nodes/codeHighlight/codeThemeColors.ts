import { Decoration } from 'prosemirror-view'
import type { Highlighter, ThemedTokenWithVariants } from 'shiki'
import { getTokensCached } from '@/lib/codeHighlight/codeBlockLangs'
import { t } from '@/i18n'

/** 取代码块中第一行非空代码的行号、去首尾空白文本及前导空白长度;全空返回 null。 */
function findFirstNonEmptyLine(code: string): { lineIndex: number; text: string; leading: number } | null {
  const lines = code.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const trimmedStart = raw.trimStart()
    const trimmed = trimmedStart.trimEnd()
    if (trimmed.length > 0) {
      return {
        lineIndex: i,
        text: trimmed,
        leading: raw.length - trimmedStart.length,
      }
    }
  }
  return null
}

/** 渲染折叠态首行非空代码预览:结构对齐 `<pre><code>` 以保证展开/折叠首行零垂直位移。 */
export function renderFoldPreview(
  container: HTMLElement,
  code: string,
  lang: string,
  hl: Highlighter | null,
  lightTheme: string,
  darkTheme: string,
): void {
  container.replaceChildren()
  const info = findFirstNonEmptyLine(code)
  if (!info) return

  const codeEl = document.createElement('code')
  codeEl.className = 'velo-code-fold-code'

  if (lang && lang !== 'mermaid' && hl) {
    const result = getTokensCached(hl, code, lang, lightTheme, darkTheme)
    const lineTokens = result?.tokens[info.lineIndex]
    if (lineTokens && lineTokens.length > 0) {
      let skip = info.leading
      let remaining = info.text.length
      for (const token of lineTokens) {
        if (remaining <= 0) break
        let content = token.content
        if (skip > 0) {
          if (content.length <= skip) {
            skip -= content.length
            continue
          }
          content = content.slice(skip)
          skip = 0
        }
        if (content.length > remaining) {
          content = content.slice(0, remaining)
        }
        if (!content) continue
        remaining -= content.length

        const light = token.variants?.light?.color
        const dark = token.variants?.dark?.color
        if (light || dark) {
          const span = document.createElement('span')
          const parts: string[] = []
          if (light) parts.push(`--shiki-light:${light}`)
          if (dark) parts.push(`--shiki-dark:${dark}`)
          span.setAttribute('style', parts.join(';'))
          span.textContent = content
          codeEl.appendChild(span)
        } else {
          codeEl.appendChild(document.createTextNode(content))
        }
      }
      if (codeEl.childNodes.length > 0) {
        container.appendChild(codeEl)
        return
      }
    }
  }

  codeEl.textContent = info.text
  container.appendChild(codeEl)
}

/** 折叠态末尾淡灰元信息:语言类型 + 行数。 */
export function formatFoldMeta(lang: string, code: string): string {
  const lineCount = code.split('\n').length
  const langLabel = lang || 'plain text'
  return `${langLabel} · ${t('editor.code.lineCount', { count: lineCount })}`
}

// mermaid token 映射到 shiki TextMate scope，保持主题切换与暗色模式复用同一套 CSS 变量机制。
const MERMAID_TYPE_TO_SCOPE: Record<string, string> = {
  keyword: 'keyword',
  direction: 'keyword',
  shape: 'string',
  edge: 'keyword.operator',
  label: 'string',
  comment: 'comment',
}

function extractScopeColor(
  settings: any[] | undefined,
  scopeMatch: string,
): string | null {
  if (!settings) return null
  for (const s of settings) {
    const raw = Array.isArray(s.scope) ? s.scope : [s.scope]
    for (const sc of raw) {
      if (typeof sc !== 'string') continue
      for (const part of sc.split(',')) {
        const trimmed = part.trim()
        if (trimmed === scopeMatch || trimmed.startsWith(scopeMatch)) {
          const fg = s.settings?.foreground
          if (fg) return fg
        }
      }
    }
  }
  return null
}

/** 给 mermaid token type 算出当前 [light, dark] 主题下的 hex 颜色对。 */
export function getMermaidColors(
  hl: Highlighter | null,
  lightTheme: string,
  darkTheme: string,
): Partial<Record<string, { light: string, dark: string }>> | null {
  if (!hl || (!lightTheme && !darkTheme)) return null
  let lightSettings: any[] | undefined
  let darkSettings: any[] | undefined
  try {
    lightSettings = lightTheme ? hl.getTheme(lightTheme as any)?.settings : undefined
    darkSettings = darkTheme ? hl.getTheme(darkTheme as any)?.settings : undefined
  }
  catch { return null }
  if (!lightSettings && !darkSettings) return null

  const result: Partial<Record<string, { light: string, dark: string }>> = {}
  for (const [type, scope] of Object.entries(MERMAID_TYPE_TO_SCOPE)) {
    let light = extractScopeColor(lightSettings, scope)
    let dark = extractScopeColor(darkSettings, scope)
    if (type === 'edge') {
      if (lightSettings && (!light || light === extractScopeColor(lightSettings, 'keyword'))) {
        light = light || extractScopeColor(lightSettings, 'keyword')
      }
      if (darkSettings && (!dark || dark === extractScopeColor(darkSettings, 'keyword'))) {
        dark = dark || extractScopeColor(darkSettings, 'keyword')
      }
    }
    if (light || dark) {
      result[type] = { light: light || '', dark: dark || '' }
    }
  }
  return result
}

/** shiki tokens → Decoration.inline 数组。 */
export function tokensToDecos(
  tokens: ThemedTokenWithVariants[][],
  blockStart: number,
  blockEnd: number,
): Decoration[] {
  const decos: Decoration[] = []
  for (const line of tokens) {
    for (const token of line) {
      const from = blockStart + token.offset
      const to = from + token.content.length
      if (from >= to || from < blockStart || to > blockEnd) continue
      const light = token.variants?.light?.color
      const dark = token.variants?.dark?.color
      if (!light && !dark) continue
      const parts: string[] = []
      if (light) parts.push(`--shiki-light:${light}`)
      if (dark) parts.push(`--shiki-dark:${dark}`)
      if (parts.length === 0) continue
      decos.push(Decoration.inline(from, to, { style: parts.join(';') }))
    }
  }
  return decos
}
