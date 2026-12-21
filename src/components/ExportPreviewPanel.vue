<script setup lang="ts">
// 统一导出预览面板 —— 点击导出直接进入，支持切换 PDF / Word / HTML / 图片。
//
// - PDF：纯前端 Display List 分页预览，与最终 PDF 共用同一份布局树；改页边距 /
//   纸张大小 / 字号 / 行距 / 页码只走同步 relayout。
// - Word / HTML / 图片：复用 buildExportHtml 在沙盒 iframe 中实时预览（无分页），
//   仅展示各自真实生效的参数，确认后走 exportStore.exportDocument 写盘。

import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type ComponentPublicInstance } from 'vue'
import { Loader2, Minus, Plus } from '@lucide/vue'
import { currentLocale, useI18n } from '@/i18n'
import { useDocumentStore } from '@/stores/document'
import { useEditorStore } from '@/stores/editor'
import {
  EXPORT_TYPES,
  loadExportHtml,
  useExportStore,
  type ExportColorScheme,
  type ExportType,
  type ImageExportFormat,
} from '@/stores/export'
import { useNotifyStore } from '@/stores/notify'
import { save as saveDialog } from '@/tauri/dialog'
import { writeFile } from '@/tauri/fs'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { formatDiagnostic, formatError } from '@/utils/formatError'
import VeloSelect from '@/components/settings/VeloSelect.vue'
// 纸张表是纯常量，直接从 types 子模块取 —— 避免把整个 PDF 引擎拉进主包
// （引擎仍走下面的动态 import）。
import { PDF_PAPER_SIZES } from '@/lib/export/pdfPreview/types'
import type { PdfPaperSize } from '@/lib/export/pdfPreview/types'
import type { PdfBuild, PdfDocument, PdfLayoutOptions } from '@/lib/export/pdfPreview'

type Engine = typeof import('@/lib/export/pdfPreview')

const { t } = useI18n()
const exportStore = useExportStore()
const documentStore = useDocumentStore()
const editorStore = useEditorStore()
const notify = useNotifyStore()

const open = computed(() => exportStore.previewOpen)
const activeType = computed<ExportType>(() => exportStore.selectedType)
const isPdf = computed(() => activeType.value === 'pdf')

// ---- PDF 引擎状态 ----
const engine = ref<Engine | null>(null)
const build = ref<PdfBuild | null>(null)
const doc = ref<PdfDocument | null>(null)
const pagesRef = ref<HTMLElement | null>(null)
const pdfLoading = ref(false)
const pdfExporting = ref(false)
const buildMs = ref(0)
const layoutMs = ref(0)
const renderMs = ref(0)
let pdfBuildSeq = 0
let lastPdfBuildKey = ''
let pdfLayoutDirty = false
/** 构建 / 重排 / 绘制耗时仅 dev 环境展示 */
const isDev = import.meta.env.DEV

// ---- 非 PDF（Word / HTML / 图片）预览状态 ----
const webPreviewHtml = ref('')
const webPreviewHeight = ref(600)
const webPreviewLoading = ref(false)
const webPreviewReady = ref(false)
const webIframeRef = ref<HTMLIFrameElement | null>(null)
let webPreviewSeq = 0
let lastWebContentKey = ''
let webStyleRaf = 0

const canvasRef = ref<HTMLElement | null>(null)
const errorText = ref('')

const isExporting = computed(() => pdfExporting.value || exportStore.exporting)

function defaultEditorFontSizePx(): number {
  const parsed = Number.parseFloat(editorStore.fontSize)
  if (!Number.isFinite(parsed)) return 16
  return Math.min(24, Math.max(12, Math.round(parsed)))
}

// ---- 各格式独立参数 ----
const pdfColorScheme = ref<ExportColorScheme>('auto')
const pdfOpts = reactive<PdfLayoutOptions>({
  margins: { horizontal: 16, vertical: 18 },
  paperSize: 'a4',
  fontSize: 12,
  lineHeight: 1.75,
  showHeader: false,
  showFooter: true,
  headerText: '',
  dark: editorStore.darkMode,
  primaryColor: editorStore.primaryColor,
})

const docxOpts = reactive({
  fontSize: defaultEditorFontSizePx(),
  lineHeight: 1.75,
})

const htmlOpts = reactive<{
  fontSize: number
  lineHeight: number
  colorScheme: ExportColorScheme
}>({
  fontSize: defaultEditorFontSizePx(),
  lineHeight: 1.75,
  colorScheme: 'auto',
})

const imageOpts = reactive<{
  format: ImageExportFormat
  width: number
  paddingX: number
  paddingY: number
  fontSize: number
  lineHeight: number
  colorScheme: ExportColorScheme
}>({
  format: 'png',
  width: 880,
  paddingX: 40,
  paddingY: 40,
  fontSize: defaultEditorFontSizePx(),
  lineHeight: 1.75,
  colorScheme: 'auto',
})

const DEFAULT_WEB_PREVIEW_WIDTH = 760
const WEB_SKELETON_HEIGHT = 680
const IMAGE_WIDTH_MIN = 480
const IMAGE_WIDTH_MAX = 1200
const IMAGE_PADDING_MIN = 16
const IMAGE_PADDING_MAX = 96
const DEFAULT_IMAGE_PADDING = 40

function resolveColorSchemeDark(scheme: ExportColorScheme): boolean {
  return scheme === 'auto' ? editorStore.darkMode : scheme === 'dark'
}

const resolvedPdfDark = computed(() => resolveColorSchemeDark(pdfColorScheme.value))

const webPreviewWidth = computed(() => (activeType.value === 'image' ? imageOpts.width : DEFAULT_WEB_PREVIEW_WIDTH))
const webPreviewDark = computed(() => {
  if (activeType.value === 'docx') return false
  if (activeType.value === 'image') return resolveColorSchemeDark(imageOpts.colorScheme)
  return resolveColorSchemeDark(htmlOpts.colorScheme)
})

/** 纸张下拉选项直接来自 PDF_PAPER_SIZES —— 新增纸张不必改这里。 */
const paperOptions = Object.entries(PDF_PAPER_SIZES).map(([value, spec]) => ({
  value,
  label: spec.label,
}))
const paperSize = computed({
  get: () => pdfOpts.paperSize ?? 'a4',
  set: (v: string) => { pdfOpts.paperSize = v as PdfPaperSize },
})

const imageFormatOptions: { value: ImageExportFormat; label: string }[] = [
  { value: 'png', label: 'PNG' },
  { value: 'jpeg', label: 'JPEG' },
]
const imageFormatModel = computed({
  get: () => imageOpts.format,
  set: (v: string) => { imageOpts.format = v as ImageExportFormat },
})

const colorSchemeOptions = computed<{ value: ExportColorScheme; label: string }[]>(() => [
  { value: 'auto', label: t('export.preview.colorSchemeAuto') },
  { value: 'light', label: t('export.preview.colorSchemeLight') },
  { value: 'dark', label: t('export.preview.colorSchemeDark') },
])
const pdfColorSchemeModel = computed({
  get: () => pdfColorScheme.value,
  set: (v: string) => { pdfColorScheme.value = v as ExportColorScheme },
})
const htmlColorSchemeModel = computed({
  get: () => htmlOpts.colorScheme,
  set: (v: string) => { htmlOpts.colorScheme = v as ExportColorScheme },
})
const imageColorSchemeModel = computed({
  get: () => imageOpts.colorScheme,
  set: (v: string) => { imageOpts.colorScheme = v as ExportColorScheme },
})

/** 预览视图缩放范围与步进（与页面字号 / 纸张大小正交，仅缩放画布视图）。 */
const MIN_ZOOM = 0.25
const MAX_ZOOM = 3
const DEFAULT_ZOOM = 1
const PAGE_GAP = 24
const REDRAW_DEBOUNCE_MS = 120

