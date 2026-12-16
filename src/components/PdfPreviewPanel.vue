<script setup lang="ts">
// PDF 分页预览面板 —— 导出面板选「PDF 预览」后打开。
//
// 与最终 PDF 共用同一份 Display List：这里绝对定位成 DOM，导出时序列化成
// PDF 内容流。改页边距 / 字号 / 行距 / 页脚只走同步 relayout，正文不变
// 不重新渲染 KaTeX / mermaid / shiki / 图片。全部在前端完成，不依赖 WebView2。

import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type ComponentPublicInstance } from 'vue'
import { Loader2, Minus, Plus } from '@lucide/vue'
import { useI18n } from '@/i18n'
import { useDocumentStore } from '@/stores/document'
import { useEditorStore } from '@/stores/editor'
import { useExportStore } from '@/stores/export'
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

const open = () => exportStore.previewOpen
const engine = ref<Engine | null>(null)
const build = ref<PdfBuild | null>(null)
const doc = ref<PdfDocument | null>(null)
const canvasRef = ref<HTMLElement | null>(null)
const pagesRef = ref<HTMLElement | null>(null)
const exporting = ref(false)
const errorText = ref('')
const buildMs = ref(0)
const layoutMs = ref(0)
const renderMs = ref(0)
/** 构建 / 重排 / 绘制耗时仅 dev 环境展示 */
const isDev = import.meta.env.DEV

const opts = reactive<PdfLayoutOptions>({
  margins: { horizontal: 16, vertical: 18 },
  paperSize: 'a4',
  fontSize: 12,
  lineHeight: 1.75,
  showHeader: false,
  showFooter: true,
  headerText: '',
  dark: false,
  // 与 webview 导出同源：脚注引用用编辑器主色。
  primaryColor: editorStore.primaryColor,
})

/** 纸张下拉选项直接来自 PDF_PAPER_SIZES —— 新增纸张不必改这里。 */
const paperOptions = Object.entries(PDF_PAPER_SIZES).map(([value, spec]) => ({
  value,
  label: spec.label,
}))
/** VeloSelect 的 modelValue 是 string，进出时转成 PdfPaperSize 字面量。 */
const paperSize = computed({
  get: () => opts.paperSize ?? 'a4',
  set: (v: string) => { opts.paperSize = v as PdfPaperSize },
})

/** 预览视图缩放范围与步进（与页面字号 / 纸张大小正交，仅缩放画布视图）。 */
const MIN_ZOOM = 0.25
const MAX_ZOOM = 3
const DEFAULT_ZOOM = 1
const PAGE_GAP = 24
const REDRAW_DEBOUNCE_MS = 120

const zoom = ref(DEFAULT_ZOOM)
/** 当前 pagesRef 中已按此倍率渲染出 DOM；交互期靠 CSS scale(zoom / renderedScale) 零延迟跟随，停顿后重绘回矢量锐利。 */
const renderedScale = ref(DEFAULT_ZOOM)
const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)

const stageSizerStyle = computed(() => {
  const d = doc.value
  if (!d || d.pages.length === 0) return {}
  const n = d.pages.length
  return {
    width: `${d.pageWidth * zoom.value}px`,
    height: `${(n * d.pageHeight + Math.max(0, n - 1) * PAGE_GAP) * zoom.value}px`,
  }
})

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

const pageCount = () => doc.value?.pages.length ?? 0
const warnCount = () => (doc.value?.warnings.length ?? 0) + (doc.value?.missingGlyphs.length ?? 0)

function source() {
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
// 与 EditorGroup 的字号 / 缩放滑块同一套实现与类名，保证视觉与交互一致。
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
  // 函数 ref：把 DOM 元素写回内部 track（模板里用 :ref 绑定）
  const attach = (el: Element | ComponentPublicInstance | null) => {
    track.value = el && '$el' in el ? (el.$el as HTMLElement | null) : (el as HTMLElement | null)
  }
  return { track, attach, draggingRatio, active, ratio, onDown, onMove, onUp }
}

