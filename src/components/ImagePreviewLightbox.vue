<script setup lang="ts">
// 图片预览 lightbox —— 文件树点击图片 / 资产面板右键「预览」共用。
// 状态走 useImagePreviewStore(App.vue 单例挂载,Teleport to body)。
//
// 交互:
//  - 双击图片切换 适应↔100%(小图已在 100% 时 ↔200%)
//  - 滚轮缩放(锚定光标)/ 拖拽平移(任意比例,图片光标 grab)
//  - ← → 循环切换同组图片,Esc 关闭,+ - 0 1 键盘缩放
//  - 点暗背景关闭(点图片永远不关闭)
//
// 视觉:跟随全局浅色 / 暗色主题 —— 亮色用柔和中性灰遮罩 + 浮起工具条,
// 暗色用暗房深色;透明图铺随主题切换的棋盘格,浮层工具条沿用 surface-3 海拔体系。

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, ImageOff, Loader2, Minus, Plus, Scan, X } from '@lucide/vue'
import { useI18n } from '@/i18n'
import { stat, tauriOnly } from '@/tauri/fs'
import { useImagePreviewStore } from '@/stores/imagePreview'
import { useConfirmStore } from '@/stores/confirm'

const { t } = useI18n()
const preview = useImagePreviewStore()

const current = computed(() => preview.images[preview.index] ?? null)
const isSvg = computed(() => Boolean(current.value?.svg))
const hasMany = computed(() => preview.images.length > 1)

// ========== 视口 / 缩放 / 平移 ==========

const vw = ref(window.innerWidth)
const vh = ref(window.innerHeight)

const natW = ref(0)
const natH = ref(0)
const loaded = ref(false)
const loadError = ref(false)
const fileSize = ref<number | null>(null)

const scale = ref(1)
const tx = ref(0)
const ty = ref(0)
const isFit = ref(true)

const MIN_SCALE = 0.02
const MAX_SCALE = 32
// 顶部栏 / 底部工具条 / 两侧箭头留白
const PAD_X = 72
const PAD_TOP = 64
const PAD_BOTTOM = 96
// SVG 卡片内边距(两侧合计 48px),fitScale 计算时一并计入
const SVG_CARD_PAD = 24

const fitScale = computed(() => {
  if (!natW.value || !natH.value) return 1
  if (isSvg.value) {
    // 矢量图允许放大至 2× 以铺满视口(不发虚),同时限制过小图表不至于过度放大
    return Math.min(
      (vw.value - PAD_X * 2) / (natW.value + SVG_CARD_PAD * 2),
      (vh.value - PAD_TOP - PAD_BOTTOM) / (natH.value + SVG_CARD_PAD * 2),
      2,
    )
  }
  return Math.min((vw.value - PAD_X * 2) / natW.value, (vh.value - PAD_TOP - PAD_BOTTOM) / natH.value, 1)
})

const percentLabel = computed(() => `${Math.round(scale.value * 100)}%`)

const imgStyle = computed(() => ({
  transform: `translate(${tx.value}px, ${ty.value}px) scale(${scale.value})`,
}))

const svgCardStyle = computed(() => {
  const svg = current.value?.svg
  if (!svg) return {}
  return {
    transform: `translate(${tx.value}px, ${ty.value}px) scale(${scale.value})`,
    backgroundColor: svg.background || 'transparent',
    '--lp-svg-w': `${svg.width}px`,
    '--lp-svg-h': `${svg.height}px`,
  }
})

function applyFit() {
  scale.value = fitScale.value
  tx.value = 0
  ty.value = 0
  isFit.value = true
}

/** 以视口内 (cx, cy) 为锚点缩放到 target:锚点下的像素保持不动。 */
function zoomTo(target: number, cx: number, cy: number) {
  const old = scale.value
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, target))
  if (next === old) return
  const px = cx - vw.value / 2
  const py = cy - vh.value / 2
  tx.value = px - (px - tx.value) * (next / old)
  ty.value = py - (py - ty.value) * (next / old)
  scale.value = next
  isFit.value = false
}

function zoomBy(factor: number) {
  zoomTo(scale.value * factor, vw.value / 2, vh.value / 2)
}

function onWheel(e: WheelEvent) {
  if (!loaded.value) return
  zoomTo(scale.value * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY)
}

