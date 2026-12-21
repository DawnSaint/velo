// Markdown → 自包含 HTML 文档。
//
// 复用 editor/markdownIO.ts 的同一份 unified pipeline(parse + 7 个 remark 插件),
// 保证导出 HTML 跟编辑器内看到的语义一致(GFM / 数学 / 警告框 / 高亮 / 空行
// 保留 / 链接 URL 空格 encode)。parse 出 mdast 后不走 PM doc(避免重复桥接),
// 也不走 remarkStringify(我们要 HTML 不是 markdown)—— 自写一个轻量 walker
// 把 mdast 树转成 HTML string,节点类型逐个 dispatch 到对应 helper:
//
//   - text → escapeHtml
//   - heading → h1..h6
//   - code (lang='mermaid') → mermaidHtml.renderMermaidSvg
//   - code (其他) → shikiHtml.renderCodeBlockHtml
//   - math (block / inline) → katexHtml.renderKatexHtml
//   - html (block / inline) → sanitizeHtml.sanitizeHtml
//   - image → <img>,src 走 convertFileSrc(asset:// 协议)
//   - link → <a href>
//   - inline marks(strong/emphasis/strike/highlight/link) → 嵌套 <em>/<strong>/...
//   - list / listItem / blockquote / thematicBreak / table → 对应 HTML
//   - alert → <div class="velo-alert velo-alert-{variant}">(对齐 editor schema toDOM)
//   - paragraph → <p>
//
// 整体文档包成 <!DOCTYPE html><html><head><style>...</style></head><body
// class="velo-editor {dark?}">...content...</body></html>。
//
// 关键设计:
// 1) **不走 PM doc**:markdown 源直接 parse 成 mdast → HTML 字符串,省去
//    pm doc → mdast 二次桥接,代码量更少,语义由 remark 一手决定。
// 2) **降级策略**:mermaid / katex 失败的块不会抛 —— 降级为源码 <pre> 显示
//    + 收进 warnings 数组,导出 HTML 完整无截断。
// 3) **dual themes → 单 theme + 自适应**:
//    - token 仍写 --shiki-light / --shiki-dark 双 hex(同编辑器)
//    - dark 命中靠 exportStyles.scss 的 @media (prefers-color-scheme: dark)
//    - 浏览器 / 打印机的系统暗色会接管,跟 GitHub README 同款
// 4) **image src 走 asset:// 协议**:convertFileSrc 拿到 asset:// URL,导出
//    HTML 在 Tauri webview 内打开能正常显示;若用户拿导出 HTML 到外部浏览器
//    看,asset:// 不会解析(已知限制,见 DECISIONS ADR-20251231-...)

import { convertFileSrc } from '@tauri-apps/api/core'
import type { Root, RootContent, PhrasingContent, Table } from 'mdast'

import { createParseProcessor } from '@/lib/markdown/parseProcessor'
import { parseHtmlImageSource } from '@/lib/markdown/imageSource'
import { footnoteSlug, isEmptyBrPlaceholder, isTocParagraph, slugifyHeading } from '@/lib/markdown/mdastUtils'
import {
  ensureLanguage,
  DEFAULT_LIGHT_THEME,
  DEFAULT_DARK_THEME,
} from '@/lib/codeHighlight/codeBlockLangs'
import { extractLangsFromDoc } from '@/lib/markdown/extractLangs'
import { resolveImageAssetAbsPath, extFromFileName, extToMime } from '@/utils/imagePath'
import { readFile } from '@/tauri/fs'

import { renderKatexHtml } from './katexHtml'
import { renderMermaidSvg, mermaidErrorHtml } from './mermaidHtml'
import { rasterizeSvgToPngDataUri } from './svgRaster'
import { renderCodeBlockHtml, codeBlockFallbackHtml } from './shikiHtml'
import { sanitizeHtml } from './sanitizeHtml'
import { get as emojiGet, has as emojiHas } from 'node-emoji'
import { loadKatexCssWithFontsInlined } from './katexCss'
import { buildFontFaceCss } from './fontFaceCss'
import { encodeExportDiag } from './diagnostics'

// ========== 入口 ==========