const zoom = ref(DEFAULT_ZOOM)
/** 用户手动缩放后保持其倍率；切换格式或重新打开时恢复按视口自适应。 */
const userZoomed = ref(false)
/** PDF 专用：当前 pagesRef 已按此倍率渲染；交互期靠 CSS scale 跟随，停顿后重绘回矢量锐利。 */
const renderedScale = ref(DEFAULT_ZOOM)
const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)

const showPdfSkeleton = computed(() => isPdf.value && pdfLoading.value)
const showWebSkeleton = computed(() => (
  !isPdf.value && !webPreviewReady.value && (webPreviewLoading.value || Boolean(webPreviewHtml.value))
))

const hasPreviewContent = computed(() => (
  isPdf.value
    ? Boolean(doc.value) && !pdfLoading.value
    : Boolean(webPreviewHtml.value) && webPreviewReady.value
))

const pdfPaperSpec = computed(() => PDF_PAPER_SIZES[pdfOpts.paperSize ?? 'a4'])

const pdfStageSizerStyle = computed(() => {
  if (showPdfSkeleton.value) {
    return {
      width: `${pdfPaperSpec.value.width * zoom.value}px`,
      height: `${pdfPaperSpec.value.height * zoom.value}px`,
    }
  }
  const d = doc.value
  if (!d || d.pages.length === 0) return {}
  const n = d.pages.length
  return {
    width: `${d.pageWidth * zoom.value}px`,
    height: `${(n * d.pageHeight + Math.max(0, n - 1) * PAGE_GAP) * zoom.value}px`,
  }
})

const webStageSizerStyle = computed(() => {
  const h = showWebSkeleton.value ? WEB_SKELETON_HEIGHT : webPreviewHeight.value
  return {
    width: `${webPreviewWidth.value * zoom.value}px`,
    height: `${h * zoom.value}px`,
  }
})

const pdfSkeletonStyle = computed(() => ({
  width: `${pdfPaperSpec.value.width}px`,
  height: `${pdfPaperSpec.value.height}px`,
  transform: Math.abs(zoom.value - 1) > 0.0005 ? `scale(${zoom.value})` : undefined,
  transformOrigin: '0 0',
}))

const webSkeletonStyle = computed(() => ({
  width: `${webPreviewWidth.value}px`,
  height: `${WEB_SKELETON_HEIGHT}px`,
  transform: Math.abs(zoom.value - 1) > 0.0005 ? `scale(${zoom.value})` : undefined,
  transformOrigin: '0 0',
}))

const pagesStyle = computed(() => {
  const ratio = zoom.value / renderedScale.value
  const style: Record<string, string> = {
    gap: `${PAGE_GAP * renderedScale.value}px`,
  }
  if (Math.abs(ratio - 1) > 0.0005) {
    style.transform = `scale(${ratio})`
    style.transformOrigin = '0 0'
  }
  return style
})

const webFrameWrapperStyle = computed(() => ({
  width: `${webPreviewWidth.value}px`,
  height: `${webPreviewHeight.value}px`,
  transform: Math.abs(zoom.value - 1) > 0.0005 ? `scale(${zoom.value})` : undefined,
  transformOrigin: '0 0',
}))

const pageCount = computed(() => doc.value?.pages.length ?? 0)
const warnCount = computed(() => (doc.value?.warnings.length ?? 0) + (doc.value?.missingGlyphs.length ?? 0))

const sectionHeading = computed(() => {
  if (activeType.value === 'pdf') return t('export.pdfPreview.pageParams')
  if (activeType.value === 'image') return t('export.preview.imageParams')
  return t('export.preview.typographyParams')
})

const exportButtonLabel = computed(() => {
  if (isExporting.value) return t('export.panel.exporting')
  switch (activeType.value) {
    case 'pdf': return t('export.pdfPreview.exportPdf')
    case 'docx': return t('export.preview.exportDocx')
    case 'html': return t('export.preview.exportHtml')
    case 'image':
    default: return t('export.preview.exportImage')
  }
})

function formatTabLabel(type: ExportType, fallback: string): string {
  return type === 'image' ? t('export.types.image') : fallback
}

function pdfSource() {
  return {
    content: documentStore.content,
    currentFilePath: documentStore.currentFilePath,
    lightTheme: editorStore.codeLightTheme,
    darkTheme: editorStore.codeDarkTheme,
    fontFamily: editorStore.fontFamily,
    fontMono: editorStore.fontMono,
  }
}

// ---- 拖拽条（样式严格对齐设置里的 velo-slider：直线 + 可拖圆，pointer 捕获）----
const MARGIN_MIN = 5
const MARGIN_MAX = 60

function useSlider(read: () => number, write: (v: number) => void, min: number, max: number, step: number) {
  const track = ref<HTMLElement | null>(null)
  const pointerId = ref<number | null>(null)
  const draggingRatio = ref<number | null>(null)

  const active = computed(() => {
    if (draggingRatio.value !== null) {
      const raw = min + draggingRatio.value * (max - min)
      return Number((Math.round(raw / step) * step).toFixed(3))
    }
    return read()
  })
  const ratio = computed(() => (active.value - min) / (max - min))

  function ratioFromClientX(clientX: number): number {
    const el = track.value
    if (!el) return 0
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return 0
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  }
  function commit(r: number) {
    const raw = min + r * (max - min)
    write(Number((Math.round(raw / step) * step).toFixed(3)))
  }
  function onDown(e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    track.value?.setPointerCapture(e.pointerId)
    pointerId.value = e.pointerId
    draggingRatio.value = ratioFromClientX(e.clientX)
  }
  function onMove(e: PointerEvent) {
    if (pointerId.value !== e.pointerId) return
    e.preventDefault()
    draggingRatio.value = ratioFromClientX(e.clientX)
  }
  function onUp(e: PointerEvent) {
    if (pointerId.value !== e.pointerId) return
    if (draggingRatio.value !== null) commit(draggingRatio.value)
    draggingRatio.value = null
    pointerId.value = null
    track.value?.releasePointerCapture(e.pointerId)
  }
  const attach = (el: Element | ComponentPublicInstance | null) => {
    track.value = el && '$el' in el ? (el.$el as HTMLElement | null) : (el as HTMLElement | null)
  }
  return { track, attach, draggingRatio, active, ratio, onDown, onMove, onUp }
}

// PDF 滑块
const marginH = reactive(useSlider(() => pdfOpts.margins.horizontal, v => { pdfOpts.margins.horizontal = v }, MARGIN_MIN, MARGIN_MAX, 1))
const marginV = reactive(useSlider(() => pdfOpts.margins.vertical, v => { pdfOpts.margins.vertical = v }, MARGIN_MIN, MARGIN_MAX, 1))
const pdfFontSize = reactive(useSlider(() => pdfOpts.fontSize, v => { pdfOpts.fontSize = v }, 8, 20, 0.5))
const pdfLineHeight = reactive(useSlider(() => pdfOpts.lineHeight, v => { pdfOpts.lineHeight = v }, 1.2, 2.4, 0.05))