/** 双击内容:非适应比例 → 回适应;适应且 <100% → 100%;<200% → 200%;≥200% → 1.5×。
 *  按实际比例而非 isFit 标记判定,保证双击总有可见变化。 */
function toggleZoom() {
  if (!loaded.value) return
  if (Math.abs(scale.value - fitScale.value) > 0.001) {
    applyFit()
    return
  }
  if (scale.value < 0.999) zoomTo(1, vw.value / 2, vh.value / 2)
  else if (scale.value < 1.999) zoomTo(2, vw.value / 2, vh.value / 2)
  else zoomTo(scale.value * 1.5, vw.value / 2, vh.value / 2)
}

// ========== 拖拽平移 + 单击缩放 / 点背景关闭 ==========

const stageRef = ref<HTMLDivElement | null>(null)
const svgHostRef = ref<HTMLDivElement | null>(null)
const dragging = ref(false)
let dragMoved = 0
let downOnContent = false
let lastX = 0
let lastY = 0
let lastClickAt = 0
let lastClickX = 0
let lastClickY = 0

function isContentTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLImageElement) return true
  return target instanceof Element && target.closest('.lp-svg-card') !== null
}

// 内容 = 拖拽把手,恒 grab;背景点击 = 关闭,保持 default 不误导
const imgCursor = computed(() => {
  if (!loaded.value) return 'cursor-default'
  return dragging.value ? 'cursor-grabbing' : 'cursor-grab'
})

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  downOnContent = isContentTarget(e.target)
  dragMoved = 0
  if (!loaded.value) return
  dragging.value = true
  lastX = e.clientX
  lastY = e.clientY
  stageRef.value?.setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  const dx = e.clientX - lastX
  const dy = e.clientY - lastY
  lastX = e.clientX
  lastY = e.clientY
  dragMoved += Math.abs(dx) + Math.abs(dy)
  tx.value += dx
  ty.value += dy
}

function onPointerUp(e: PointerEvent) {
  if (!dragging.value) return
  dragging.value = false
  if (stageRef.value?.hasPointerCapture(e.pointerId)) {
    stageRef.value.releasePointerCapture(e.pointerId)
  }
}

/** 点暗背景 = 关闭;图片上单击不做事,双击(400ms 内同位置两击)切换缩放。
 *  不用原生 dblclick:舞台捕获指针后 click/dblclick 的 target 被重定向到舞台,
 *  原生双击在 capture 下不可靠;手动按 downOnImg + 时间/距离判定。
 *  拖拽松手不算点击,且打断双击链。 */
function onStageClick(e: MouseEvent) {
  if (dragMoved > 5) {
    lastClickAt = 0
    return
  }
  if (!downOnContent && !isContentTarget(e.target)) {
    lastClickAt = 0
    preview.close()
    return
  }
  const now = Date.now()
  if (now - lastClickAt < 400 && Math.abs(e.clientX - lastClickX) <= 10 && Math.abs(e.clientY - lastClickY) <= 10) {
    lastClickAt = 0
    toggleZoom()
  }
  else {
    lastClickAt = now
    lastClickX = e.clientX
    lastClickY = e.clientY
  }
}

// ========== 图片加载 / 元信息 ==========

let statToken = 0

function onImgLoad(e: Event) {
  const img = e.target as HTMLImageElement
  natW.value = img.naturalWidth
  natH.value = img.naturalHeight
  loaded.value = true
  loadError.value = false
  applyFit()
}

function onImgError() {
  loaded.value = false
  loadError.value = true
}

async function fetchSize(absPath: string | null) {
  const token = ++statToken
  fileSize.value = null
  if (!absPath || !tauriOnly()) return
  try {
    const info = await stat(absPath)
    if (token === statToken) fileSize.value = info.size
  }
  catch { /* 元信息拿不到就不显示 */ }
}

const sizeLabel = computed(() => {
  const n = fileSize.value
  if (n === null) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
})

const metaLabel = computed(() => {
  const parts: string[] = []
  if (loaded.value && natW.value) parts.push(`${natW.value} × ${natH.value}`)
  if (sizeLabel.value) parts.push(sizeLabel.value)
  if (hasMany.value) parts.push(`${preview.index + 1} / ${preview.images.length}`)
  return parts.join(' · ')
})