export interface ExportOptions {
  /** markdown 源文本。 */
  content: string
  /** 仅用于导出 HTML 的 <title> 标签。 */
  fileName: string
  /** 编辑器当前 darkMode —— 决定导出 HTML 的初始暗色(可被浏览器系统暗色覆盖)。 */
  darkMode: boolean
  /** 编辑器的 primaryColor(导出 HTML 用,跟编辑器主题色一致)。 */
  primaryColor: string
  /** 是否让主题色影响文档内容色。默认 false —— 文档内容用各自默认色。 */
  applyThemeColorToContent: boolean
  /** 编辑器的 fontFamily。 */
  fontFamily: string
  /** 编辑器的 fontMono（等宽字体族，注入导出 HTML --font-mono）。 */
  fontMono: string
  /** 编辑器的 fontSize(导出 HTML 用 px string)。 */
  fontSize: string
  /** 可选行距覆盖（默认走 CSS 1.75）。 */
  lineHeight?: number
  /** 可选正文最大宽度覆盖（px，默认走 CSS 880px，图片导出调宽时使用）。 */
  maxWidth?: number
  /** 可选水平内边距覆盖（px，图片导出调节左右留白时使用）。 */
  paddingX?: number
  /** 可选垂直内边距覆盖（px，图片导出调节上下留白时使用）。 */
  paddingY?: number
  /** 代码块是否自动换行以隐藏横向滚动条（图片导出 / 预览开启，避免静态图截断代码）。 */
  wrapCodeBlocks?: boolean
  /** 当前文件路径,用于解析相对图片路径;untitled 时为 null。 */
  currentFilePath: string | null
  /** 导出 HTML 的 lang 属性，默认 zh-CN。 */
  lang?: string
  /** 编辑器用户选的 light 主题;settings.codeLightTheme 兜底。 */
  lightTheme: string
  /** 编辑器用户选的 dark 主题;settings.codeDarkTheme 兜底。 */
  darkTheme: string
  /**
   * 是否把本地资源内联成 data URI / PNG(自包含)。默认 false。
   *
   * - **DOCX 导出要 true** —— `htmlToContent` 不下载任何图片(`asset://` 在它
   *   眼里就是 missing-image,直接丢),必须自包含。同时把 mermaid 内联 SVG
   *   光栅化成 PNG(docx 给 SVG 的 PNG fallback 是 1×1 透明占位,不光栅化,
   *   见 svgRaster.ts)。
   * - **HTML 导出保持 false** —— 文件小,且 `asset://` 在 Tauri webview 内可解析。
   *
   * 读文件 / 光栅化失败时降级(回 `convertFileSrc` / 内联 SVG)+ warnings,
   * 不中断导出。
   */
  inlineAssets?: boolean
  /**
   * 强制配色方案(仅图片导出用)。默认 undefined 保持自适应:
   * HTML 导出在浏览器里跟**系统**暗色走(`@media (prefers-color-scheme: dark)`)。
   * 图片导出的截图 webview 里媒体查询同样只认系统主题,会与编辑器设置的主题
   * (app 亮 + 系统暗 → 暗图)不一致,所以图片导出按 app 的 darkMode 把该媒体
   * 查询改写成恒命中('dark')/ 恒不命中('light')。同 PDF 用 `@media print`
   * 强制 light 的思路。
   */
  forceColorScheme?: 'light' | 'dark'
}

export interface ExportResult {
  /** 完整 HTML 文档字符串(含 <!DOCTYPE html><head><style>...</style>...</head><body>)。 */
  html: string
  /** 导出过程中产生的警告(失败的 mermaid 块 / 失败的代码块等),用于调试 / 反馈用户。 */
  warnings: string[]
}

// ========== HTML 转义 ==========

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

/**
 * Uint8Array → base64。分块 `String.fromCharCode` 避免大图片一次性展开
 * 撑爆 call stack(`apply` 的参数上限 ~65535)。
 *
 * 只在 Tauri webview / 浏览器里跑,用全局 `btoa`;不引 Buffer(那是 Node 专有,
 * 会让 Vite 需要 node polyfill)。
 */
function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

// ========== 主入口 ==========