// reactive 包裹 → 模板里 marginH.active / marginH.ratio 直接是数值（自动解包）。
const marginH = reactive(useSlider(() => opts.margins.horizontal, v => { opts.margins.horizontal = v }, MARGIN_MIN, MARGIN_MAX, 1))
const marginV = reactive(useSlider(() => opts.margins.vertical, v => { opts.margins.vertical = v }, MARGIN_MIN, MARGIN_MAX, 1))
const fontSize = reactive(useSlider(() => opts.fontSize, v => { opts.fontSize = v }, 8, 20, 0.5))
const lineHeight = reactive(useSlider(() => opts.lineHeight, v => { opts.lineHeight = v }, 1.2, 2.4, 0.05))

let raf = 0
function scheduleDraw() {
  if (raf) cancelAnimationFrame(raf)
  raf = requestAnimationFrame(() => { raf = 0; void draw() })
}

let zoomRedrawTimer: ReturnType<typeof setTimeout> | null = null
function scheduleZoomRedraw() {
  if (zoomRedrawTimer) clearTimeout(zoomRedrawTimer)
  zoomRedrawTimer = setTimeout(() => {
    zoomRedrawTimer = null
    if (!open() || !doc.value) return
    if (Math.abs(zoom.value - renderedScale.value) <= 0.0005) return
    scheduleDraw()
  }, REDRAW_DEBOUNCE_MS)
}

/** 以视口内 (clientX, clientY)（缺省为画布中心）为锚点缩放：锚点下的页面内容尽量保持原地不动。 */
function setZoom(target: number, clientX?: number, clientY?: number) {
  const oldZoom = zoom.value
  const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(target.toFixed(4))))
  if (Math.abs(nextZoom - oldZoom) < 0.0001) return

  const canvas = canvasRef.value
  const d = doc.value

  if (!canvas || !d) {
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
  const oldSizerLeft = padLeft + Math.max(0, (innerW - d.pageWidth * oldZoom) / 2)
  const anchorX = canvas.scrollLeft + viewX - oldSizerLeft
  const anchorY = canvas.scrollTop + viewY - padTop
  const k = nextZoom / oldZoom

  zoom.value = nextZoom
  scheduleZoomRedraw()

  void nextTick(() => {
    const curInnerW = canvas.clientWidth - padLeft - padRight
    const newSizerLeft = padLeft + Math.max(0, (curInnerW - d.pageWidth * nextZoom) / 2)
    canvas.scrollLeft = Math.max(0, newSizerLeft + anchorX * k - viewX)
    canvas.scrollTop = Math.max(0, padTop + anchorY * k - viewY)
  })
}

function zoomIn() {
  setZoom((Math.floor(zoom.value * 10 + 1e-6) + 1) / 10)
}

function zoomOut() {
  setZoom((Math.ceil(zoom.value * 10 - 1e-6) - 1) / 10)
}

function resetZoom() {
  setZoom(DEFAULT_ZOOM)
}

function onWheel(e: WheelEvent) {
  if (!(e.ctrlKey || e.metaKey)) return
  e.preventDefault()
  e.stopPropagation()
  if (!doc.value) return
  let dy = e.deltaY
  if (e.deltaMode === 1) dy *= 16
  else if (e.deltaMode === 2) dy *= 320
  const factor = Math.exp(-dy * 0.0015)
  const canvas = canvasRef.value
  const inCanvas = Boolean(canvas && e.target instanceof Node && canvas.contains(e.target))
  setZoom(zoom.value * factor, inCanvas ? e.clientX : undefined, inCanvas ? e.clientY : undefined)
}

async function draw() {
  const mod = engine.value
  const d = doc.value
  if (!mod || !d || !pagesRef.value) return
  await nextTick()
  const targetScale = zoom.value
  renderMs.value = mod.renderAllPages(pagesRef.value, d, targetScale)
  renderedScale.value = targetScale
}

