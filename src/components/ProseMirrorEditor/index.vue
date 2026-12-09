<script setup lang="ts">

import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { NodeSelection, TextSelection } from 'prosemirror-state'
import EditorInner from './EditorInner.vue'
import FindReplace from '@/components/editor/findreplace/FindReplace.vue'
import ScrollEdgeFade from '@/components/editor/ScrollEdgeFade.vue'
import { useScrollEdgeFade } from '@/composables/useScrollEdgeFade'
import { createPmBackend } from './findreplace/pmBackend'
import type { WysiwygEditorHandle, ReorganizeAssetPayload } from '@/components/editor/types'
import { captureAnchor as captureCrossModeAnchor, applyAnchor as applyCrossModeAnchor, type CrossModeAnchor } from '@/components/crossModeSync'
import { revealHeadingInDom } from '@/utils/revealHeading'
import { resolveImageAssetAbsPath } from '@/utils/imagePath'
import { ensureTheme } from '@/lib/codeHighlight/codeBlockLangs'
import { useEditorStore } from '@/stores/editor'
import { useDocumentStore } from '@/stores/document'
import { schema } from './editor/schema'
import { cmdFormatCJKDocument } from './editor/shortcuts/commands/cjkCommands'
import { codeHighlightKey } from './nodes/CodeHighlightWidget'
import { cjkSpacingKey } from './plugins/cjkLetterSpacing'
import { autoPairKey } from './plugins/autoPair'
import { cjkAutoFormatKey } from './plugins/cjkAutoFormat'
import type { CursorPosition } from '@/utils/editorCursor'
import type { HeadingBreadcrumb } from '@/utils/breadcrumbs'