// 非 PDF 滑块（按当前格式读写各自的独立 state）
const webFontSize = reactive(useSlider(
  () => (activeType.value === 'docx' ? docxOpts.fontSize : activeType.value === 'html' ? htmlOpts.fontSize : imageOpts.fontSize),
  (v) => {
    if (activeType.value === 'docx') docxOpts.fontSize = v
    else if (activeType.value === 'html') htmlOpts.fontSize = v
    else if (activeType.value === 'image') imageOpts.fontSize = v
  },
  12,
  24,
  1,
))
const webLineHeight = reactive(useSlider(
  () => (activeType.value === 'docx' ? docxOpts.lineHeight : activeType.value === 'html' ? htmlOpts.lineHeight : imageOpts.lineHeight),
  (v) => {
    if (activeType.value === 'docx') docxOpts.lineHeight = v
    else if (activeType.value === 'html') htmlOpts.lineHeight = v
    else if (activeType.value === 'image') imageOpts.lineHeight = v
  },
  1.2,
  2.4,
  0.05,
))
const imageWidthSlider = reactive(useSlider(
  () => imageOpts.width,
  v => { imageOpts.width = v },
  IMAGE_WIDTH_MIN,
  IMAGE_WIDTH_MAX,
  20,
))
const imagePaddingXSlider = reactive(useSlider(
  () => imageOpts.paddingX,
  v => { imageOpts.paddingX = v },
  IMAGE_PADDING_MIN,
  IMAGE_PADDING_MAX,
  4,
))
const imagePaddingYSlider = reactive(useSlider(
  () => imageOpts.paddingY,
  v => { imageOpts.paddingY = v },
  IMAGE_PADDING_MIN,
  IMAGE_PADDING_MAX,
  4,
))

// ---- 缩放逻辑（所有格式共用） ----
let raf = 0
function scheduleDraw() {
  if (raf) cancelAnimationFrame(raf)
  raf = requestAnimationFrame(() => { raf = 0; void drawPdf() })
}

let zoomRedrawTimer: ReturnType<typeof setTimeout> | null = null
function scheduleZoomRedraw() {
  if (!isPdf.value) return
  if (zoomRedrawTimer) clearTimeout(zoomRedrawTimer)
  zoomRedrawTimer = setTimeout(() => {
    zoomRedrawTimer = null
    if (!open.value || !isPdf.value || !doc.value) return
    if (Math.abs(zoom.value - renderedScale.value) <= 0.0005) return
    scheduleDraw()
  }, REDRAW_DEBOUNCE_MS)
}

/** 以视口内 (clientX, clientY)（缺省为画布中心）为锚点缩放：锚点下的内容尽量保持原地不动。 */
function setZoom(target: number, clientX?: number, clientY?: number) {
  const oldZoom = zoom.value
  const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(target.toFixed(4))))
  if (Math.abs(nextZoom - oldZoom) < 0.0001) return

  const canvas = canvasRef.value
  const contentWidth = isPdf.value ? doc.value?.pageWidth : webPreviewWidth.value

  if (!canvas || !contentWidth) {
    zoom.value = nextZoom
    scheduleZoomRedraw()
    return
  }

  const canvasRect = canvas.getBoundingClientRect()
  const cx = clientX ?? (canvasRect.left + canvasRect.width / 2)
  const cy = clientY ?? (canvasRect.top + canvasRect.height / 2)
  const viewX = cx - canvasRect.left
  const viewY = cy - canvasRect.top

  const cs = getComputedStyle(canvas)
  const padLeft = parseFloat(cs.paddingLeft) || 0
  const padRight = parseFloat(cs.paddingRight) || 0
  const padTop = parseFloat(cs.paddingTop) || 0
  const innerW = canvas.clientWidth - padLeft - padRight
  const oldSizerLeft = padLeft + Math.max(0, (innerW - contentWidth * oldZoom) / 2)
  const anchorX = canvas.scrollLeft + viewX - oldSizerLeft
  const anchorY = canvas.scrollTop + viewY - padTop
  const k = nextZoom / oldZoom

  zoom.value = nextZoom
  scheduleZoomRedraw()

  void nextTick(() => {
    const curInnerW = canvas.clientWidth - padLeft - padRight
    const newSizerLeft = padLeft + Math.max(0, (curInnerW - contentWidth * nextZoom) / 2)
    canvas.scrollLeft = Math.max(0, newSizerLeft + anchorX * k - viewX)
    canvas.scrollTop = Math.max(0, padTop + anchorY * k - viewY)
  })
}

function computeFitZoom(): number {
  const canvas = canvasRef.value
  const contentWidth = isPdf.value ? (doc.value?.pageWidth ?? pdfPaperSpec.value.width) : webPreviewWidth.value
  if (!canvas || !contentWidth) return DEFAULT_ZOOM
  const cs = getComputedStyle(canvas)
  const innerW = canvas.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
  if (innerW <= 0 || innerW >= contentWidth) return DEFAULT_ZOOM
  const fitted = Math.floor((innerW / contentWidth) * 100) / 100
  return Math.min(DEFAULT_ZOOM, Math.max(MIN_ZOOM, fitted))
}

function applyFitZoom() {
  const fit = computeFitZoom()
  zoom.value = fit
  if (isPdf.value) renderedScale.value = fit
}

function zoomIn() {
  userZoomed.value = true
  setZoom((Math.floor(zoom.value * 10 + 1e-6) + 1) / 10)
}

function zoomOut() {
  userZoomed.value = true
  setZoom((Math.ceil(zoom.value * 10 - 1e-6) - 1) / 10)
}

function resetZoom() {
  userZoomed.value = true
  setZoom(DEFAULT_ZOOM)
}

function onWheel(e: WheelEvent) {
  if (!(e.ctrlKey || e.metaKey)) return
  e.preventDefault()
  e.stopPropagation()
  if (!hasPreviewContent.value) return
  userZoomed.value = true
  let dy = e.deltaY
  if (e.deltaMode === 1) dy *= 16
  else if (e.deltaMode === 2) dy *= 320
  const factor = Math.exp(-dy * 0.0015)
  const canvas = canvasRef.value
  const inCanvas = Boolean(canvas && e.target instanceof Node && canvas.contains(e.target))
  setZoom(zoom.value * factor, inCanvas ? e.clientX : undefined, inCanvas ? e.clientY : undefined)
}

// ---- PDF 构建与绘制 ----
async function drawPdf() {
  const mod = engine.value
  const d = doc.value
  if (!mod || !d || !pagesRef.value || !isPdf.value) return
  await nextTick()
  const targetScale = zoom.value
  renderMs.value = mod.renderAllPages(pagesRef.value, d, targetScale)
  renderedScale.value = targetScale
}

function currentPdfBuildKey(): string {
  return [
    documentStore.content,
    documentStore.currentFilePath ?? '',
    editorStore.codeLightTheme,
    editorStore.codeDarkTheme,
    editorStore.fontFamily,
    editorStore.fontMono,
    pdfOpts.dark ? '1' : '0',
  ].join('\u0000')
}

function currentWebContentKey(): string {
  return [
    documentStore.content,
    documentStore.fileName,
    documentStore.currentFilePath ?? '',
    editorStore.codeLightTheme,
    editorStore.codeDarkTheme,
    editorStore.fontFamily,
    editorStore.fontMono,
    currentLocale.value,
  ].join('\u0000')
}

async function rebuildPdf() {
  if (!open.value || !isPdf.value) return
  const seq = ++pdfBuildSeq
  const key = currentPdfBuildKey()
  pdfLoading.value = true
  errorText.value = ''
  try {
    const mod = await ensurePdfEngine()
    if (seq !== pdfBuildSeq || !open.value || !isPdf.value) return
    const b = await mod.buildPdf(pdfSource(), pdfOpts)
    if (seq !== pdfBuildSeq || !open.value || !isPdf.value) return
    lastPdfBuildKey = key
    pdfLayoutDirty = false
    build.value = b
    doc.value = b.doc
    buildMs.value = b.buildMs
    layoutMs.value = b.layoutMs
    await drawPdf()
  } catch (e) {
    if (seq !== pdfBuildSeq) return
    errorText.value = formatError(e)
    console.error('PDF 预览构建失败', e)
  } finally {
    if (seq === pdfBuildSeq) pdfLoading.value = false
  }
}