async function rebuild() {
  const mod = engine.value
  if (!mod || !open()) return
  errorText.value = ''
  try {
    const b = await mod.buildPdf(source(), opts)
    build.value = b
    doc.value = b.doc
    buildMs.value = b.buildMs
    layoutMs.value = b.layoutMs
    await draw()
  } catch (e) {
    errorText.value = formatError(e)
    console.error('PDF 预览构建失败', e)
  }
}

async function ensureEngine() {
  if (!engine.value) engine.value = await import('@/lib/export/pdfPreview')
  return engine.value
}

let contentTimer: ReturnType<typeof setTimeout> | null = null
watch(() => documentStore.content, () => {
  if (!open() || !engine.value) return
  if (contentTimer) clearTimeout(contentTimer)
  contentTimer = setTimeout(() => { void rebuild() }, 180)
})

watch(opts, () => {
  const b = build.value
  if (!b || !open()) return
  layoutMs.value = performance.now()
  doc.value = b.relayout({ ...opts, margins: { ...opts.margins } })
  layoutMs.value = performance.now() - layoutMs.value
  scheduleDraw()
}, { deep: true })

// 编辑器换主题色 → 同步重排（脚注引用跟随主色）。
watch(() => editorStore.primaryColor, () => {
  if (!open()) return
  opts.primaryColor = editorStore.primaryColor
})

// 编辑器换字体 → 重新构建子集字体并重排。
watch(() => [editorStore.fontFamily, editorStore.fontMono], () => {
  if (!open() || !engine.value) return
  void rebuild()
})

watch(() => exportStore.previewOpen, async (v) => {
  if (!v) {
    if (zoomRedrawTimer) { clearTimeout(zoomRedrawTimer); zoomRedrawTimer = null }
    return
  }
  zoom.value = DEFAULT_ZOOM
  renderedScale.value = DEFAULT_ZOOM
  await ensureEngine()
  await rebuild()
})

function onKeydown(e: KeyboardEvent) {
  if (!open()) return
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation()
    exportStore.closePdfPreview()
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

onMounted(() => document.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  if (contentTimer) clearTimeout(contentTimer)
  if (zoomRedrawTimer) clearTimeout(zoomRedrawTimer)
  if (raf) cancelAnimationFrame(raf)
})

function resetOpts() {
  opts.margins = { horizontal: 16, vertical: 18 }
  opts.paperSize = 'a4'
  opts.fontSize = 12
  opts.lineHeight = 1.75
  opts.showFooter = true
}