export async function buildExportHtml(opts: ExportOptions): Promise<ExportResult> {
  const warnings: string[] = []
  const { content, fileName, darkMode, primaryColor, applyThemeColorToContent, fontFamily, fontMono, fontSize, currentFilePath, lightTheme, darkTheme } = opts

  // 1) markdown → mdast(复用主编辑器的 createParseProcessor 唯一解析链)
  const processor = createParseProcessor()
  // 必须走 runSync —— transformer 插件在 run 阶段才执行,parse 只跑 parser。
  const tree = processor.runSync(processor.parse(content) as Root) as Root

  // 2) 预装 doc 用到的 lang(getTokensSync miss 会触发 ensureLanguage,
  //    但我们想 await 完再走,避免首帧无高亮)
  const usedLangs = extractLangsFromDoc(content).filter((l: string) => l !== 'mermaid')
  // 同步预装只对 list 中存在的 lang 起效;shiki 内部去重,重复 call 安全
  await Promise.all(usedLangs.map((l: string) => ensureLanguage(l).catch(() => {})))

  // 3) 预扫 headings —— [TOC] 段落需要整篇 headings 来构建目录树,
  //    不能只看到 [TOC] 之后的内容(对齐编辑器:doc.descendants 走全文)
  const headings = collectMdastHeadings(tree.children as any[])
  const tocTree = buildTocTree(headings)

  // 4) mdast → HTML
  const bodyHtml = await mdastToHtml(tree.children, {
    currentFilePath,
    lightTheme,
    darkTheme,
    warnings,
    tocTree,
    inlineAssets: opts.inlineAssets ?? false,
  })

  // 4) 组装完整 HTML 文档
  const isDarkBody = opts.forceColorScheme ? opts.forceColorScheme === 'dark' : darkMode
  const bodyClasses = ['velo-editor']
  if (isDarkBody) bodyClasses.push('dark')
  if (opts.wrapCodeBlocks) bodyClasses.push('velo-wrap-code')

  // editor stylesheet 通过 ?inline 拿到编译后 CSS 字符串(同 _editor-base.scss 等所有 partials)
  // 走 Vite ?inline 静态 import 编译时 inline 进 bundle,运行时是字符串变量
  const editorCss = (await import('./exportStyles.css?inline')).default
  // KaTeX CSS 单独处理 —— 见 ./katexCss.ts:走 Vite ?raw 拿 katex.min.css
  // 原文(注意是 ?raw 不是 ?inline —— Vite 的 ?inline 在 dev/SSR 走 CSS 插件
  // 改写 url()、在 prod build 把 url() 变成 `new URL(...,import.meta.url).href`
  // JS 表达式,两类形态 regex 都匹配不到,见 docs/architecture/export.md),然后把每个
  // @font-face 的 src 改写成 woff2 base64 data URI 并 strip woff/ttf 引用,
  // 让导出 HTML 完全自包含(否则 url(fonts/...) 在外部 webview / 打印机 webview
  // 都解析不到,公式字体回退到系统字体,与编辑器内不一致)。
  const [katexCss, fontFaceCss] = await Promise.all([
    loadKatexCssWithFontsInlined(),
    // 内嵌字体 @font-face(按需 fetch + 内存缓存),让导出 HTML 在外部浏览器 /
    // 打印机 webview 内也使用同一套字体,不依赖 /fonts/... 路径。
    buildFontFaceCss(fontFamily, fontMono),
  ])

  const title = fileName || 'Velo Export'
  const docLang = opts.lang || 'zh-CN'
  const html = `<!DOCTYPE html>
<html lang="${escapeHtml(docLang)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)}</title>
<style>
:root {
  --md-primary-color: ${escapeHtml(primaryColor)};
  --md-font-family: ${escapeHtml(fontFamily)};
  --font-mono: ${escapeHtml(fontMono)};
  --md-font-size: ${escapeHtml(fontSize)};
  ${opts.lineHeight !== undefined ? `--md-line-height: ${opts.lineHeight};` : ''}
  ${opts.maxWidth !== undefined ? `--md-max-width: ${opts.maxWidth}px;` : ''}
  ${opts.paddingX !== undefined ? `--md-padding-x: ${opts.paddingX}px;` : ''}
  ${opts.paddingY !== undefined ? `--md-padding-y: ${opts.paddingY}px;` : ''}
  ${applyThemeColorToContent ? `--md-doc-primary-color: ${escapeHtml(primaryColor)};` : ''}
}
${editorCss}
${fontFaceCss}
${katexCss}
${opts.wrapCodeBlocks
  ? `.velo-editor pre,
.velo-editor pre code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  overflow-x: hidden;
}`
  : ''}
/* Adaptive dark mode for exported HTML via prefers-color-scheme */
@media (prefers-color-scheme: dark) {
  :root {
    --surface-1: #151820;
    --surface-2: #181b22;
    --surface-border: rgba(255, 255, 255, 0.07);
    --surface-hover: rgba(255, 255, 255, 0.05);
    --editor-text-muted: #aaa;
    --chrome-text-secondary: #8b93a1;
  }
  .velo-editor {
    background: var(--surface-2);
    color: #d4d4d4;
    --velo-table-border: var(--surface-border);
    --velo-table-header-bg: var(--surface-1);
    --velo-table-header-text: var(--chrome-text-secondary);
    --velo-table-row-hover: var(--surface-hover);
  }
  .velo-editor pre,
  .velo-editor pre span {
    background-color: var(--shiki-dark-bg, #0d1117);
    border-color: var(--shiki-dark-border, #30363d);
    color: var(--shiki-dark, #c9d1d9);
  }
  .velo-editor blockquote { color: var(--editor-text-muted); }
  .velo-editor h1, .velo-editor h2, .velo-editor h3, .velo-editor h4, .velo-editor h5, .velo-editor h6 {
    color: color-mix(in srgb, var(--md-doc-primary-color, #e0e0e0) 70%, white);
  }
  .velo-editor h2 {
    border-bottom-color: color-mix(in srgb, var(--md-doc-primary-color, #555) 40%, transparent);
  }
  .velo-editor a { color: #7aa6d8; }
  .velo-editor a:hover { color: #93b9e0; }
  .velo-editor th {
    background: var(--surface-1);
    color: var(--chrome-text-secondary);
  }
  .velo-editor th, .velo-editor td { border-color: var(--surface-border); }
  .velo-editor hr { border-top-color: var(--surface-border); }
  .velo-editor kbd {
    color: #c9d1d9;
    background: var(--surface-1);
    border-color: var(--surface-border);
  }
  .velo-editor mark {
    background: #5d4d00;
    color: #f0d96f;
  }
  .velo-editor details {
    background: var(--surface-1);
    border-color: var(--surface-border);
  }
  .velo-editor .velo-toc { background: var(--surface-1); }
  .velo-editor .velo-toc-link { color: var(--editor-text-muted); }
  .velo-editor .velo-alert { background: rgba(255, 255, 255, 0.04); }
}
@media print {
  .velo-editor {
    background: white;
    color: #333;
    --velo-table-border: #eceef1;
    --velo-table-header-bg: #f7f8fa;
    --velo-table-header-text: #646a73;
  }
  .velo-editor pre, .velo-editor pre span {
    background-color: var(--shiki-light-bg, #f7f8fa) !important;
    border-color: var(--shiki-light-border, #e1e4e8) !important;
    color: var(--shiki-light, #24292e) !important;
  }
  .velo-editor th { background: #f7f8fa; color: #646a73; }
  .velo-editor details { background: #f7f8fa; border-color: #e1e4e8; }
  .velo-editor a { color: #576b95; }
}
</style>
</head>
<body class="${bodyClasses.join(' ')}">
${bodyHtml}
</body>
</html>
`
  // 强制配色方案:把导出 HTML 里所有 `@media (prefers-color-scheme: dark)`
  // (htmlRenderer 内联块 + exportStyles.scss 编译块)改成恒命中 / 恒不命中,
  // 让截图 webview 的渲染跟随 app darkMode,而非系统主题。见 ExportOptions。
  if (opts.forceColorScheme) {
    const condition = opts.forceColorScheme === 'dark' ? 'all' : 'not all'
    return {
      html: html.replace(
        /@media\s*\(prefers-color-scheme:\s*dark\)/g,
        `@media ${condition}`,
      ),
      warnings,
    }
  }
  return { html, warnings }
}

