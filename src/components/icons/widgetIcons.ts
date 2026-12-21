// ProseMirror Widget innerHTML 专用的 SVG 字符串源。
//
// 为什么单独存在:Widget(代码块工具栏 / mermaid 工具栏 / TOC 删除按钮)
// 通过 innerHTML 注入 DOM,拿不到 Vue 组件实例,只能用字符串。集中在此
// 消除原本散落在 CodeHighlightWidget.ts / MermaidDecoration.ts /
// TocDecoration.ts 三处各自复制 chevron / trash 的问题。
//
// path 与 @lucide/vue 同名图标对齐;尺寸通过 size 参数传入,避免同一图标
// 在不同工具栏用不同尺寸时各抄一份。

/** 拼 complete <svg> 字符串,内部固定 24×24 网格 / lucide 描边约定。 */
function makeSvg(inner: string, size: number, strokeWidth = 2): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" width="${size}" height="${size}">${inner}</svg>`
}

const CHEVRON_DOWN_INNER = '<polyline points="6 9 12 15 18 9" />'
const CHEVRON_UP_INNER = '<polyline points="18 15 12 9 6 15" />'
const COPY_INNER
  = '<rect x="9" y="9" width="13" height="13" rx="2" ry="2" />'
  + '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />'
const CHECK_INNER = '<polyline points="20 6 9 17 4 12" />'
// code-xml:lucide 标准 path(左 < + 右 > + 中间斜杠 /)
const CODE_XML_INNER
  = '<path d="m18 16 4-4-4-4" />'
  + '<path d="m6 8-4 4 4 4" />'
  + '<path d="m14.5 4-5 16" />'
// wrap-text:lucide 标准 path(横线 + 弯曲箭头,表示自动换行)
const WRAP_TEXT_INNER
  = '<line x1="3" y1="6" x2="21" y2="6" />'
  + '<path d="M3 12h15a3 3 0 0 1 0 6h-4" />'
  + '<polyline points="16 16 14 18 16 20" />'
  + '<line x1="3" y1="18" x2="10" y2="18" />'
// nowrap:横线 + 右箭头,表示文本向右溢出不换行(与 wrap-text 对仗)
const NOWRAP_INNER
  = '<line x1="3" y1="6" x2="21" y2="6" />'
  + '<line x1="3" y1="12" x2="18" y2="12" />'
  + '<polyline points="15 9 18 12 15 15" />'
  + '<line x1="3" y1="18" x2="21" y2="18" />'
// list-ordered:lucide 标准 path(带序号的列表,表示行号开启态)
const LIST_ORDERED_INNER
  = '<line x1="10" y1="6" x2="21" y2="6" />'
  + '<line x1="10" y1="12" x2="21" y2="12" />'
  + '<line x1="10" y1="18" x2="21" y2="18" />'
  + '<path d="M4 6h1v4" /><path d="M4 10h2" /><path d="M6 18H4c0-1 2-2 2-3l-1-1c-.5 0-1 .5-1 1" />'
// align-justify:lucide 标准 path(等宽填充行,表示行号关闭态)
const ALIGN_JUSTIFY_INNER
  = '<line x1="3" y1="6" x2="21" y2="6" />'
  + '<line x1="3" y1="12" x2="21" y2="12" />'
  + '<line x1="3" y1="18" x2="21" y2="18" />'

// Trash2:lucide 标准 path(lid + body 合并,line 表中间两条竖线)
const TRASH_INNER
  = '<polyline points="3 6 5 6 21 6" />'
  + '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />'
  + '<line x1="10" y1="11" x2="10" y2="17" /><line x1="14" y1="11" x2="14" y2="17" />'

// image-off:lucide 标准 path(对角斜杠 + 缺角画框 + 山形 / 太阳残片)。
// path 抄自 @lucide/vue 的 image-off.mjs,不要手改,方便随版本核对。
const IMAGE_OFF_INNER
  = '<line x1="2" y1="2" x2="22" y2="22" />'
  + '<path d="M10.41 10.41a2 2 0 1 1-2.83-2.83" />'
  + '<line x1="13.5" y1="13.5" x2="6" y2="21" />'
  + '<line x1="18" y1="12" x2="21" y2="15" />'
  + '<path d="M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59" />'
  + '<path d="M21 15V5a2 2 0 0 0-2-2H9" />'

// maximize-2:lucide 标准 path(右上 + 左下对角双向箭头,表示放大预览)
const MAXIMIZE_2_INNER
  = '<polyline points="15 3 21 3 21 9" />'
  + '<polyline points="9 21 3 21 3 15" />'
  + '<line x1="21" y1="3" x2="14" y2="10" />'
  + '<line x1="3" y1="21" x2="10" y2="14" />'

// ellipsis(more-horizontal):lucide 标准 path(三个水平圆点,表示更多选项)
const ELLIPSIS_INNER
  = '<circle cx="12" cy="12" r="1" />'
  + '<circle cx="19" cy="12" r="1" />'
  + '<circle cx="5" cy="12" r="1" />'

/** 向下箭头(代码块语言下拉、mermaid 收起)。 */
export const chevronDownSvg = (size: number): string => makeSvg(CHEVRON_DOWN_INNER, size)

/** 向上箭头(mermaid 展开)。 */
export const chevronUpSvg = (size: number): string => makeSvg(CHEVRON_UP_INNER, size)

/** 复制图标(代码块复制按钮)。 */
export const copySvg = (size: number): string => makeSvg(COPY_INNER, size)

/** 对勾(代码块复制成功 flash)。描边略粗(2.5)以增强确认感。 */
export const checkSvg = (size: number): string => makeSvg(CHECK_INNER, size, 2.5)

/** 垃圾桶(mermaid 删除、TOC 删除)。 */
export const trashSvg = (size: number): string => makeSvg(TRASH_INNER, size)

/** code-xml 图标(图片源码编辑按钮)。 */
export const codeXmlSvg = (size: number): string => makeSvg(CODE_XML_INNER, size)

/** 自动换行图标(代码块 wrap toggle 按钮,wrap 开启态)。 */
export const wrapTextSvg = (size: number): string => makeSvg(WRAP_TEXT_INNER, size)

/** 不换行图标(代码块 wrap toggle 按钮,wrap 关闭态:横线 + 右箭头表示溢出)。 */
export const nowrapSvg = (size: number): string => makeSvg(NOWRAP_INNER, size)

/** 行号开启图标(带序号的列表,表示行号已开启)。 */
export const listOrderedSvg = (size: number): string => makeSvg(LIST_ORDERED_INNER, size)

/** 行号关闭图标(等宽填充行,表示行号已关闭)。 */
export const alignJustifySvg = (size: number): string => makeSvg(ALIGN_JUSTIFY_INNER, size)

/** image-off 图标(图片加载失败占位符)。描边收细到 1.5,与提示文案同重量级。 */
export const imageOffSvg = (size: number): string => makeSvg(IMAGE_OFF_INNER, size, 1.5)

/** maximize-2 图标(mermaid / 图片放大预览按钮)。 */
export const maximizeSvg = (size: number): string => makeSvg(MAXIMIZE_2_INNER, size)

/** ellipsis 图标(代码块更多选项按钮)。 */
export const ellipsisSvg = (size: number): string => makeSvg(ELLIPSIS_INNER, size)
