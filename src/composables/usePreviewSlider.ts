import { ref, computed, type ComponentPublicInstance } from 'vue'

export function usePreviewSlider(
  read: () => number,
  write: (v: number) => void,
  min: number,
  max: number,
  step: number,
) {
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