// ========== mdast → HTML walker ==========

interface WalkContext {
  currentFilePath: string | null
  lightTheme: string
  darkTheme: string
  warnings: string[]
  /** 预扫整篇 doc 得到的 heading 树 —— 给 [TOC] 段落渲染用。 */
  tocTree: TocTreeNode[]
  /** 本地资源内联(图片 data URI / mermaid SVG 光栅化),见 ExportOptions.inlineAssets。 */
  inlineAssets: boolean
}

async function mdastToHtml(nodes: RootContent[], ctx: WalkContext): Promise<string> {
  const out: string[] = []
  for (const node of nodes) {
    out.push(await mdastNodeToHtml(node, ctx))
  }
  return out.join('')
}

async function mdastNodeToHtml(node: RootContent | any, ctx: WalkContext): Promise<string> {
  switch (node.type) {
    case 'paragraph': {
      // [TOC] 独占段落 → 渲染成目录 widget。对齐 markdownIO.ts:121-124
      // 的识别规则(整段只有一个 text 节点 + 内容是 "[TOC]" + 容忍首尾空白),
      // 以及编辑器内 TocDecoration.ts 的 DOM 结构(.velo-toc > .velo-toc-list
      // > .velo-toc-item > .velo-toc-link + 嵌套 ul)—— _editor-toc.scss 已
      // 通过 @forward 包含到 exportStyles.scss,所以样式自动命中。
      // 区别:编辑器走 span + JS click 滚动;导出 HTML 是静态,改用
      // <a href="#slug"> 让浏览器原生锚点跳转生效(对应 heading id)。
      if (isTocParagraph(node)) return renderTocHtml(ctx.tocTree)
      // preserveEmptyLine 注入的 <br /> 占位代表"1 个空段" —— 不渲染空 <p>
      if (isEmptyBrPlaceholder(node)) return ''
      const kids = (node.children as PhrasingContent[]) ?? []
      // 独占图片段落（Markdown `![alt](src)` 或独立 `<img>` HTML）复用 `.velo-image-inline`
      // 容器以对齐主编辑器的水平居中、圆角与最大尺寸限制。
      if (kids.length === 1 && (
        kids[0].type === 'image'
        || (kids[0].type === 'html' && parseHtmlImageSource(String((kids[0] as any).value ?? '')) !== null)
      )) {
        const inner = await mdastInlineToHtml(kids, ctx)
        return inner.trim() ? `<div class="velo-image-inline">${inner}</div>` : ''
      }
      const children = await mdastInlineToHtml(kids, ctx)
      if (!children.trim()) return ''
      return `<p>${children}</p>`
    }
    case 'heading': {
      const level = Math.min(Math.max(node.depth, 1), 6)
      const id = slugifyHeading(textOfChildren(node.children))
      const children = await mdastInlineToHtml(node.children as PhrasingContent[], ctx)
      return `<h${level}${id ? ` id="${escapeHtml(id)}"` : ''}>${children}</h${level}>`
    }
    case 'blockquote': {
      const inner = await mdastToHtml(node.children as RootContent[], ctx)
      return `<blockquote>${inner}</blockquote>`
    }
    case 'alert': {
      // remarkAlert 把带 [!TYPE] 首行的 blockquote 原地改成 alert 节点
      // (variant ∈ note/tip/important/warning/caution,children 为去掉标记行后的块)。
      // 结构对齐 editor schema 的 alert toDOM —— 单层 div,不包 blockquote。
      const variant = String(node.variant ?? 'note').toLowerCase()
      const inner = await mdastToHtml(node.children as RootContent[], ctx)
      return `<div class="velo-alert velo-alert-${variant}" data-type="alert" data-variant="${variant}">${inner}</div>`
    }
    case 'thematicBreak':
      return '<hr />'
    case 'code': {
      const lang = (node.lang ?? '').toLowerCase()
      const value = node.value ?? ''
      // mermaid 走独立路径:渲染为 SVG(pele,颜色走 --pele-* CSS 变量,
      // _mermaid.scss 已含 light/dark 两套,导出 HTML 自动跟随系统主题),
      // 失败降级为原文 <pre>
      if (lang === 'mermaid') {
        const { svg, error } = await renderMermaidSvg(value)
        if (svg) {
          // DOCX 模式:docx 给 SVG 的 PNG fallback 是 1×1 透明占位(它自己
          // 不光栅化),WPS 等查看器会看到空白。光栅化成真 PNG 再进 docx。
          // 失败降级回内联 SVG(Word 仍能显示)。
          if (ctx.inlineAssets) {
            const png = await rasterizeSvgToPngDataUri(svg)
            if (png) {
              return `<div class="velo-mermaid-block"><img src="${escapeHtml(png)}" alt="mermaid diagram" /></div>`
            }
            ctx.warnings.push(encodeExportDiag('WARN_MERMAID_RASTER_FALLBACK'))
          }
          return `<div class="velo-mermaid-block">${svg}</div>`
        }
        if (error) ctx.warnings.push(encodeExportDiag('WARN_MERMAID_PARSE_FAILED', { error }))
        return `<div class="velo-mermaid-block">${mermaidErrorHtml(value, error ?? 'unknown error')}</div>`
      }
      // 其他代码块走 shiki 高亮
      const result = await renderCodeBlockHtml({
        code: value,
        lang,
        lightTheme: ctx.lightTheme,
        darkTheme: ctx.darkTheme,
      })
      if (result.html) return result.html
      ctx.warnings.push(encodeExportDiag('WARN_CODE_HIGHLIGHT_FALLBACK', { lang: lang || 'plain' }))
      return codeBlockFallbackHtml(value, lang)
    }
    case 'math': {
      const { html, error } = await renderKatexHtml(node.value, true)
      if (error) ctx.warnings.push(encodeExportDiag('WARN_BLOCK_MATH_FAILED', { error }))
      return html
    }
    case 'list': {
      const tag = node.ordered ? 'ol' : 'ul'
      const start = node.ordered && node.start && node.start !== 1 ? ` start="${node.start}"` : ''
      const items: string[] = []
      for (const item of node.children) {
        items.push(await listItemToHtml(item, !!node.ordered, ctx))
      }
      return `<${tag}${start}>${items.join('')}</${tag}>`
    }
    case 'table':
      return await tableToHtml(node, ctx)
    case 'html': {
      // mdast html 节点(块级),原 attrs.value 是 raw HTML —— 走 DOMPurify 并重写内部本地 <img> src
      const raw = String(node.value ?? '')
      if (/^<br\s*\/?>$/i.test(raw.trim())) return ''
      const clean = sanitizeHtml(raw)
      const withImgs = await resolveHtmlImgSrcs(clean, ctx)
      // 独立 `<img ...>` 与主编辑器 markdownIO 一致，走 `.velo-image-inline` 实现水平居中
      if (parseHtmlImageSource(raw) !== null) {
        return `<div class="velo-image-inline">${withImgs}</div>`
      }
      return `<div class="velo-html-block">${withImgs}</div>`
    }
    case 'footnoteDefinition': {
      // 对齐编辑器 NodeView(FootnoteNodeViews.ts:createFootnoteDefinitionView)
      // 输出结构 —— 复用 _footnote.scss 已写好的 flex 布局,标号 + 描述在同一行;
      // 命名 / id 也对齐:label/content class,id 走 velo-fn-{slug}。
      // 描述里首段 paragraph 仍是 <p>,_footnote.scss 有
      //   `.footnote-definition .footnote-content > p { display: inline; margin: 0 }`
      // 把它解包成 inline,所以这里直接走 mdastToHtml 拿块级渲染就行。
      const label = String(node.identifier ?? '')
      const inner = await mdastToHtml(node.children as RootContent[], ctx)
      const slug = footnoteSlug(label)
      const labelEsc = escapeHtml(label)
      return `<div class="footnote-definition" id="velo-fn-${slug}" data-label="${labelEsc}">`
        + `<div class="footnote-label">${labelEsc}</div>`
        + `<div class="footnote-content">${inner}</div>`
        + `</div>`
    }
    case 'definition':
    case 'yaml':
    case 'toml':
      // 静默丢弃(跟 markdownIO 一致)
      return ''
    default:
      return ''
  }
}