const props = withDefaults(defineProps<{
  modelValue: string
  fontFamily?: string
  fontSize?: string
  darkMode?: boolean
  /** 查找面板开关。v-model:find-open 双绑,App.vue 持有。 */
  findOpen?: boolean
  /** 只读模式：禁用编辑器输入。 */
  readOnly?: boolean
  /** 专注模式：当前段落外内容降透明度。 */
  focusMode?: boolean
  /** 打字机模式：光标锁定在视口中线（文档在光标下滚动）。 */
  typewriterMode?: boolean
}>(), {
  fontFamily: '-apple-system-font, BlinkMacSystemFont, Helvetica Neue, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Microsoft YaHei, Arial, sans-serif',
  fontSize: '16px',
  darkMode: false,
  findOpen: false,
  readOnly: false,
  focusMode: false,
  typewriterMode: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** v-model:find-open 的 update 端。FindReplace 关闭(X / Esc)时触发,
   *  把父级的 findOpen 翻成 false —— 唯一的回流路径。 */
  'update:findOpen': [open: boolean]
  'cursor-position-change': [position: CursorPosition]
  'heading-context-change': [chain: HeadingBreadcrumb[]]
  /** FindReplace 内按 Ctrl+Shift:F → 切全局搜索,App.vue 关本面板 + 开侧栏 search tab */
  'open-global-search': []
}>()

// CSS 自定义属性,响应式注入到容器上(--md-primary-color 由 App.vue 统一设在 <html>)
const editorStyle = computed(() => ({
  '--md-font-family': props.fontFamily,
  '--md-font-size': props.fontSize,
}))

// ========== 点卡片空白处 → 焦点拉回编辑器 ==========
// click 事件向上冒泡,点 .velo-editor 的 padding 时 target 是 .velo-editor 自己,
// 不会冒泡到作为子级的 <EditorInner>。所以这里把 @click 挂在最外层 card div 上,
// 走 defineExpose 拿到的 focusEditor() 调到 inner 里的 editor。
const innerRef = ref<InstanceType<typeof EditorInner> | null>(null)
const scrollContainerRef = ref<HTMLElement | null>(null)
const contentElRef = shallowRef<HTMLElement | null>(null)
const { canScrollUp, canScrollDown } = useScrollEdgeFade(scrollContainerRef, contentElRef)

onMounted(() => {
  contentElRef.value = getEditorView()?.dom ?? null
})

function onCardClick() {
  innerRef.value?.focusEditor()
}

// C3: 大文档 loading 遮罩。由 EditorInner emit 'loading-change' 控制。
// 渲染在滚动容器外（absolute inset-0 相对外层 div.relative），
// 避免遮罩随内容滚动出可视区。
const docLoading = ref(false)

// ========== 查找替换面板 ==========
// 状态全在 App.vue(v-model:find-open 透传),本组件只做透传 + 把 FindReplace
// 关闭事件回写给父级。父级改 findOpen / findInitialQuery / findInitialShowReplace
// → prop 流下来 → FindReplace watch 触发。这里没有任何镜像的本地 ref。
const editorStore = useEditorStore()
const documentStore = useDocumentStore()

/** 拿当前 inner 的 EditorView。modelValue 切换走 view.updateState,view 实例不变,
 *  这里返回的引用一直有效。 */
function getEditorView() {
  return innerRef.value?.getEditorView() ?? null
}

/** FindReplace 关闭时(点 X / 按 Esc)唯一回流路径 → 父级 v-model 翻成 false */
function onFindClose() {
  emit('update:findOpen', false)
}

// ========== 响应 editorStore 配置变化 → 同步到 PM 插件 state ==========

watch(
  () => [editorStore.codeLightTheme, editorStore.codeDarkTheme] as const,
  async ([light, dark]) => {
    const hl = await ensureTheme(light)
    await ensureTheme(dark)
    const view = getEditorView()
    if (!view || view.isDestroyed) return
    view.dispatch(view.state.tr.setMeta(codeHighlightKey, {
      highlighter: hl,
      lightTheme: light,
      darkTheme: dark,
    }))
  },
)

watch(
  () => editorStore.cjkLetterSpacing,
  (enabled) => {
    const view = getEditorView()
    if (!view || view.isDestroyed) return
    view.dispatch(view.state.tr.setMeta(cjkSpacingKey, { enabled }))
  },
)

watch(
  () => ({
    enabled: editorStore.autoPairEnabled,
    smartQuoteConversion: editorStore.cjkFormatting.smartQuoteConversion.auto,
    cjkCornerQuotes: editorStore.cjkFormatting.cjkCornerQuotes,
  }),
  (cfg) => {
    const view = getEditorView()
    if (!view || view.isDestroyed) return
    view.dispatch(view.state.tr.setMeta(autoPairKey, cfg))
  },
  { deep: true },
)

watch(
  () => ({
    cjkEnglishSpacing: editorStore.cjkFormatting.cjkEnglishSpacing.auto,
    fullwidthPunctuation: editorStore.cjkFormatting.fullwidthPunctuation.auto,
    dashConversion: editorStore.cjkFormatting.dashConversion.auto,
  }),
  (cfg) => {
    const view = getEditorView()
    if (!view || view.isDestroyed) return
    view.dispatch(view.state.tr.setMeta(cjkAutoFormatKey, cfg))
  },
  { deep: true },
)

// ========== WysiwygEditorHandle 统一对外契约 ==========

function getFindBackend() {
  const view = getEditorView()
  return view && !view.isDestroyed ? createPmBackend(view) : null
}

function captureAnchor(): CrossModeAnchor | null {
  return captureCrossModeAnchor(getEditorView(), 'pm')
}

function applyAnchor(anchor: CrossModeAnchor): void {
  applyCrossModeAnchor(getEditorView(), 'pm', anchor)
}

function revealHeading(level: number, displayText: string): void {
  const el = revealHeadingInDom(level, displayText)
  const view = getEditorView()
  if (el && view && !view.isDestroyed) {
    const pos = view.posAtDOM(el, 0)
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))))
  }
  view?.focus()
}

function locateImage(src: string, occurrence: number): void {
  const view = getEditorView()
  if (!view || view.isDestroyed) return
  let count = 0
  let targetPos = -1
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && (node.attrs.src as string) === src) {
      if (count === occurrence) {
        targetPos = pos
        return false
      }
      count++
    }
    return true
  })
  if (targetPos < 0) return
  const tr = view.state.tr.setSelection(NodeSelection.create(view.state.doc, targetPos))
  tr.scrollIntoView()
  view.dispatch(tr)
  view.focus()
}