// 切图:重置变换 + 元信息,预载相邻图让 ←→ 无白屏
watch(current, (img, old) => {
  if (img?.url === old?.url && img?.svg?.markup === old?.svg?.markup) return
  lastClickAt = 0
  if (img?.svg) {
    natW.value = img.svg.width
    natH.value = img.svg.height
    loaded.value = true
    loadError.value = false
    fileSize.value = null
    applyFit()
    return
  }
  loaded.value = false
  loadError.value = false
  natW.value = 0
  natH.value = 0
  scale.value = 1
  tx.value = 0
  ty.value = 0
  isFit.value = true
  void fetchSize(img?.absPath ?? null)
  if (!preview.isOpen || !img) return
  const n = preview.images.length
  if (n > 1) {
    for (const d of [-1, 1]) {
      const neighbor = preview.images[(preview.index + d + n) % n]
      if (neighbor && neighbor.url !== img.url && !neighbor.svg) {
        const pre = new Image()
        pre.src = neighbor.url
      }
    }
  }
}, { immediate: true })

watch(() => preview.isOpen, (open) => {
  if (!open || !current.value) return
  if (current.value.svg) {
    lastClickAt = 0
    applyFit()
  }
  else {
    void fetchSize(current.value.absPath)
  }
})

watch(
  [svgHostRef, () => current.value?.svg],
  ([host, svg]) => {
    if (!host) return
    host.innerHTML = svg?.markup ?? ''
    const svgEl = host.querySelector('svg')
    if (svgEl && svg) {
      // pele 输出的 <svg> 自带内联 style="max-width:100%;height:auto"，内联权重高于样式表，
      // 会先被视口压窄再叠 transform:scale(fitScale) 导致超宽图被双重缩小；必须在此覆写为真实固有尺寸。
      svgEl.style.width = `${svg.width}px`
      svgEl.style.height = `${svg.height}px`
      svgEl.style.maxWidth = 'none'
      svgEl.style.maxHeight = 'none'
    }
  },
  { flush: 'post' },
)

function onResize() {
  vw.value = window.innerWidth
  vh.value = window.innerHeight
  if (isFit.value) applyFit()
}

// ========== 键盘 ==========