async function listItemToHtml(item: any, _isOrdered: boolean, ctx: WalkContext): Promise<string> {
  // 任务列表:`checked` 不为 null 就是任务项,渲染 <input type="checkbox" disabled>
  const isTask = item.checked != null
  let checkbox = ''
  if (isTask) {
    const checked = item.checked ? ' checked' : ''
    checkbox = `<input type="checkbox" disabled${checked} /> `
  }
  // mdast listItem 必含首段 paragraph;复合格式(首段后跟嵌套 list / blockquote)
  // 也要求首段存在。导出 HTML 把首段 paragraph 解包成 inline(不包 <p>),
  // 跟 markdown 视觉一致;后续块级子节点原样渲染。
  const children = item.children as RootContent[]
  const parts: string[] = []
  for (let i = 0; i < children.length; i++) {
    const c = children[i]
    if (i === 0 && c.type === 'paragraph') {
      const inline = await mdastInlineToHtml((c as any).children ?? [], ctx)
      parts.push(inline)
    }
    else {
      parts.push(await mdastNodeToHtml(c, ctx))
    }
  }
  return `<li${isTask ? ' class="velo-task-item"' : ''}>${checkbox}${parts.join('')}</li>`
}

async function tableToHtml(node: Table, ctx: WalkContext): Promise<string> {
  if (!node.children?.length) return ''
  const align = node.align ?? []
  const rows: string[] = []
  for (let r = 0; r < node.children.length; r++) {
    const row = node.children[r]
    const cells: string[] = []
    for (let c = 0; c < row.children.length; c++) {
      const cell = row.children[c]
      const a = align[c]
      const style = a ? ` style="text-align:${a}"` : ''
      const tag = r === 0 ? 'th' : 'td'
      const inner = await mdastInlineToHtml(cell.children as PhrasingContent[], ctx)
      cells.push(`<${tag}${style}>${inner}</${tag}>`)
    }
    const rowTag = r === 0 ? 'tr' : 'tr'
    rows.push(`<${rowTag}>${cells.join('')}</${rowTag}>`)
  }
  return `<table>${rows.join('')}</table>`
}

