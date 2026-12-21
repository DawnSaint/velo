// 将结构化 HTML 块（如 GitHub README 常见的 <div align="center"><h1>...</h1><p>...</p></div>）
// 转为 pdfPreview 原生矢量块（heading / para / hr / listItem / quote）+ 独立高清图片片段，
// 让导出 PDF 中的文字保持真 PDF 文本算子（清晰矢量、可选中 / 复制 / 搜索），
// 仅在包含无法映射的复杂标签（table / svg / form 等）时回退 A 档位图。

import { sanitizeHtml } from '../sanitizeHtml'
import { parseCssZoom } from '@/lib/markdown/imageSource'

const NATIVE_HTML_TAGS = new Set([
  // 块级容器与排版
  'div', 'center', 'section', 'header', 'footer', 'article', 'main', 'aside',
  'figure', 'figcaption', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'blockquote', 'ul', 'ol', 'li', 'details', 'summary', 'pre',
  // 行内元素
  'a', 'img', 'strong', 'b', 'em', 'i', 'code', 'del', 's', 'strike',
  'u', 'span', 'br', 'mark', 'kbd', 'sub', 'sup', 'abbr', 'small',
])

export type HtmlTextAlign = 'left' | 'center' | 'right'

export interface HtmlImageSpec {
  src: string
  alt: string
  width?: number
  height?: number
  zoom?: number
}

/**
 * 清洗并解析块级 raw HTML；若所有元素都在原生矢量支持集合内则返回 body，
 * 否则返回 null（交回 A 档 foreignObject 位图路径）。
 */
export function parseNativeHtmlDoc(rawHtml: string): HTMLElement | null {
  const clean = sanitizeHtml(rawHtml).trim()
  if (!clean) return null
  const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html')
  const wrapper = doc.body.firstElementChild as HTMLElement | null
  if (!wrapper) return null
  const all = wrapper.querySelectorAll('*')
  if (all.length === 0) return null
  for (const el of Array.from(all)) {
    if (!NATIVE_HTML_TAGS.has(el.tagName.toLowerCase())) return null
  }
  return wrapper
}

function parsePxDimension(attrVal: string | null, styleVal: string): number | undefined {
  if (attrVal) {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(attrVal)
    if (m) {
      const n = Number(m[1])
      if (n > 0) return n
    }
  }
  if (styleVal) {
    const m = /^\s*(\d+(?:\.\d+)?)px\s*$/i.exec(styleVal)
    if (m) {
      const n = Number(m[1])
      if (n > 0) return n
    }
  }
  return undefined
}

/** 按文档顺序收集容器内全部 <img src>，索引与 layoutEngine 遍历顺序一一对应。 */
export function collectNativeHtmlImages(root: HTMLElement): HtmlImageSpec[] {
  const out: HtmlImageSpec[] = []
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = img.getAttribute('src')?.trim() ?? ''
    const alt = img.getAttribute('alt') ?? ''
    const width = parsePxDimension(img.getAttribute('width'), img.style?.width ?? '')
    const height = parsePxDimension(img.getAttribute('height'), img.style?.height ?? '')
    const zoom = parseCssZoom(img.getAttribute('style'))
    out.push({ src, alt, width, height, zoom })
  }
  return out
}

/** 读取元素自身声明的对齐方式（align 属性 / <center> / inline text-align）。 */
export function readElementAlign(el: HTMLElement, inherited?: HtmlTextAlign): HtmlTextAlign | undefined {
  const tag = el.tagName.toLowerCase()
  if (tag === 'center') return 'center'
  const attr = el.getAttribute('align')?.trim().toLowerCase()
  if (attr === 'center' || attr === 'right' || attr === 'left') return attr
  const styleAlign = el.style?.textAlign?.trim().toLowerCase()
  if (styleAlign === 'center' || styleAlign === 'right' || styleAlign === 'left') return styleAlign
  return inherited
}
