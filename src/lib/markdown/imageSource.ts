// 共享的图片源码 parse / serialize 与 CSS zoom 解析纯函数（Layer 0）。
//
// 被主编辑器（markdownIO / imageEditPlugin）与导出管线（htmlRenderer /
// docxRenderer / pdfPreview）共用，保证独立 `<img>` 识别与缩放口径一致。

interface ImageSource {
  src: string
  alt: string
  title: string
}

/** html 格式图片源码解析结果，额外携带 src/alt/title 之外的属性（width/style 等）。 */
interface HtmlImageSource extends ImageSource {
  /** src/alt/title 之外的额外 HTML 属性（width/style/class 等）。 */
  extraAttrs: Record<string, string>
}

// ============================================================
//  markdown 格式：![alt](src "title")
// ============================================================

const IMAGE_SOURCE_RE = /^!\[([^\]]*)\]\(([^']*?)(?:\s+"([^"]*)")?\s*\)\s*$/

/** 合法 → {src, alt, title}；残缺 → null。title 缺省为 ""。 */
export function parseImageSource(raw: string): ImageSource | null {
  const m = raw.match(IMAGE_SOURCE_RE)
  if (!m) return null
  return { alt: m[1], src: m[2], title: m[3] ?? '' }
}

/** {src, alt, title} → `![alt](src "title")`，title 为空则省略。 */
export function serializeImageSource({ src, alt, title }: ImageSource): string {
  const t = title ? ` "${title}"` : ''
  return `![${alt}](${src}${t})`
}

// ============================================================
//  html 格式：<img src="..." alt="..." width="..." style="zoom:33%;">
// ============================================================

const HTML_IMG_RE = /^<img\s+(.*?)\s*\/?>$/is
const ATTR_RE = /([a-zA-Z][a-zA-Z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^>\s]+))/g

function parseImgAttrs(s: string): Record<string, string> | null {
  const attrs: Record<string, string> = {}
  ATTR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ATTR_RE.exec(s)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4]
  }
  if (s.replace(ATTR_RE, '').trim()) return null
  return attrs
}

/**
 * html 格式图片源码 → HtmlImageSource（含 src/alt/title + extraAttrs）。
 * 仅匹配独立 `<img>` 标签；嵌套在容器内或含无值布尔属性时返回 null。
 */
export function parseHtmlImageSource(raw: string): HtmlImageSource | null {
  const m = raw.trim().match(HTML_IMG_RE)
  if (!m) return null
  const attrs = parseImgAttrs(m[1])
  if (!attrs || !attrs.src) return null
  const extraAttrs: Record<string, string> = {}
  for (const k of Object.keys(attrs)) {
    if (k !== 'src' && k !== 'alt' && k !== 'title') {
      extraAttrs[k] = attrs[k]
    }
  }
  return {
    src: attrs.src,
    alt: attrs.alt || '',
    title: attrs.title || '',
    extraAttrs,
  }
}

/** HtmlImageSource → `<img src="..." alt="..." ...>`，空 alt / title 省略，额外属性原样写回。 */
export function serializeHtmlImageSource({ src, alt, title, extraAttrs }: HtmlImageSource): string {
  let attrs = `src="${src}"`
  if (alt) attrs += ` alt="${alt}"`
  if (title) attrs += ` title="${title}"`
  for (const [k, v] of Object.entries(extraAttrs)) {
    attrs += ` ${k}="${v}"`
  }
  return `<img ${attrs}>`
}

/**
 * 解析内联 CSS 中的 `zoom` 声明（支持百分比如 `zoom: 33%` → `0.33` 及小数如 `zoom: 0.5`）。
 * 无效、非正值或 `normal` 返回 undefined。
 */
export function parseCssZoom(style: string | null | undefined): number | undefined {
  if (!style) return undefined
  const m = /(?:^|;)\s*zoom\s*:\s*([0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*(%)?\s*(?:;|$)/i.exec(style)
  if (!m) return undefined
  const raw = Number(m[1])
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return m[2] ? raw / 100 : raw
}