// ========== inline → HTML ==========

async function mdastInlineToHtml(nodes: PhrasingContent[] | any[], ctx: WalkContext): Promise<string> {
  const out: string[] = []
  for (const node of mergeHtmlInlineRunsMdast(nodes)) {
    out.push(await inlineNodeToHtml(node, ctx))
  }
  return out.join('')
}

/**
 * 合并相邻的 html 行内节点 + 其间的纯文本节点,形成完整的 HTML 区域。
 *
 * 跟 editor/markdownIO.ts:mergeHtmlInlineRuns 同一问题:remark 把 `<kbd>Mod</kbd>`
 * 拆成 3 个 mdast 节点(html("<kbd>") / text("Mod") / html("</kbd>"))。若逐个
 * 走 sanitizeHtml,DOMPurify 把孤立的开标签 `<kbd>` 自动闭合成 `<kbd></kbd>`,
 * 文本 "Mod" 游离在外,闭标签被当 stray 丢弃 —— 视觉上 `<kbd>Mod</kbd>` 变成
 * `<kbd></kbd>Mod`,<sub>/<sup>/<mark> 同理失效。
 *
 * 这里复刻 editor 的标签栈状态机:遇到 html 节点开始缓冲,持续收 html + text
 * 直到标签栈清空(完整标签对已收齐),flush 成单个 html 节点,再由 inlineNodeToHtml
 * 的 `case 'html'` 把整段 raw HTML 一次性 sanitize —— 配对完整,DOMPurify 不会
 * 错位自闭。
 *
 * 已知限制(同 editor):HTML 区域内若夹带 mark(emphasis/strong 等)会丢 ——
 * 遇到非 html/text 节点先 flush 再透传,跟 editor 行为一致。
 */
function mergeHtmlInlineRunsMdast(nodes: PhrasingContent[] | any[]): PhrasingContent[] | any[] {
  const out: any[] = []
  let buf: string | null = null
  let openTags: string[] = []

  const flush = () => {
    if (buf !== null) {
      out.push({ type: 'html', value: buf })
      buf = null
      openTags = []
    }
  }

  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*\/?>/g

  for (const node of nodes) {
    if (node.type === 'html') {
      if (buf === null) buf = ''
      buf += node.value ?? ''
      for (const m of (node.value ?? '').matchAll(tagRe)) {
        const tag = m[1]
        const isClose = m[0].startsWith('</')
        const isSelfClose = m[0].endsWith('/>')
        if (isClose) {
          const idx = openTags.lastIndexOf(tag)
          if (idx >= 0) openTags.splice(idx, 1)
        }
        else if (!isSelfClose) {
          openTags.push(tag)
        }
      }
      if (openTags.length === 0) flush()
    }
    else if (node.type === 'text' && buf !== null) {
      buf += node.value ?? ''
    }
    else {
      flush()
      out.push(node)
    }
  }
  flush()
  return out
}

