// Markdown → DOCX（OOXML）导出。
//
// 路线：mdast → HTML（复用 `htmlRenderer.buildExportHtml`，`inlineAssets` 自包含）
// → docx.js `htmlToContent` → docx.js `Document` → `Packer.toBlob`。
//
// 关键取舍：
// 1. **HTML 是唯一中间态** —— htmlRenderer 的 walker 已处理 Velo 全部自定义
//    节点（alert / highlight / mermaid / 脚注 / TOC），`htmlToContent` 读
//    `<style>` + 内联 `style`，样式自动带过去。不重写 walker。
// 2. **资源必须自包含** —— `htmlToContent` 不下载任何东西，所以走
//    `inlineAssets`：本地图片转 data URI、mermaid SVG 光栅化成 PNG（见
//    `svgRaster.ts`，docx 给 SVG 的 fallback 是 1×1 透明占位）。
// 3. **CSS 驱动格式** —— `htmlToContent` 会解析 `<style>`（含 `var()`），
//    Velo 的 editorCss 已把字体 / 字号 / 颜色写进 CSS，docx 侧不再设一套。
//    `@media print` 块被采用（强制 light，适合 Word），`@media
//    (prefers-color-scheme: dark)` 被忽略 —— 见 html.d.ts 的 stylesheet 说明。
// 4. **`notes: 'footnotes'`** —— 把 Velo 的 `<sup class="footnote-ref">` +
//    `.footnote-definition` 识别成真正的 Word 脚注。
//
// 浏览器兼容：docx.js 是 isomorphic（`fflate` + `nanoid`，无 Node 专有 API），
// `htmlToContent` 只用全局 `document`，Tauri webview 天然满足。

import { Document, Packer } from 'docx'
import { htmlToContent } from 'docx/html'

import { parseCssZoom } from '@/lib/markdown/imageSource'
import { buildExportHtml } from './htmlRenderer'
import type { ExportOptions } from './htmlRenderer'

export interface DocxExportResult {
  /** 生成的 docx 字节（`PK` 魔数开头的合法 zip）。 */
  bytes: Uint8Array
  /** 渲染 / 转换过程中的警告（mermaid 失败、htmlToContent 丢弃的元素等）。 */
  warnings: string[]
}

function decodeBase64Prefix(b64: string, maxBytes = 65536): Uint8Array | null {
  try {
    const clean = b64.replace(/\s+/g, '')
    const maxChars = Math.min(clean.length, Math.ceil(maxBytes / 3) * 4)
    const bin = atob(clean.slice(0, maxChars))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

function readImageDimensions(bytes: Uint8Array): { w: number; h: number } | null {
  // PNG: 89 50 4E 47 ... IHDR width@16, height@20 (big-endian)
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const w = view.getUint32(16, false)
    const h = view.getUint32(20, false)
    return w > 0 && h > 0 ? { w, h } : null
  }
  // GIF: GIF87a / GIF89a width@6, height@8 (little-endian)
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const w = view.getUint16(6, true)
    const h = view.getUint16(8, true)
    return w > 0 && h > 0 ? { w, h } : null
  }
  // JPEG: scan SOF0/SOF1/SOF2 markers
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) break
      const marker = bytes[i + 1]
      if (marker === 0xd8 || marker === 0xd9) { i += 2; continue }
      const len = (bytes[i + 2] << 8) | bytes[i + 3]
      if (len < 2) break
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const h = (bytes[i + 5] << 8) | bytes[i + 6]
        const w = (bytes[i + 7] << 8) | bytes[i + 8]
        return w > 0 && h > 0 ? { w, h } : null
      }
      i += 2 + len
    }
  }
  return null
}

/**
 * docx.js 的 htmlToContent 不支持 CSS `zoom`，将内联 data URI 图片上的
 * `style="...zoom:33%..."` 折算为显式像素宽高写入 style，使 Word 导出同步生效。
 */
function applyImgZoomForDocx(html: string): string {
  if (!/zoom\s*:/i.test(html)) return html
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const styleMatch = /\bstyle=(["'])([^"']*)\1/i.exec(tag)
    if (!styleMatch) return tag
    const style = styleMatch[2]
    const zoom = parseCssZoom(style)
    if (!zoom) return tag
    // 已有显式 width/height 时不覆盖
    if (/\b(?:width|height)\s*=/i.test(tag) || /(?:^|;)\s*(?:width|height)\s*:/i.test(style)) {
      return tag
    }
    const srcMatch = /\bsrc=(["'])data:image\/[^;]+;base64,([^"']+)\1/i.exec(tag)
    if (!srcMatch) return tag
    const bytes = decodeBase64Prefix(srcMatch[2])
    const dims = bytes ? readImageDimensions(bytes) : null
    if (!dims) return tag
    const w = Math.max(1, Math.round(dims.w * zoom))
    const h = Math.max(1, Math.round(dims.h * zoom))
    const sep = style.trim().endsWith(';') || !style.trim() ? '' : ';'
    const nextStyle = `${style}${sep}width:${w}px;height:${h}px;`
    return tag.replace(styleMatch[0], `style=${styleMatch[1]}${nextStyle}${styleMatch[1]}`)
  })
}

/**
 * 把 markdown 源导出成 docx 字节。
 *
 * 复用 `buildExportHtml` 的完整渲染管线（含 mermaid / shiki / KaTeX），再交给
 * `htmlToContent` 转成 Word 的 Paragraph / Table。失败不抛（htmlToContent
 * 对不认识的 HTML 只 warn），资源缺失降级见 warnings。
 */
export async function buildExportDocx(opts: ExportOptions): Promise<DocxExportResult> {
  const warnings: string[] = []

  const { html: rawHtml, warnings: renderWarnings } = await buildExportHtml({
    ...opts,
    darkMode: false,
    forceColorScheme: 'light',
    inlineAssets: true,
  })
  warnings.push(...renderWarnings)

  const html = applyImgZoomForDocx(rawHtml)
  const content = htmlToContent(html, {
    notes: 'footnotes',
    onWarning: (w) => warnings.push(`[${w.code}] ${w.message}`),
  })

  const doc = new Document({
    creator: 'Velo',
    title: opts.fileName,
    description: 'Exported from Velo',
    sections: [{ children: content }],
  })

  const blob = await Packer.toBlob(doc)
  return { bytes: new Uint8Array(await blob.arrayBuffer()), warnings }
}