async function ensurePdfEngine() {
  if (!engine.value) engine.value = await import('@/lib/export/pdfPreview')
  return engine.value
}

// ---- 非 PDF 实时 HTML 预览（iframe 保活 + 原地更新 CSS 变量 / class） ----
function measureWebIframeHeight() {
  if (isPdf.value) return
  const iframe = webIframeRef.value
  const idoc = iframe?.contentDocument
  if (!iframe || !idoc || !idoc.body) return
  // 先把 iframe 瞬时压到 1px 再测量，避免旧的更大视口高度把 documentElement.scrollHeight 撑住导致变宽后底部留白。
  iframe.style.height = '1px'
  const h = Math.max(idoc.body.scrollHeight, idoc.documentElement.scrollHeight)
  iframe.style.height = ''
  if (h > 0) webPreviewHeight.value = h
}

function applyWebPreviewStyles() {
  const iframe = webIframeRef.value
  const idoc = iframe?.contentDocument
  if (!iframe || !idoc || !idoc.body) return
  const type = activeType.value
  if (type === 'pdf') return

  const rootStyle = idoc.documentElement.style
  const fontSize = type === 'docx'
    ? `${docxOpts.fontSize}px`
    : type === 'html'
      ? `${htmlOpts.fontSize}px`
      : `${imageOpts.fontSize}px`
  const lineHeight = type === 'docx'
    ? docxOpts.lineHeight
    : type === 'html'
      ? htmlOpts.lineHeight
      : imageOpts.lineHeight

  rootStyle.setProperty('--md-primary-color', editorStore.primaryColor)
  if (editorStore.themeColorAffectsDoc) {
    rootStyle.setProperty('--md-doc-primary-color', editorStore.primaryColor)
  } else {
    rootStyle.removeProperty('--md-doc-primary-color')
  }
  rootStyle.setProperty('--md-font-size', fontSize)
  rootStyle.setProperty('--md-line-height', String(lineHeight))

  if (type === 'image') {
    rootStyle.setProperty('--md-max-width', `${imageOpts.width}px`)
    rootStyle.setProperty('--md-padding-x', `${imageOpts.paddingX}px`)
    rootStyle.setProperty('--md-padding-y', `${imageOpts.paddingY}px`)
  } else {
    rootStyle.removeProperty('--md-max-width')
    rootStyle.removeProperty('--md-padding-x')
    rootStyle.removeProperty('--md-padding-y')
  }

  const isDark = webPreviewDark.value
  idoc.documentElement.classList.toggle('dark', isDark)
  idoc.body.classList.toggle('dark', isDark)
  idoc.body.classList.toggle('velo-wrap-code', type === 'image')

  measureWebIframeHeight()
}

/** 合并同帧多次样式变更并在 Vue 更新完外层容器宽度后原地刷新 iframe 样式与高度。 */
function scheduleWebStyleSync() {
  if (webStyleRaf) cancelAnimationFrame(webStyleRaf)
  webStyleRaf = requestAnimationFrame(() => {
    webStyleRaf = 0
    if (!open.value || isPdf.value || !webPreviewReady.value) return
    void nextTick(() => applyWebPreviewStyles())
  })
}

async function rebuildWebPreview() {
  if (!open.value || isPdf.value) return
  const seq = ++webPreviewSeq
  const key = currentWebContentKey()
  webPreviewLoading.value = true
  errorText.value = ''
  try {
    const { buildExportHtml } = await loadExportHtml()
    if (seq !== webPreviewSeq || !open.value || isPdf.value) return

    const type = activeType.value
    const fontSize = type === 'docx'
      ? `${docxOpts.fontSize}px`
      : type === 'html'
        ? `${htmlOpts.fontSize}px`
        : `${imageOpts.fontSize}px`
    const lineHeight = type === 'docx'
      ? docxOpts.lineHeight
      : type === 'html'
        ? htmlOpts.lineHeight
        : imageOpts.lineHeight

    // 预览 iframe 统一以 forceColorScheme:'light' 中和 OS 媒体查询，
    // 亮暗与排版参数全部通过 html/body class + CSS 变量原地切换，避免 Word/HTML/图片互切时重建 DOM。
    const { html } = await buildExportHtml({
      content: documentStore.content,
      fileName: documentStore.fileName,
      darkMode: false,
      primaryColor: editorStore.primaryColor,
      applyThemeColorToContent: editorStore.themeColorAffectsDoc,
      fontFamily: editorStore.fontFamily,
      fontMono: editorStore.fontMono,
      fontSize,
      lineHeight,
      maxWidth: type === 'image' ? imageOpts.width : undefined,
      paddingX: type === 'image' ? imageOpts.paddingX : undefined,
      paddingY: type === 'image' ? imageOpts.paddingY : undefined,
      wrapCodeBlocks: type === 'image',
      currentFilePath: documentStore.currentFilePath,
      lang: currentLocale.value,
      lightTheme: editorStore.codeLightTheme,
      darkTheme: editorStore.codeDarkTheme,
      // 预览在同源 WebView 内走 asset:// 即可，避免大图/多图预览期重复 base64 编码开销
      inlineAssets: false,
      forceColorScheme: 'light',
    })
    if (seq !== webPreviewSeq || !open.value) return
    lastWebContentKey = key
    webPreviewHtml.value = html
  } catch (e) {
    if (seq !== webPreviewSeq) return
    errorText.value = formatError(e)
    console.error('导出预览构建失败', e)
  } finally {
    if (seq === webPreviewSeq) webPreviewLoading.value = false
  }
}

function onWebIframeLoad() {
  const iframe = webIframeRef.value
  const idoc = iframe?.contentDocument
  if (!iframe || !idoc || !idoc.body) return

  // 外层画布负责统一滚动，预览 iframe 内部禁止出现原生滚动条（同时也避免 height:1px 测量时挤出滚动条影响排版宽度）。
  idoc.documentElement.style.overflow = 'hidden'

  // 禁止在预览 iframe 内点击链接导致 WebView 导航，同时保留文字选中 / 复制能力。
  idoc.addEventListener('click', (e) => {
    const target = e.target as Element | null
    if (target?.closest('a[href]')) e.preventDefault()
  }, true)
  // 鼠标悬停在 Word / HTML iframe 内时，Ctrl+滚轮 / 快捷键缩放与 Esc 依然生效。
  idoc.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) onWheel(e)
  }, { passive: false })
  idoc.addEventListener('keydown', onKeydown, true)

  applyWebPreviewStyles()
  webPreviewReady.value = true
  void idoc.fonts?.ready.then(measureWebIframeHeight).catch(() => {})
  for (const img of Array.from(idoc.images)) {
    if (!img.complete) {
      img.addEventListener('load', measureWebIframeHeight, { once: true })
      img.addEventListener('error', measureWebIframeHeight, { once: true })
    }
  }
}

async function refreshActivePreview() {
  if (!open.value) return
  if (isPdf.value) {
    if (doc.value && build.value && lastPdfBuildKey === currentPdfBuildKey()) {
      if (pdfLayoutDirty) {
        pdfLayoutDirty = false
        layoutMs.value = performance.now()
        doc.value = build.value.relayout({ ...pdfOpts, margins: { ...pdfOpts.margins } })
        layoutMs.value = performance.now() - layoutMs.value
        await drawPdf()
        return
      }
      await nextTick()
      if (Math.abs(zoom.value - renderedScale.value) > 0.0005) scheduleDraw()
      return
    }
    await rebuildPdf()
  } else {
    if (webPreviewHtml.value && webPreviewReady.value && lastWebContentKey === currentWebContentKey()) {
      await nextTick()
      applyWebPreviewStyles()
      return
    }
    await rebuildWebPreview()
  }
}