async function inlineNodeToHtml(node: PhrasingContent | any, ctx: WalkContext): Promise<string> {
  switch (node.type) {
    case 'text':
      return escapeHtml(node.value ?? '')
    case 'inlineCode':
      return `<code>${escapeHtml(node.value ?? '')}</code>`
    case 'emphasis': {
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<em>${inner}</em>`
    }
    case 'strong': {
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<strong>${inner}</strong>`
    }
    case 'delete': {
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<del>${inner}</del>`
    }
    case 'highlight': {
      // remarkHighlight 注入的 custom node,渲染为 <mark> 跟 editor 一致
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<mark>${inner}</mark>`
    }
    case 'underline': {
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<u>${inner}</u>`
    }
    case 'superscript': {
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<sup>${inner}</sup>`
    }
    case 'subscript': {
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<sub>${inner}</sub>`
    }
    case 'link': {
      // remarkEncodeLinkUrls 已把内部空格 encode 成 %20;导出 HTML 在外部
      // 浏览器里展示时需要可读 href,这里 decode 回原值(对照 markdownIO.ts:366-373)
      let href = node.url
      try { href = decodeURIComponent(href) } catch { /* 原样 */ }
      // 内部锚点:fragment 必须跟 heading id 同源 slugify,否则浏览器把空格
      // url-encode 成 %20(地址栏出现 #%20Foo%20Bar)而 heading id 走的是
      // slugify(小写 + 空格替 `-`),两边对不上 → HTML 点了没效果、PDF 不变成
      // 可点击链接。编辑器内 ctrl+click 是靠 linkClick.ts 运行时 fallback
      // 匹配命中的,导出的静态 HTML 没这层 JS 兜底,只能在产出时把 fragment
      // 写对。外部 URL 的 fragment(https://x.com/page#sec)不动 —— 远端 id
      // 由远端决定。
      if (href.startsWith('#')) {
        href = '#' + slugifyHeading(href.slice(1))
      }
      const title = node.title ? ` title="${escapeHtml(node.title)}"` : ''
      const inner = await mdastInlineToHtml(node.children, ctx)
      return `<a href="${escapeHtml(href)}"${title}>${inner}</a>`
    }
    case 'image': {
      const alt = escapeHtml(node.alt ?? '')
      const title = node.title ? ` title="${escapeHtml(node.title)}"` : ''
      const isRemote = /^(https?:|data:|asset:|tauri:|file:)/i.test(node.url)
      // DOCX 导出路径:htmlToContent 不下载图片,asset:// 会当 missing-image 丢。
      // 读文件转 data URI 自包含(同 KaTeX 字体内联的取舍);失败降级回 asset://
      // + warning,不中断导出。HTML 导出默认不内联(见 ExportOptions.inlineAssets)。
      if (ctx.inlineAssets && !isRemote) {
        const abs = resolveImageAssetAbsPath(node.url, ctx.currentFilePath)
        try {
          const bytes = await readFile(abs)
          const mime = extToMime(extFromFileName(node.url))
          const dataUri = `data:${mime};base64,${uint8ToBase64(bytes)}`
          return `<img src="${escapeHtml(dataUri)}" alt="${alt}"${title} />`
        }
        catch (e) {
          ctx.warnings.push(encodeExportDiag('WARN_IMAGE_EMBED_FAILED', {
            url: node.url,
            error: e instanceof Error ? e.message : String(e),
          }))
        }
      }
      let src = node.url
      // 跟 editor 内 proxyDomURL 一致:有 currentFilePath 时把相对路径走
      // convertFileSrc 转成 asset://;无 currentFilePath 走原值(可能已
      // 是 http(s):// / data: / 等)
      if (ctx.currentFilePath && !isRemote) {
        const abs = resolveImageAssetAbsPath(node.url, ctx.currentFilePath)
        src = convertFileSrc(abs)
      }
      return `<img src="${escapeHtml(src)}" alt="${alt}"${title} />`
    }
    case 'break':
      return '<br />'
    case 'inlineMath': {
      const { html, error } = await renderKatexHtml(node.value, false)
      if (error) ctx.warnings.push(encodeExportDiag('WARN_INLINE_MATH_FAILED', { error }))
      return html
    }
    case 'footnoteReference': {
      // 对齐编辑器 NodeView:href=#velo-fn-{slug}。
      // class 用 footnote-ref(无 velo- 前缀)而非编辑器的 .footnote-ref-node:
      // 编辑器内 <sup> 是 contentEditable 的(NodeView 把 textContent 当 label),
      // .footnote-ref-node 的规则带 cursor:text / outline:none / user-select /
      // :focus 等 contentEditable 专有样式,套在静态 <sup><a> 上要么无意义要么
      // 冲突;故 walker 拆开类名,_footnote.scss 给 .footnote-ref 单独写一份
      // 镜像规则(共享 --md-primary-color 主色 + 同款 hover 高亮,<a> 继承
      // color + 去 underline),保证导出 HTML 视觉与编辑器对齐。
      const label = String(node.identifier ?? '')
      const slug = footnoteSlug(label)
      const labelEsc = escapeHtml(label)
      return `<sup class="footnote-ref"><a href="#velo-fn-${slug}">${labelEsc}</a></sup>`
    }
    case 'html': {
      // mdast html 节点(行内),DOMPurify 清洗并重写内部本地 <img> src
      const clean = sanitizeHtml(node.value ?? '')
      return await resolveHtmlImgSrcs(clean, ctx)
    }
    case 'emoji': {
      // remarkEmoji 注入的 emoji 节点 → 输出 Unicode emoji 字符(纯文本)
      const shortcode = String(node.shortcode ?? '')
      if (shortcode && emojiHas(shortcode)) {
        return emojiGet(shortcode) ?? `:${shortcode}:`
      }
      return `:${shortcode}:`
    }
    default:
      return ''
  }
}

// ========== helper ==========

function textOfChildren(children: any[]): string {
  const parts: string[] = []
  for (const c of children ?? []) {
    if (c.type === 'text') parts.push(c.value ?? '')
    else if (c.type === 'inlineCode') parts.push(c.value ?? '')
    else if (c.children) parts.push(textOfChildren(c.children))
  }
  return parts.join('').trim()
}

// ========== [TOC] ==========

interface TocTreeNode {
  level: number  // 1..6
  text: string
  slug: string
  children: TocTreeNode[]
}

/**
 * 预扫整篇 mdast 树收集所有 heading —— 给 [TOC] 用。对齐编辑器
 * TocDecoration.ts:collectHeadings(doc.descendants) 走全文(不看 [TOC]
 * 出现位置)。heading 文本走 textOfChildren 抽 plain text,与 walker
 * 给 `<h{level} id=...>` 写 id 时用的 slug 源同款,保证目录链接跟
 * heading id 一一对得上。
 */
function collectMdastHeadings(nodes: any[]): { level: number; text: string; slug: string }[] {
  const headings: { level: number; text: string; slug: string }[] = []
  const visit = (ns: any[]) => {
    for (const n of ns) {
      if (n.type === 'heading') {
        const level = Math.min(Math.max(n.depth ?? 1, 1), 6)
        const text = textOfChildren(n.children ?? [])
        if (text) headings.push({ level, text, slug: slugifyHeading(text) })
        continue  // heading 不递归(它没有 block children)
      }
      if (Array.isArray(n.children)) visit(n.children)
    }
  }
  visit(nodes)
  return headings
}

/** 把线性 heading 列表按 level 嵌套成树(同 TocDecoration.ts:buildTree 语义)。 */
function buildTocTree(flat: { level: number; text: string; slug: string }[]): TocTreeNode[] {
  const root: TocTreeNode[] = []
  const stack: TocTreeNode[] = []
  for (const h of flat) {
    const node: TocTreeNode = { level: h.level, text: h.text, slug: h.slug, children: [] }
    while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop()
    if (stack.length === 0) root.push(node)
    else stack[stack.length - 1].children.push(node)
    stack.push(node)
  }
  return root
}

function renderTocHtml(tree: TocTreeNode[]): string {
  if (tree.length === 0) {
    // 对齐 TocDecoration.ts:makeTocWidget 的空态文案
    return `<div class="velo-toc"><p class="velo-toc-empty">No headings in this document</p></div>`
  }
  const items = tree.map(renderTocItem).join('')
  return `<div class="velo-toc"><ul class="velo-toc-list">${items}</ul></div>`
}

function renderTocItem(node: TocTreeNode): string {
  // 用 <a href="#slug"> 代替编辑器的 <span> + JS click —— 静态导出无 JS,
  // 原生锚点跳转即可。_editor-toc.scss 里 .velo-toc-link 已经 text-decoration:none
  // + color:#666,挂在 <a> 上视觉与编辑器一致(不被默认蓝色 underline 影响)。
  const text = escapeHtml(node.text)
  const href = node.slug ? `#${escapeHtml(node.slug)}` : '#'
  // 对齐 TocDecoration.ts:buildItem 的 --toc-level = level - 1(h1 → 0)
  const levelVar = node.level - 1
  const inner = node.children.length
    ? `<ul class="velo-toc-list">${node.children.map(renderTocItem).join('')}</ul>`
    : ''
  return `<li class="velo-toc-item" style="--toc-level: ${levelVar}">`
    + `<a class="velo-toc-link" href="${href}">${text}</a>`
    + inner
    + `</li>`
}

/** 重写 sanitized HTML 中本地 <img src="...">（inlineAssets → data URI，否则 asset://）。 */
async function resolveHtmlImgSrcs(html: string, ctx: WalkContext): Promise<string> {
  if (!/<img\b/i.test(html)) return html
  const re = /(<img\b[^>]*?\bsrc=)(["'])([^"']+)\2/gi
  const matches = Array.from(html.matchAll(re))
  if (matches.length === 0) return html

  let out = ''
  let lastIdx = 0
  for (const m of matches) {
    const start = m.index ?? 0
    out += html.slice(lastIdx, start)
    const prefix = m[1]
    const quote = m[2]
    const rawUrl = m[3]
    const isRemote = /^(https?:|data:|asset:|tauri:|file:)/i.test(rawUrl)
    let nextUrl = rawUrl
    if (!isRemote) {
      const abs = resolveImageAssetAbsPath(rawUrl, ctx.currentFilePath)
      if (ctx.inlineAssets) {
        try {
          const bytes = await readFile(abs)
          const mime = extToMime(extFromFileName(rawUrl))
          nextUrl = `data:${mime};base64,${uint8ToBase64(bytes)}`
        }
        catch (e) {
          ctx.warnings.push(encodeExportDiag('WARN_IMAGE_EMBED_FAILED', {
            url: rawUrl,
            error: e instanceof Error ? e.message : String(e),
          }))
          if (ctx.currentFilePath) nextUrl = convertFileSrc(abs)
        }
      }
      else if (ctx.currentFilePath) {
        nextUrl = convertFileSrc(abs)
      }
    }
    out += `${prefix}${quote}${escapeHtml(nextUrl)}${quote}`
    lastIdx = start + m[0].length
  }
  out += html.slice(lastIdx)
  return out
}

/** 给测试用:把缺省 light / dark 主题填充成 DEFAULT_*。 */
export function resolveExportThemes(opts: Partial<ExportOptions> & Pick<ExportOptions, 'content' | 'fileName' | 'darkMode' | 'primaryColor' | 'applyThemeColorToContent' | 'fontFamily' | 'fontMono' | 'fontSize' | 'currentFilePath'>): ExportOptions {
  return {
    ...opts,
    lightTheme: opts.lightTheme ?? DEFAULT_LIGHT_THEME,
    darkTheme: opts.darkTheme ?? DEFAULT_DARK_THEME,
  }
}