function onKeydown(e: KeyboardEvent) {
  if (!preview.isOpen) return
  // 确认弹窗浮在 lightbox 之上时,Esc 交给弹窗结算
  if (useConfirmStore().current) return
  switch (e.key) {
    case 'Escape':
      e.preventDefault()
      e.stopPropagation()
      preview.close()
      break
    case 'ArrowLeft':
      e.preventDefault()
      e.stopPropagation()
      preview.step(-1)
      break
    case 'ArrowRight':
      e.preventDefault()
      e.stopPropagation()
      preview.step(1)
      break
    case '+':
    case '=':
      e.preventDefault()
      zoomBy(1.25)
      break
    case '-':
      e.preventDefault()
      zoomBy(0.8)
      break
    case '0':
      e.preventDefault()
      applyFit()
      break
    case '1':
      e.preventDefault()
      zoomTo(1, vw.value / 2, vh.value / 2)
      break
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', onResize)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="lp">
      <div
        v-if="preview.isOpen && current"
        class="fixed inset-0 z-[1200] select-none bg-gray-100/94 backdrop-blur-md dark:bg-[#0b0d12]/95"
        role="dialog"
        aria-modal="true"
        :aria-label="current.name"
      >
        <!-- 舞台:滚轮缩放 / 拖拽平移 / 双击图片缩放 / 点背景关闭 -->
        <div
          ref="stageRef"
          class="lp-stage absolute inset-0 flex items-center justify-center overflow-hidden"
          :class="dragging ? 'cursor-grabbing' : 'cursor-default'"
          style="touch-action: none"
          @wheel.prevent="onWheel"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @click="onStageClick"
        >
          <div
            v-if="current.svg"
            ref="svgHostRef"
            class="lp-svg-card"
            :class="[imgCursor, { 'lp-svg-card--framed': Boolean(current.svg.background) }]"
            :style="svgCardStyle"
            data-testid="lp-svg"
          />
          <img
            v-else-if="!loadError"
            :key="current.url"
            :src="current.url"
            :alt="current.name"
            draggable="false"
            class="lp-img max-w-none"
            :class="[{ 'lp-img--ready': loaded }, imgCursor]"
            :style="imgStyle"
            @load="onImgLoad"
            @error="onImgError"
          >
          <Loader2
            v-if="!isSvg && !loaded && !loadError"
            :size="28"
            class="pointer-events-none absolute animate-spin text-gray-400 dark:text-white/40"
          />
          <!-- 加载失败 -->
          <div v-if="!isSvg && loadError" class="pointer-events-none flex flex-col items-center gap-3 px-8 text-center">
            <ImageOff :size="40" :stroke-width="1.2" class="text-gray-400 dark:text-white/30" />
            <span class="text-sm text-[var(--chrome-text-primary)]">{{ t('shell.lightbox.loadFailed') }}</span>
            <span class="max-w-[60vw] break-all font-mono text-[11px] text-[var(--chrome-text-secondary)]">{{ current.absPath ?? current.url }}</span>
            <span class="text-[11px] text-gray-400 dark:text-gray-500">{{ t('shell.lightbox.loadFailedHint') }}</span>
          </div>
        </div>

        <!-- 顶部窗口拖拽区(避让 z-[2000] 窗口控制按钮,预览时仍可拖动窗口) -->
        <div
          data-tauri-drag-region
          class="absolute inset-x-0 top-0 h-9.5"
        />

        <!-- 顶栏:名称 + 元信息 / 动作 -->
        <!-- top-9.5 避让顶栏高度:右上角关闭按钮不与窗口控制按钮 / macOS 交通灯重叠。 -->
        <div class="pointer-events-none absolute inset-x-0 top-9.5 flex h-14 items-center justify-between gap-4 px-4">
          <div class="pointer-events-auto flex min-w-0 flex-col">
            <span class="truncate text-sm font-medium text-[var(--chrome-text-active)]" :title="current.absPath ?? current.url">{{ current.name }}</span>
            <span v-if="metaLabel" class="text-[11px] tabular-nums text-[var(--chrome-text-secondary)]">{{ metaLabel }}</span>
          </div>
          <div class="pointer-events-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              class="lp-btn"
              :title="t('shell.lightbox.closeTitle')"
              data-testid="lp-close"
              @click="preview.close()"
            >
              <X :size="17" />
            </button>
          </div>
        </div>

        <!-- 左右切换 -->
        <template v-if="hasMany">
          <button
            type="button"
            class="lp-nav left-3"
            :title="t('shell.lightbox.prevTitle')"
            data-testid="lp-prev"
            @click="preview.step(-1)"
          >
            <ChevronLeft :size="20" />
          </button>
          <button
            type="button"
            class="lp-nav right-3"
            :title="t('shell.lightbox.nextTitle')"
            data-testid="lp-next"
            @click="preview.step(1)"
          >
            <ChevronRight :size="20" />
          </button>
        </template>

        <!-- 底部缩放工具条 -->
        <div class="absolute bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-[var(--surface-border)] bg-[color-mix(in_srgb,var(--surface-3)_92%,transparent)] px-1.5 py-1 shadow-[var(--shadow-popover)] backdrop-blur-sm">
          <button type="button" class="lp-btn" :title="t('shell.lightbox.zoomOutTitle')" data-testid="lp-zoom-out" @click="zoomBy(0.8)">
            <Minus :size="15" />
          </button>
          <button
            type="button"
            class="lp-btn min-w-14 px-1 text-xs tabular-nums"
            :title="t('shell.lightbox.resetFitTitle')"
            data-testid="lp-percent"
            @click="applyFit"
          >
            {{ percentLabel }}
          </button>
          <button type="button" class="lp-btn" :title="t('shell.lightbox.zoomInTitle')" data-testid="lp-zoom-in" @click="zoomBy(1.25)">
            <Plus :size="15" />
          </button>
          <div class="mx-1 h-4 w-px bg-[var(--surface-border)]" />
          <button
            type="button"
            class="lp-btn gap-1 px-2 text-xs"
            :class="{ 'lp-btn--active': isFit }"
            :title="t('shell.lightbox.fitTitle')"
            data-testid="lp-fit"
            @click="applyFit"
          >
            <Scan :size="14" />
            {{ t('shell.lightbox.fit') }}
          </button>
          <button
            type="button"
            class="lp-btn px-2 text-xs tabular-nums"
            :class="{ 'lp-btn--active': !isFit && Math.abs(scale - 1) < 0.001 }"
            :title="t('shell.lightbox.actualSizeTitle')"
            data-testid="lp-actual"
            @click="zoomTo(1, vw / 2, vh / 2)"
          >
            1:1
          </button>
        </div>

        <!-- 快捷键提示 -->
        <div class="pointer-events-none absolute bottom-6 left-4 hidden text-[11px] text-gray-400 dark:text-white/30 md:block">
          {{ hasMany ? t('shell.lightbox.hintMany') : t('shell.lightbox.hintSingle') }}
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.lp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  min-width: 30px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--chrome-text-primary);
  transition: background-color 120ms ease, color 120ms ease;
}
.lp-btn:hover {
  background: var(--surface-hover);
  color: var(--chrome-text-active);
}
.lp-btn--active {
  background: var(--surface-pressed);
  color: var(--chrome-text-active);
}