function reorganizeAsset(payload: ReorganizeAssetPayload): void {
  const view = getEditorView()
  if (!view || view.isDestroyed) return
  const { oldAbsPath, newSrc } = payload
  const currentFilePath = documentStore.currentFilePath

  const matches: { pos: number; nodeSize: number }[] = []
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image') {
      const nodeAbsPath = resolveImageAssetAbsPath(node.attrs.src as string, currentFilePath)
      if (nodeAbsPath.replace(/\\/g, '/') === oldAbsPath.replace(/\\/g, '/')) {
        matches.push({ pos, nodeSize: node.nodeSize })
      }
    }
    return true
  })

  if (matches.length === 0) return

  const tr = view.state.tr
  if (newSrc === '') {
    for (let i = matches.length - 1; i >= 0; i--) {
      tr.delete(matches[i].pos, matches[i].pos + matches[i].nodeSize)
    }
  } else {
    for (const { pos } of matches) {
      const node = tr.doc.nodeAt(pos)
      if (node) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: newSrc })
      }
    }
  }
  view.dispatch(tr)
}

function formatCJK(): void {
  const view = getEditorView()
  if (!view || view.isDestroyed) return
  cmdFormatCJKDocument(schema)(view.state, view.dispatch.bind(view), view)
  view.focus()
}

function focus(): void {
  innerRef.value?.focusEditor()
}

// 保留 watch 占位(原本监听 props 变化)
watch(() => props.modelValue, () => {
  // 实际更新由 EditorInner 内部 watch props.modelValue 完成,这里 no-op
})

const handle: WysiwygEditorHandle = {
  getFindBackend,
  captureAnchor,
  applyAnchor,
  revealHeading,
  locateImage,
  reorganizeAsset,
  formatCJK,
  focus,
}

defineExpose({
  ...handle,
  getEditorView,
})
</script>

<template>
  <div
    :style="editorStyle"
    class="relative flex-1 min-w-0 bg-[var(--surface-2)]"
    @click="onCardClick"
  >
    <div ref="scrollContainerRef" v-velo-scroll class="flex justify-center-safe h-full w-full overflow-auto px-8 py-6 relative">
      <div
        :class="{
          'dark': props.darkMode,
          'focus-mode': props.focusMode,
        }"
        class="velo-editor h-full w-full min-w-0 max-w-[64vw]"
      >
        <!--
          modelValue 外部变化(切文件 / CLI 打开 / fs:watch 同步)→ EditorInner
          内部 watch 直接 view.updateState,无需 :key 重挂,view 实例稳定。
          ref 用于外层点击拉焦点。
        -->
        <EditorInner
          ref="innerRef"
          :model-value="modelValue"
          :read-only="readOnly"
          :focus-mode="focusMode"
          :typewriter-mode="typewriterMode"
          @update:model-value="emit('update:modelValue', $event)"
          @cursor-position-change="emit('cursor-position-change', $event)"
          @heading-context-change="emit('heading-context-change', $event)"
          @loading-change="docLoading = $event"
        />
      </div>
    </div>
    <ScrollEdgeFade :top="canScrollUp" :bottom="canScrollDown" />
    <!-- C3: 大文档 loading 遮罩 —— 在滚动容器外，absolute inset-0 相对外层 div.relative -->
    <div
      v-if="docLoading"
      class="absolute inset-0 z-50 flex items-center justify-center bg-[var(--surface-2)]"
      data-testid="doc-loading-overlay"
    >
      <div class="h-7 w-7 animate-spin rounded-full border-[3px] border-[var(--surface-border)] border-t-[var(--surface-pressed)]" />
    </div>
    <FindReplace
      :open="props.findOpen"
      :backend-getter="() => { const v = getEditorView(); return v ? createPmBackend(v) : null }"
      @close="onFindClose"
      @open-global-search="emit('open-global-search')"
    />
  </div>
</template>
