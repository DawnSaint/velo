import { computed, nextTick, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'

export const MIN_PREVIEW_ZOOM = 0.25
export const MAX_PREVIEW_ZOOM = 3
export const DEFAULT_PREVIEW_ZOOM = 1
const REDRAW_DEBOUNCE_MS = 120

interface UseExportPreviewZoomOptions {
  open: Ref<boolean>
  isPdf: ComputedRef<boolean>
  hasPreviewContent: ComputedRef<boolean>
  canvasRef: Ref<HTMLElement | null>
  getContentWidth: () => number | undefined
  scheduleDraw: () => void
}

export function useExportPreviewZoom(opts: UseExportPreviewZoomOptions) {
  const zoom = ref(DEFAULT_PREVIEW_ZOOM)
  const userZoomed = ref(false)
  const renderedScale = ref(DEFAULT_PREVIEW_ZOOM)
  const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)

  let zoomRedrawTimer: ReturnType<typeof setTimeout> | null = null

  function clearZoomRedrawTimer() {
    if (zoomRedrawTimer) {
      clearTimeout(zoomRedrawTimer)
      zoomRedrawTimer = null
    }
  }

  function scheduleZoomRedraw() {
    if (!opts.isPdf.value) return
    clearZoomRedrawTimer()
    zoomRedrawTimer = setTimeout(() => {
      zoomRedrawTimer = null
      if (!opts.open.value || !opts.isPdf.value) return
      if (Math.abs(zoom.value - renderedScale.value) <= 0.0005) return
      opts.scheduleDraw()
    }, REDRAW_DEBOUNCE_MS)
  }

  function setZoom(target: number, clientX?: number, clientY?: number) {
    const oldZoom = zoom.value
    const nextZoom = Math.min(MAX_PREVIEW_ZOOM, Math.max(MIN_PREVIEW_ZOOM, Number(target.toFixed(4))))
    if (Math.abs(nextZoom - oldZoom) < 0.0001) return

    const canvas = opts.canvasRef.value
    const contentWidth = opts.getContentWidth()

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
    const canvas = opts.canvasRef.value
    const contentWidth = opts.getContentWidth()
    if (!canvas || !contentWidth) return DEFAULT_PREVIEW_ZOOM
    const cs = getComputedStyle(canvas)
    const innerW = canvas.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
    if (innerW <= 0 || innerW >= contentWidth) return DEFAULT_PREVIEW_ZOOM
    const fitted = Math.floor((innerW / contentWidth) * 100) / 100
    return Math.min(DEFAULT_PREVIEW_ZOOM, Math.max(MIN_PREVIEW_ZOOM, fitted))
  }

  function applyFitZoom() {
    const fit = computeFitZoom()
    zoom.value = fit
    if (opts.isPdf.value) renderedScale.value = fit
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
    setZoom(DEFAULT_PREVIEW_ZOOM)
  }

  function onWheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return
    e.preventDefault()
    e.stopPropagation()
    if (!opts.hasPreviewContent.value) return
    userZoomed.value = true
    let dy = e.deltaY
    if (e.deltaMode === 1) dy *= 16
    else if (e.deltaMode === 2) dy *= 320
    const factor = Math.exp(-dy * 0.0015)
    const canvas = opts.canvasRef.value
    const inCanvas = Boolean(canvas && e.target instanceof Node && canvas.contains(e.target))
    setZoom(zoom.value * factor, inCanvas ? e.clientX : undefined, inCanvas ? e.clientY : undefined)
  }

  onBeforeUnmount(() => {
    clearZoomRedrawTimer()
  })

  return {
    zoom,
    userZoomed,
    renderedScale,
    zoomPercent,
    clearZoomRedrawTimer,
    scheduleZoomRedraw,
    computeFitZoom,
    applyFitZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    onWheel,
  }
}