.lp-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  border: 1px solid var(--surface-border);
  background: color-mix(in srgb, var(--surface-3) 82%, transparent);
  color: var(--chrome-text-primary);
  box-shadow: var(--shadow-card);
  transition: background-color 120ms ease, color 120ms ease;
}
.lp-nav:hover {
  background: var(--surface-3);
  color: var(--chrome-text-active);
}

/* 透明图棋盘格(随图片一起缩放,明暗各一套中性格) */
.lp-img {
  flex-shrink: 0;
  --lp-checker-a: var(--color-gray-100);
  --lp-checker-b: var(--color-gray-200);
  opacity: 0;
  transition: opacity 180ms ease;
  border: 1px solid var(--surface-border);
  background-color: var(--lp-checker-a);
  background-image:
    linear-gradient(45deg, var(--lp-checker-b) 25%, transparent 25%, transparent 75%, var(--lp-checker-b) 75%),
    linear-gradient(45deg, var(--lp-checker-b) 25%, transparent 25%, transparent 75%, var(--lp-checker-b) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 8px 8px;
  box-shadow: 0 12px 40px color-mix(in srgb, var(--color-slate-900) 14%, transparent);
  will-change: transform;
}
:global(.dark .lp-img) {
  --lp-checker-a: var(--color-gray-800);
  --lp-checker-b: color-mix(in srgb, var(--color-gray-700) 65%, var(--color-gray-800));
  box-shadow: 0 8px 40px color-mix(in srgb, var(--color-black) 55%, transparent);
}
.lp-img--ready {
  opacity: 1;
}

/* 矢量 SVG 预览容器(如 Mermaid):默认透明融入背景不叠双层卡片，仅在显式传 background 时加卡片边框与阴影；
   flex-shrink: 0 防止超宽图先被 flex 舞台压窄再叠加 transform:scale 导致双重缩放；
   不挂 will-change: transform,让浏览器放大时按矢量重栅格化保持锐利。 */
.lp-svg-card {
  flex-shrink: 0;
  padding: 24px;
  border-radius: 12px;
}
.lp-svg-card--framed {
  border: 1px solid var(--surface-border);
  box-shadow: 0 12px 40px color-mix(in srgb, var(--color-slate-900) 12%, transparent);
}
:global(.dark .lp-svg-card--framed) {
  box-shadow: 0 8px 40px color-mix(in srgb, var(--color-black) 55%, transparent);
}
.lp-svg-card :deep(svg) {
  display: block;
  width: var(--lp-svg-w);
  height: var(--lp-svg-h);
  max-width: none;
  max-height: none;
  animation: none;
}

.lp-enter-active {
  transition: opacity 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
.lp-leave-active {
  transition: opacity 140ms ease-in;
}
.lp-enter-active .lp-stage {
  transition: transform 200ms cubic-bezier(0.16, 1, 0.3, 1);
}
.lp-leave-active .lp-stage {
  transition: transform 140ms ease-in;
}
.lp-enter-from {
  opacity: 0;
}
.lp-enter-from .lp-stage {
  transform: scale(0.94);
}
.lp-leave-to {
  opacity: 0;
}
.lp-leave-to .lp-stage {
  transform: scale(0.97);
}
@media (prefers-reduced-motion: reduce) {
  .lp-enter-active .lp-stage,
  .lp-leave-active .lp-stage {
    transition: none;
  }
  .lp-enter-from .lp-stage,
  .lp-leave-to .lp-stage {
    transform: none;
  }
}
</style>