// ---- 响应式监听 ----
let contentTimer: ReturnType<typeof setTimeout> | null = null
watch(() => documentStore.content, () => {
  if (!open.value) return
  if (contentTimer) clearTimeout(contentTimer)
  contentTimer = setTimeout(() => { void refreshActivePreview() }, 180)
})

watch(resolvedPdfDark, (isDark) => {
  if (pdfOpts.dark === isDark) return
  pdfOpts.dark = isDark
  if (open.value && isPdf.value) void rebuildPdf()
}, { immediate: true })

watch(
  () => [
    pdfOpts.margins.horizontal,
    pdfOpts.margins.vertical,
    pdfOpts.paperSize,
    pdfOpts.fontSize,
    pdfOpts.lineHeight,
    pdfOpts.showHeader,
    pdfOpts.showFooter,
    pdfOpts.headerText,
    pdfOpts.primaryColor,
  ],
  () => {
    const b = build.value
    if (!b || !open.value) return
    if (!isPdf.value) {
      pdfLayoutDirty = true
      return
    }
    pdfLayoutDirty = false
    layoutMs.value = performance.now()
    doc.value = b.relayout({ ...pdfOpts, margins: { ...pdfOpts.margins } })
    layoutMs.value = performance.now() - layoutMs.value
    scheduleDraw()
  },
)

watch([docxOpts, htmlOpts, imageOpts], () => {
  if (!open.value || isPdf.value || !webPreviewReady.value) return
  scheduleWebStyleSync()
}, { deep: true })

watch(() => [editorStore.primaryColor, editorStore.themeColorAffectsDoc], () => {
  if (!open.value) return
  pdfOpts.primaryColor = editorStore.primaryColor
  if (!isPdf.value && webPreviewReady.value) scheduleWebStyleSync()
})

watch(() => [editorStore.fontFamily, editorStore.fontMono, editorStore.codeLightTheme, editorStore.codeDarkTheme], () => {
  if (!open.value) return
  void refreshActivePreview()
})

watch(() => editorStore.darkMode, () => {
  if (!open.value || isPdf.value || !webPreviewReady.value) return
  scheduleWebStyleSync()
})

watch(activeType, async () => {
  if (!open.value) return
  errorText.value = ''
  userZoomed.value = false
  if (canvasRef.value) {
    canvasRef.value.scrollTop = 0
    canvasRef.value.scrollLeft = 0
  }
  applyFitZoom()
  await refreshActivePreview()
})

watch(() => imageOpts.width, () => {
  if (!open.value || activeType.value !== 'image' || userZoomed.value) return
  zoom.value = computeFitZoom()
})

watch(() => pdfOpts.paperSize, () => {
  if (!open.value || !isPdf.value || userZoomed.value) return
  zoom.value = computeFitZoom()
  scheduleZoomRedraw()
})

watch(open, async (v) => {
  if (!v) {
    pdfBuildSeq++
    webPreviewSeq++
    lastPdfBuildKey = ''
    lastWebContentKey = ''
    pdfLoading.value = false
    webPreviewLoading.value = false
    if (contentTimer) { clearTimeout(contentTimer); contentTimer = null }
    if (zoomRedrawTimer) { clearTimeout(zoomRedrawTimer); zoomRedrawTimer = null }
    if (webStyleRaf) { cancelAnimationFrame(webStyleRaf); webStyleRaf = 0 }
    return
  }
  userZoomed.value = false
  zoom.value = DEFAULT_ZOOM
  renderedScale.value = DEFAULT_ZOOM
  doc.value = null
  build.value = null
  lastPdfBuildKey = ''
  lastWebContentKey = ''
  webPreviewHtml.value = ''
  webPreviewReady.value = false
  await nextTick()
  applyFitZoom()
  await refreshActivePreview()
})

function onKeydown(e: KeyboardEvent) {
  if (!open.value) return
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation()
    exportStore.closeExportPreview()
    return
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    if (e.code === 'Equal' || e.key === '+' || e.key === '=') {
      e.preventDefault(); e.stopPropagation()
      zoomIn()
    } else if (e.code === 'Minus' || e.key === '-') {
      e.preventDefault(); e.stopPropagation()
      zoomOut()
    } else if (e.code === 'Digit0' || e.key === '0') {
      e.preventDefault(); e.stopPropagation()
      resetZoom()
    }
  }
}

function onWindowResize() {
  if (!open.value || userZoomed.value) return
  const fit = computeFitZoom()
  if (Math.abs(fit - zoom.value) < 0.005) return
  zoom.value = fit
  scheduleZoomRedraw()
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', onWindowResize)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', onWindowResize)
  if (contentTimer) clearTimeout(contentTimer)
  if (zoomRedrawTimer) clearTimeout(zoomRedrawTimer)
  if (webStyleRaf) cancelAnimationFrame(webStyleRaf)
  if (raf) cancelAnimationFrame(raf)
})

function resetCurrentOpts() {
  if (activeType.value === 'pdf') {
    pdfColorScheme.value = 'auto'
    pdfOpts.margins = { horizontal: 16, vertical: 18 }
    pdfOpts.paperSize = 'a4'
    pdfOpts.fontSize = 12
    pdfOpts.lineHeight = 1.75
    pdfOpts.showFooter = true
  } else if (activeType.value === 'docx') {
    docxOpts.fontSize = defaultEditorFontSizePx()
    docxOpts.lineHeight = 1.75
  } else if (activeType.value === 'html') {
    htmlOpts.fontSize = defaultEditorFontSizePx()
    htmlOpts.lineHeight = 1.75
    htmlOpts.colorScheme = 'auto'
  } else if (activeType.value === 'image') {
    imageOpts.format = 'png'
    imageOpts.width = 880
    imageOpts.paddingX = DEFAULT_IMAGE_PADDING
    imageOpts.paddingY = DEFAULT_IMAGE_PADDING
    imageOpts.fontSize = defaultEditorFontSizePx()
    imageOpts.lineHeight = 1.75
    imageOpts.colorScheme = 'auto'
  }
}

async function doExport() {
  if (isExporting.value) return
  if (activeType.value === 'pdf') {
    await doExportPdf()
    return
  }
  const type = activeType.value
  const overrides = type === 'docx'
    ? { fontSize: `${docxOpts.fontSize}px`, lineHeight: docxOpts.lineHeight }
    : type === 'html'
      ? {
          fontSize: `${htmlOpts.fontSize}px`,
          lineHeight: htmlOpts.lineHeight,
          htmlColorScheme: htmlOpts.colorScheme,
        }
      : {
          fontSize: `${imageOpts.fontSize}px`,
          lineHeight: imageOpts.lineHeight,
          imageFormat: imageOpts.format,
          imageWidth: imageOpts.width,
          imagePaddingX: imageOpts.paddingX,
          imagePaddingY: imageOpts.paddingY,
          imageColorScheme: imageOpts.colorScheme,
        }
  const ok = await exportStore.exportDocument(
    type,
    exportStore.previewFileName || null,
    overrides,
  )
  if (ok) exportStore.closeExportPreview()
}