async function doExport() {
  const mod = engine.value
  const d = doc.value
  if (!mod || !d || exporting.value) return
  const raw = exportStore.previewFileName || documentStore.fileName || 'untitled'
  const base = raw.replace(/\.[^.]+$/, '')
  const target = await saveDialog({
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    defaultPath: `${base}.pdf`,
  })
  if (!target) return
  exporting.value = true
  try {
    const bytes = await mod.serializePdf(d)
    await writeFile(target, bytes)
    notify.success(t('export.succeeded', { path: target }), undefined, {
      label: t('export.revealInFolder'),
      onClick: () => { void revealItemInDir(target).catch(() => {}) },
    })
    // 成功即关(与导出面板「成功才关」语义一致);失败保持打开可改参数重试。
    exportStore.closePdfPreview()
  } catch (e) {
    console.error('PDF 预览导出失败', e)
    notify.error(t('export.failed', { error: formatError(e) }))
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="velo-pdf-preview">
      <div
        v-if="open()"
        class="fixed inset-0 z-[1400] flex items-center justify-center bg-black/30 pt-9.5 dark:bg-black/60"
        @click.self="exportStore.closePdfPreview()"
        @wheel="onWheel"
      >
        <div
          class="flex h-[94%] w-[min(1440px,96vw)] flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-3)] shadow-[var(--shadow-popover)]"
          role="dialog"
          aria-modal="true"
          :aria-label="t('export.pdfPreview.dialogAria')"
        >
          <!-- 顶栏 -->
          <div class="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--surface-border)] px-5">
            <span class="shrink-0 whitespace-nowrap text-base font-semibold text-[var(--chrome-text-active)]">{{ t('export.pdfPreview.title') }}</span>
            <span class="shrink-0 whitespace-nowrap rounded-md bg-[var(--surface-hover)] px-2 py-0.5 text-xs text-[var(--chrome-text-secondary)]">
              {{ t('export.pdfPreview.pageCount', { count: pageCount() }) }}
            </span>
            <span v-if="isDev" class="truncate text-xs text-[var(--chrome-text-secondary)]">
              {{ t('export.pdfPreview.timing', { build: buildMs.toFixed(0), layout: layoutMs.toFixed(1), render: renderMs.toFixed(1) }) }}
            </span>
            <span v-if="isDev && warnCount()" class="shrink-0 whitespace-nowrap text-xs text-amber-600 dark:text-amber-400">{{ t('export.pdfPreview.degradedCount', { count: warnCount() }) }}</span>
            <div class="ml-auto flex items-center gap-3">
              <div class="flex items-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-2)]/60 p-0.5">
                <button
                  type="button"
                  :disabled="!doc || zoom <= MIN_ZOOM"
                  :title="t('export.pdfPreview.zoomOutTitle')"
                  :aria-label="t('export.pdfPreview.zoomOutAria')"
                  class="flex h-7 w-7 items-center justify-center rounded-md text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  @click="zoomOut"
                >
                  <Minus class="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  :disabled="!doc"
                  :title="t('export.pdfPreview.resetZoomTitle')"
                  :aria-label="t('export.pdfPreview.resetZoomAria')"
                  class="h-7 min-w-[46px] rounded-md px-1.5 text-center text-xs tabular-nums text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  @click="resetZoom"
                >
                  {{ zoomPercent }}
                </button>
                <button
                  type="button"
                  :disabled="!doc || zoom >= MAX_ZOOM"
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
                :disabled="exporting"
                class="shrink-0 whitespace-nowrap rounded-lg border border-[var(--surface-border)] px-3 py-1.5 text-sm text-[var(--chrome-text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                @click="exportStore.closePdfPreview()"
              >
                {{ t('common.close') }}
              </button>
              <button
                type="button"
                :disabled="exporting || !doc"
                class="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[var(--chrome-accent-blue)] px-4 py-1.5 text-sm font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                @click="void doExport()"
              >
                <Loader2 v-if="exporting" class="h-4 w-4 animate-spin" />
                {{ exporting ? t('export.panel.exporting') : t('export.pdfPreview.exportPdf') }}
              </button>
            </div>
          </div>

          <div class="flex min-h-0 flex-1">
            <!-- 参数侧栏 -->
            <aside v-velo-scroll class="w-[268px] shrink-0 overflow-y-auto border-r border-[var(--surface-border)] px-4 py-4">
              <div class="mb-2 flex items-center justify-between">
                <span class="text-xs font-semibold text-[var(--chrome-text-primary)]">{{ t('export.pdfPreview.pageParams') }}</span>
                <button type="button" class="text-xs text-[var(--chrome-accent-blue)] hover:underline" @click="resetOpts">{{ t('export.pdfPreview.reset') }}</button>
              </div>

              <div class="mb-6">
                <div class="mb-1.5 text-[11px] text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.paperSize') }}</div>
                <VeloSelect
                  v-model="paperSize"
                  :options="paperOptions"
                  width-class="w-full"
                  :aria-label="t('export.pdfPreview.paperSize')"
                  :panel-z-index="1500"
                />
              </div>

              <div class="mb-5 space-y-3.5">
                <!-- 水平（左右） -->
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
                <!-- 垂直（上下） -->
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

              <div class="mb-5 space-y-3.5">
                <div>
                  <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                    <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.fontSize') }}</span>
                    <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ fontSize.active }}pt</span>
                  </div>
                  <div
                    :ref="fontSize.attach"
                    class="velo-slider-track relative h-6 w-full touch-none select-none"
                    :class="{ 'is-dragging': fontSize.draggingRatio !== null }"
                    role="slider"
                    :aria-label="t('export.pdfPreview.fontSizeAria')"
                    :aria-valuenow="fontSize.active"
                    :aria-valuemin="8"
                    :aria-valuemax="20"
                    :aria-valuetext="t('export.pdfPreview.fontSizeValueText', { size: fontSize.active })"
                    tabindex="0"
                    @pointerdown="fontSize.onDown"
                    @pointermove="fontSize.onMove"
                    @pointerup="fontSize.onUp"
                    @pointercancel="fontSize.onUp"
                  >
                    <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                    <span
                      class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                      :style="{ left: `${fontSize.ratio * 100}%` }"
                    />
                  </div>
                </div>
                <div>
                  <div class="mb-1 flex items-center justify-between gap-2 text-[11px]">
                    <span class="truncate text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.lineHeight') }}</span>
                    <span class="shrink-0 tabular-nums text-[var(--chrome-text-primary)]">{{ lineHeight.active.toFixed(2) }}</span>
                  </div>
                  <div
                    :ref="lineHeight.attach"
                    class="velo-slider-track relative h-6 w-full touch-none select-none"
                    :class="{ 'is-dragging': lineHeight.draggingRatio !== null }"
                    role="slider"
                    :aria-label="t('export.pdfPreview.lineHeight')"
                    :aria-valuenow="lineHeight.active"
                    :aria-valuemin="1.2"
                    :aria-valuemax="2.4"
                    :aria-valuetext="t('export.pdfPreview.lineHeightValueText', { value: lineHeight.active.toFixed(2) })"
                    tabindex="0"
                    @pointerdown="lineHeight.onDown"
                    @pointermove="lineHeight.onMove"
                    @pointerup="lineHeight.onUp"
                    @pointercancel="lineHeight.onUp"
                  >
                    <span class="velo-slider-line absolute inset-x-0 top-1/2 block h-0.5 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
                    <span
                      class="velo-slider-knob absolute top-1/2 block h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-md"
                      :style="{ left: `${lineHeight.ratio * 100}%` }"
                    />
                  </div>
                </div>
              </div>

              <div class="space-y-2 border-t border-[var(--surface-border)] pt-3">
                <label class="flex items-center gap-2 text-xs text-[var(--chrome-text-primary)]">
                  <input v-model="opts.showFooter" type="checkbox" class="accent-[var(--chrome-accent-blue)]"> {{ t('export.pdfPreview.showFooter') }}
                </label>
              </div>

              <div v-if="errorText" class="mt-4 rounded-md bg-red-500/10 p-2 text-[11px] text-red-600 dark:text-red-400">{{ errorText }}</div>
              <div v-if="isDev && doc?.warnings?.length" class="mt-4 space-y-1">
                <div class="text-[11px] font-semibold text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.warnings') }}</div>
                <div v-for="(w, i) in doc.warnings.slice(0, 8)" :key="i" class="text-[11px] text-amber-600 dark:text-amber-400">· {{ formatDiagnostic(w) }}</div>
              </div>
              <div v-if="isDev && doc?.missingGlyphs?.length" class="mt-3">
                <div class="text-[11px] font-semibold text-[var(--chrome-text-secondary)]">{{ t('export.pdfPreview.missingGlyphs') }}</div>
                <div class="mt-1 break-all text-[11px] text-amber-600 dark:text-amber-400">{{ doc.missingGlyphs.slice(0, 40).join(' ') }}</div>
              </div>
            </aside>

            <!-- 分页画布 -->
            <main ref="canvasRef" v-velo-scroll class="min-w-0 flex-1 overflow-auto bg-[var(--surface-2)] p-6">
              <div class="mx-auto" :style="stageSizerStyle">
                <div ref="pagesRef" class="flex w-max flex-col items-center" :style="pagesStyle" />
              </div>
            </main>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.velo-pdf-preview-enter-active,
.velo-pdf-preview-leave-active { transition: opacity 0.16s ease; }
.velo-pdf-preview-enter-from,
.velo-pdf-preview-leave-to { opacity: 0; }
:deep(.velo-pdf-page) {
  box-shadow: var(--shadow-popover);
  flex: none;
}
</style>