async function doExportPdf() {
  const mod = engine.value
  const d = doc.value
  if (!mod || !d || pdfExporting.value) return
  const raw = exportStore.previewFileName || documentStore.fileName || 'untitled'
  const base = raw.replace(/\.[^.]+$/, '')
  const target = await saveDialog({
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    defaultPath: `${base}.pdf`,
  })
  if (!target) return
  pdfExporting.value = true
  try {
    const bytes = await mod.serializePdf(d)
    await writeFile(target, bytes)
    notify.success(t('export.succeeded', { path: target }), undefined, {
      label: t('export.revealInFolder'),
      onClick: () => { void revealItemInDir(target).catch(() => {}) },
    })
    exportStore.closeExportPreview()
  } catch (e) {
    console.error('PDF 预览导出失败', e)
    notify.error(t('export.failed', { error: formatError(e) }))
  } finally {
    pdfExporting.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="velo-export-preview">
      <div
        v-if="open"
        class="fixed inset-0 z-[1400] flex items-center justify-center bg-black/30 pt-9.5 dark:bg-black/60"
        @click.self="exportStore.closeExportPreview()"
        @wheel="onWheel"
      >
        <div
          class="flex h-[94%] w-[min(1120px,92vw)] flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-3)] shadow-[var(--shadow-popover)]"
          role="dialog"
          aria-modal="true"
          :aria-label="t('export.preview.dialogAria')"
        >
          <!-- 顶栏 -->
          <div class="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--surface-border)] px-5">
            <span class="shrink-0 whitespace-nowrap text-base font-semibold text-[var(--chrome-text-active)]">{{ t('export.preview.title') }}</span>
            <span
              v-if="showPdfSkeleton"
              class="h-5 w-12 shrink-0 animate-pulse rounded-md bg-[var(--surface-hover)]"
              aria-hidden="true"
            />
            <span
              v-else-if="isPdf && doc"
              class="shrink-0 whitespace-nowrap rounded-md bg-[var(--surface-hover)] px-2 py-0.5 text-xs text-[var(--chrome-text-secondary)]"
            >
              {{ t('export.pdfPreview.pageCount', { count: pageCount }) }}
            </span>
            <span
              v-else-if="activeType === 'image' && showWebSkeleton"
              class="h-5 w-20 shrink-0 animate-pulse rounded-md bg-[var(--surface-hover)]"
              aria-hidden="true"
            />
            <span
              v-else-if="activeType === 'image' && webPreviewHtml && webPreviewReady"
              class="shrink-0 whitespace-nowrap rounded-md bg-[var(--surface-hover)] px-2 py-0.5 text-xs tabular-nums text-[var(--chrome-text-secondary)]"
            >
              {{ webPreviewWidth }} × {{ webPreviewHeight }} px
            </span>
            <span v-if="isDev && isPdf" class="truncate text-xs text-[var(--chrome-text-secondary)]">
              {{ t('export.pdfPreview.timing', { build: buildMs.toFixed(0), layout: layoutMs.toFixed(1), render: renderMs.toFixed(1) }) }}
            </span>
            <span v-if="isDev && isPdf && warnCount" class="shrink-0 whitespace-nowrap text-xs text-amber-600 dark:text-amber-400">
              {{ t('export.pdfPreview.degradedCount', { count: warnCount }) }}
            </span>

            <div class="ml-auto flex items-center gap-3">
              <div class="flex items-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-2)]/60 p-0.5">
                <button
                  type="button"
                  :disabled="!hasPreviewContent || zoom <= MIN_ZOOM"
                  :title="t('export.pdfPreview.zoomOutTitle')"
                  :aria-label="t('export.pdfPreview.zoomOutAria')"
                  class="flex h-7 w-7 items-center justify-center rounded-md text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  @click="zoomOut"
                >
                  <Minus class="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  :disabled="!hasPreviewContent"
                  :title="t('export.pdfPreview.resetZoomTitle')"
                  :aria-label="t('export.pdfPreview.resetZoomAria')"
                  class="h-7 min-w-[46px] rounded-md px-1.5 text-center text-xs tabular-nums text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  @click="resetZoom"
                >
                  {{ zoomPercent }}
                </button>
                <button
                  type="button"
                  :disabled="!hasPreviewContent || zoom >= MAX_ZOOM"
                  :title="t('export.pdfPreview.zoomInTitle')"
                  :aria-label="t('export.pdfPreview.zoomInAria')"
                  class="flex h-7 w-7 items-center justify-center rounded-md text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  @click="zoomIn"
                >
                  <Plus class="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                :disabled="isExporting"
                class="shrink-0 whitespace-nowrap rounded-lg border border-[var(--surface-border)] px-3 py-1.5 text-sm text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                @click="exportStore.closeExportPreview()"
              >
                {{ t('common.close') }}
              </button>
              <button
                type="button"
                :disabled="isExporting || !hasPreviewContent"
                class="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[var(--chrome-accent-blue)] px-4 py-1.5 text-sm font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                @click="void doExport()"
              >
                <Loader2 v-if="isExporting" class="h-4 w-4 animate-spin" />
                {{ exportButtonLabel }}
              </button>
            </div>
          </div>

          <div class="flex min-h-0 flex-1">
            <!-- 参数侧栏 -->
            <aside v-velo-scroll class="w-[268px] shrink-0 overflow-y-auto border-r border-[var(--surface-border)] px-4 py-4">
              <!-- 格式分段选择器（无 icon 清爽胶囊） -->
              <div
                class="mb-5 grid grid-cols-4 gap-0.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-2)] p-1"
                role="tablist"
                :aria-label="t('export.panel.typeGroupAria')"
              >
                <button
                  v-for="item in EXPORT_TYPES"
                  :key="item.type"
                  type="button"
                  role="tab"
                  :aria-selected="activeType === item.type"
                  :disabled="isExporting"
                  class="rounded-lg px-1.5 py-1.5 text-center text-xs transition-all disabled:cursor-not-allowed disabled:opacity-50"
                  :class="activeType === item.type
                    ? 'bg-[var(--surface-3)] font-semibold text-[var(--chrome-text-active)] shadow-[var(--shadow-card)]'
                    : 'font-medium text-[var(--chrome-text-secondary)] hover:text-[var(--chrome-text-primary)]'"
                  @click="exportStore.selectExportType(item.type)"
                >
                  {{ formatTabLabel(item.type, item.label) }}
                </button>
              </div>

              <!-- 参数区标题 + 重置 -->
              <div class="mb-3 flex items-center justify-between">
                <span class="text-xs font-semibold text-[var(--chrome-text-primary)]">{{ sectionHeading }}</span>
                <button
                  type="button"
                  class="text-xs text-[var(--chrome-accent-blue)] hover:underline"
                  @click="resetCurrentOpts"
                >
                  {{ t('export.pdfPreview.reset') }}
                </button>
              </div>

              <!-- ========== PDF 专属参数 ========== -->
              <template v-if="activeType === 'pdf'">
                <div class="mb-4">
                  <div class="mb-1.5 text-[11px] text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.paperSize') }}</div>
                  <VeloSelect
                    v-model="paperSize"
                    :options="paperOptions"
                    width-class="w-full"
                    :aria-label="t('export.pdfPreview.paperSize')"
                    :panel-z-index="1500"
                  />
                </div>

                <!-- PDF 配色主题（跟随应用 / 浅色 / 深色） -->
                <div class="mb-5">
                  <div class="mb-1.5 text-[11px] text-[var(--chrome-text-secondary)]">{{ t('export.preview.colorScheme') }}</div>
                  <VeloSelect
                    v-model="pdfColorSchemeModel"
                    :options="colorSchemeOptions"
                    width-class="w-full"
                    :aria-label="t('export.preview.colorScheme')"
                    :panel-z-index="1500"
                  />
                </div>

                <div class="mb-3 space-y-3">
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.marginH') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ marginH.active }} mm</span>
                    </div>
                    <div
                      :ref="marginH.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': marginH.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.pdfPreview.marginHAria')"
                      :aria-valuenow="marginH.active"
                      :aria-valuemin="MARGIN_MIN"
                      :aria-valuemax="MARGIN_MAX"
                      :aria-valuetext="t('export.pdfPreview.marginHValueText', { value: marginH.active })"
                      tabindex="0"
                      @pointerdown="marginH.onDown"
                      @pointermove="marginH.onMove"
                      @pointerup="marginH.onUp"
                      @pointercancel="marginH.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${marginH.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.marginV') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ marginV.active }} mm</span>
                    </div>
                    <div
                      :ref="marginV.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': marginV.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.pdfPreview.marginVAria')"
                      :aria-valuenow="marginV.active"
                      :aria-valuemin="MARGIN_MIN"
                      :aria-valuemax="MARGIN_MAX"
                      :aria-valuetext="t('export.pdfPreview.marginVValueText', { value: marginV.active })"
                      tabindex="0"
                      @pointerdown="marginV.onDown"
                      @pointermove="marginV.onMove"
                      @pointerup="marginV.onUp"
                      @pointercancel="marginV.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${marginV.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                </div>

                <div class="mb-3 space-y-3">
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.fontSize') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ pdfFontSize.active }}pt</span>
                    </div>
                    <div
                      :ref="pdfFontSize.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': pdfFontSize.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.pdfPreview.fontSizeAria')"
                      :aria-valuenow="pdfFontSize.active"
                      :aria-valuemin="8"
                      :aria-valuemax="20"
                      :aria-valuetext="t('export.pdfPreview.fontSizeValueText', { size: pdfFontSize.active })"
                      tabindex="0"
                      @pointerdown="pdfFontSize.onDown"
                      @pointermove="pdfFontSize.onMove"
                      @pointerup="pdfFontSize.onUp"
                      @pointercancel="pdfFontSize.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${pdfFontSize.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.lineHeight') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ pdfLineHeight.active.toFixed(2) }}</span>
                    </div>
                    <div
                      :ref="pdfLineHeight.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': pdfLineHeight.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.pdfPreview.lineHeight')"
                      :aria-valuenow="pdfLineHeight.active"
                      :aria-valuemin="1.2"
                      :aria-valuemax="2.4"
                      :aria-valuetext="t('export.pdfPreview.lineHeightValueText', { value: pdfLineHeight.active.toFixed(2) })"
                      tabindex="0"
                      @pointerdown="pdfLineHeight.onDown"
                      @pointermove="pdfLineHeight.onMove"
                      @pointerup="pdfLineHeight.onUp"
                      @pointercancel="pdfLineHeight.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${pdfLineHeight.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                </div>

                <div class="space-y-2 border-t border-[var(--surface-border)] pt-3">
                  <label class="flex items-center gap-2 text-xs text-[var(--chrome-text-primary)]">
                    <input v-model="pdfOpts.showFooter" type="checkbox" class="accent-[var(--chrome-accent-blue)]"> {{ t('export.pdfPreview.showFooter') }}
                  </label>
                </div>
              </template>

              <!-- ========== Word / HTML / 图片 专属参数 ========== -->
              <template v-else>
                <!-- 图片格式（PNG / JPEG） -->
                <div v-if="activeType === 'image'" class="mb-4">
                  <div class="mb-1.5 text-[11px] text-[var(--chrome-text-secondary)]">{{ t('export.preview.imageFormat') }}</div>
                  <VeloSelect
                    v-model="imageFormatModel"
                    :options="imageFormatOptions"
                    width-class="w-full"
                    :aria-label="t('export.preview.imageFormat')"
                    :panel-z-index="1500"
                  />
                </div>

                <!-- HTML 配色主题（跟随应用 / 浅色 / 深色） -->
                <div v-if="activeType === 'html'" class="mb-5">
                  <div class="mb-1.5 text-[11px] text-[var(--chrome-text-secondary)]">{{ t('export.preview.colorScheme') }}</div>
                  <VeloSelect
                    v-model="htmlColorSchemeModel"
                    :options="colorSchemeOptions"
                    width-class="w-full"
                    :aria-label="t('export.preview.colorScheme')"
                    :panel-z-index="1500"
                  />
                </div>

                <!-- 图片配色主题（跟随应用 / 浅色 / 深色） -->
                <div v-if="activeType === 'image'" class="mb-5">
                  <div class="mb-1.5 text-[11px] text-[var(--chrome-text-secondary)]">{{ t('export.preview.colorScheme') }}</div>
                  <VeloSelect
                    v-model="imageColorSchemeModel"
                    :options="colorSchemeOptions"
                    width-class="w-full"
                    :aria-label="t('export.preview.colorScheme')"
                    :panel-z-index="1500"
                  />
                </div>

                <!-- 图片宽度 + 水平/垂直边距 -->
                <div v-if="activeType === 'image'" class="mb-3 space-y-3">
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.preview.imageWidth') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ imageWidthSlider.active }} px</span>
                    </div>
                    <div
                      :ref="imageWidthSlider.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': imageWidthSlider.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.preview.imageWidth')"
                      :aria-valuenow="imageWidthSlider.active"
                      :aria-valuemin="IMAGE_WIDTH_MIN"
                      :aria-valuemax="IMAGE_WIDTH_MAX"
                      :aria-valuetext="t('export.preview.imageWidthValueText', { width: imageWidthSlider.active })"
                      tabindex="0"
                      @pointerdown="imageWidthSlider.onDown"
                      @pointermove="imageWidthSlider.onMove"
                      @pointerup="imageWidthSlider.onUp"
                      @pointercancel="imageWidthSlider.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${imageWidthSlider.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.preview.imagePaddingH') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ imagePaddingXSlider.active }} px</span>
                    </div>
                    <div
                      :ref="imagePaddingXSlider.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': imagePaddingXSlider.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.preview.imagePaddingHAria')"
                      :aria-valuenow="imagePaddingXSlider.active"
                      :aria-valuemin="IMAGE_PADDING_MIN"
                      :aria-valuemax="IMAGE_PADDING_MAX"
                      :aria-valuetext="t('export.preview.imagePaddingHValueText', { value: imagePaddingXSlider.active })"
                      tabindex="0"
                      @pointerdown="imagePaddingXSlider.onDown"
                      @pointermove="imagePaddingXSlider.onMove"
                      @pointerup="imagePaddingXSlider.onUp"
                      @pointercancel="imagePaddingXSlider.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${imagePaddingXSlider.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.preview.imagePaddingV') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ imagePaddingYSlider.active }} px</span>
                    </div>
                    <div
                      :ref="imagePaddingYSlider.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': imagePaddingYSlider.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.preview.imagePaddingVAria')"
                      :aria-valuenow="imagePaddingYSlider.active"
                      :aria-valuemin="IMAGE_PADDING_MIN"
                      :aria-valuemax="IMAGE_PADDING_MAX"
                      :aria-valuetext="t('export.preview.imagePaddingVValueText', { value: imagePaddingYSlider.active })"
                      tabindex="0"
                      @pointerdown="imagePaddingYSlider.onDown"
                      @pointermove="imagePaddingYSlider.onMove"
                      @pointerup="imagePaddingYSlider.onUp"
                      @pointercancel="imagePaddingYSlider.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${imagePaddingYSlider.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                </div>

                <!-- 字号 + 行距（Word / HTML / 图片 共用控件，各自独立状态） -->
                <div class="mb-3 space-y-3">
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.fontSize') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ webFontSize.active }}px</span>
                    </div>
                    <div
                      :ref="webFontSize.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': webFontSize.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.pdfPreview.fontSizeAria')"
                      :aria-valuenow="webFontSize.active"
                      :aria-valuemin="12"
                      :aria-valuemax="24"
                      :aria-valuetext="t('export.preview.fontSizePxValueText', { size: webFontSize.active })"
                      tabindex="0"
                      @pointerdown="webFontSize.onDown"
                      @pointermove="webFontSize.onMove"
                      @pointerup="webFontSize.onUp"
                      @pointercancel="webFontSize.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${webFontSize.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                  <div>
                    <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.lineHeight') }}</span>
                      <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ webLineHeight.active.toFixed(2) }}</span>
                    </div>
                    <div
                      :ref="webLineHeight.attach"
                      class="velo-slider-track relative h-6 w-full touch-none select-none"
                      :class="{ 'is-dragging': webLineHeight.draggingRatio !== null }"
                      role="slider"
                      :aria-label="t('export.pdfPreview.lineHeight')"
                      :aria-valuenow="webLineHeight.active"
                      :aria-valuemin="1.2"
                      :aria-valuemax="2.4"
                      :aria-valuetext="t('export.pdfPreview.lineHeightValueText', { value: webLineHeight.active.toFixed(2) })"
                      tabindex="0"
                      @pointerdown="webLineHeight.onDown"
                      @pointermove="webLineHeight.onMove"
                      @pointerup="webLineHeight.onUp"
                      @pointercancel="webLineHeight.onUp"
                    >
                      <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                      <span
                        class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                        :style="{ left: `${webLineHeight.ratio * 100}%` }"
                      />
                    </div>
                  </div>
                </div>
              </template>

              <div v-if="errorText" class="mt-4 rounded-md bg-red-500/10 p-2 text-[11px] text-red-600 dark:text-red-400">{{ errorText }}</div>
              <div v-if="isDev && isPdf && doc?.warnings?.length" class="mt-4 space-y-1">
                <div class="text-[11px] font-semibold text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.warnings') }}</div>
                <div v-for="(w, i) in doc.warnings.slice(0, 8)" :key="i" class="text-[11px] text-amber-600 dark:text-amber-400">· {{ formatDiagnostic(w) }}</div>
              </div>
              <div v-if="isDev && isPdf && doc?.missingGlyphs?.length" class="mt-3">
                <div class="text-[11px] font-semibold text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.missingGlyphs') }}</div>
                <div class="mt-1 break-all text-[11px] text-amber-600 dark:text-amber-400">{{ doc.missingGlyphs.slice(0, 40).join(' ') }}</div>
              </div>
            </aside>

            <!-- 预览画布 -->
            <main ref="canvasRef" v-velo-scroll class="relative min-w-0 flex-1 overflow-auto bg-[var(--surface-2)] p-6">
              <!-- PDF 分页画布（v-show 保活，切回 PDF 免重绘） -->
              <div v-show="isPdf" class="mx-auto" :style="pdfStageSizerStyle">
                <div
                  v-if="showPdfSkeleton"
                  role="status"
                  :aria-label="t('export.preview.rendering')"
                  class="velo-export-web-sheet flex flex-col justify-between px-12 py-14"
                  :class="pdfOpts.dark ? 'bg-neutral-900' : 'bg-white'"
                  :style="pdfSkeletonStyle"
                >
                  <div class="animate-pulse space-y-6" aria-hidden="true">
                    <div class="space-y-3">
                      <div class="h-7 w-3/5 rounded-md" :class="pdfOpts.dark ? 'bg-neutral-800' : 'bg-neutral-200/85'" />
                      <div class="h-3.5 w-2/5 rounded" :class="pdfOpts.dark ? 'bg-neutral-800/70' : 'bg-neutral-200/60'" />
                    </div>
                    <div class="space-y-2.5 pt-2">
                      <div class="h-3.5 w-full rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-11/12 rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-full rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-4/5 rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                    </div>
                    <div class="h-5 w-1/3 rounded pt-2" :class="pdfOpts.dark ? 'bg-neutral-800' : 'bg-neutral-200/85'" />
                    <div class="space-y-2.5">
                      <div class="h-3.5 w-full rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-10/12 rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-9/12 rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                    </div>
                    <div class="h-36 w-full rounded-lg" :class="pdfOpts.dark ? 'bg-neutral-800/50' : 'bg-neutral-100'" />
                    <div class="space-y-2.5">
                      <div class="h-3.5 w-full rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-11/12 rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-3/4 rounded" :class="pdfOpts.dark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                    </div>
                  </div>
                  <div v-if="pdfOpts.showFooter" class="flex justify-center pt-6" aria-hidden="true">
                    <div class="h-3 w-8 animate-pulse rounded" :class="pdfOpts.dark ? 'bg-neutral-800' : 'bg-neutral-200/70'" />
                  </div>
                </div>
                <div
                  v-show="!showPdfSkeleton && Boolean(doc)"
                  ref="pagesRef"
                  class="flex w-max flex-col items-center"
                  :style="pagesStyle"
                />
              </div>

              <!-- Word / HTML / 图片 连续流式画布（v-show 保活同一 iframe，切格式与调参原地更新 CSS 变量） -->
              <div v-show="!isPdf" class="relative mx-auto" :style="webStageSizerStyle">
                <div
                  v-if="showWebSkeleton"
                  role="status"
                  :aria-label="t('export.preview.rendering')"
                  class="velo-export-web-sheet overflow-hidden rounded-lg px-10 py-10"
                  :class="[
                    webPreviewDark ? 'bg-neutral-900' : 'bg-white',
                    webPreviewHtml ? 'absolute inset-x-0 top-0 z-10' : '',
                  ]"
                  :style="webSkeletonStyle"
                >
                  <div class="animate-pulse space-y-6" aria-hidden="true">
                    <div class="space-y-3">
                      <div class="h-7 w-3/5 rounded-md" :class="webPreviewDark ? 'bg-neutral-800' : 'bg-neutral-200/85'" />
                      <div class="h-3.5 w-2/5 rounded" :class="webPreviewDark ? 'bg-neutral-800/70' : 'bg-neutral-200/60'" />
                    </div>
                    <div class="space-y-2.5 pt-2">
                      <div class="h-3.5 w-full rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-11/12 rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-full rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-4/5 rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                    </div>
                    <div class="h-5 w-1/3 rounded" :class="webPreviewDark ? 'bg-neutral-800' : 'bg-neutral-200/85'" />
                    <div class="space-y-2.5">
                      <div class="h-3.5 w-full rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-10/12 rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-9/12 rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                    </div>
                    <div class="h-32 w-full rounded-lg" :class="webPreviewDark ? 'bg-neutral-800/50' : 'bg-neutral-100'" />
                    <div class="space-y-2.5">
                      <div class="h-3.5 w-full rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-11/12 rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                      <div class="h-3.5 w-3/4 rounded" :class="webPreviewDark ? 'bg-neutral-800/80' : 'bg-neutral-200/75'" />
                    </div>
                  </div>
                </div>
                <div
                  v-if="webPreviewHtml"
                  class="velo-export-web-sheet overflow-hidden rounded-lg transition-opacity duration-150"
                  :class="[
                    webPreviewDark ? 'bg-neutral-900' : 'bg-white',
                    showWebSkeleton ? 'pointer-events-none opacity-0' : 'opacity-100',
                  ]"
                  :style="webFrameWrapperStyle"
                >
                  <iframe
                    ref="webIframeRef"
                    :srcdoc="webPreviewHtml"
                    sandbox="allow-same-origin"
                    scrolling="no"
                    class="block h-full w-full border-0"
                    :class="activeType === 'image' ? 'pointer-events-none' : ''"
                    :title="t('export.preview.title')"
                    @load="onWebIframeLoad"
                  />
                </div>
              </div>
            </main>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.velo-export-preview-enter-active,
.velo-export-preview-leave-active { transition: opacity 0.16s ease; }
.velo-export-preview-enter-from,
.velo-export-preview-leave-to { opacity: 0; }
:deep(.velo-pdf-page) {
  box-shadow: var(--shadow-popover);
  flex: none;
}
.velo-export-web-sheet {
  box-shadow: var(--shadow-popover);
}
</style>
