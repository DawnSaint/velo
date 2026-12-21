<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, onUnmounted, onDeactivated, ref, watch, type CSSProperties } from 'vue'
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, List } from '@lucide/vue'
import { useI18n } from '@/i18n'
import SidebarPanelHeader from './SidebarPanelHeader.vue'
import { useOutlineStore } from '@/stores/outline'
import { useDocumentStore } from '@/stores/document'
import { buildHeadingTree, parseHeadings, type HeadingItem } from '@/utils/outline'
import { revealHeadingInDom } from '@/utils/revealHeading'

const props = defineProps<{
  modelValue: string
  filePath: string | null
}>()

const { t } = useI18n()
const outlineStore = useOutlineStore()
const documentStore = useDocumentStore()

// 启动期文档尚未完成恢复 / 读盘时展示纯骨架屏，避免先闪「暂无标题」再弹出目录。
const skeletonRows = [
  { indent: 0, width: '58%' },
  { indent: 1, width: '44%' },
  { indent: 1, width: '66%' },
  { indent: 2, width: '48%' },
  { indent: 0, width: '52%' },
  { indent: 1, width: '38%' },
]
const showSkeleton = computed(() =>
  documentStore.tabsHydrating || documentStore.activeContentLoading,
)

// ========== 类型 ==========
interface FlatItem {
  level: number
  text: string
  displayText: string
  key: string
  indent: number
  hasChildren: boolean
  expanded: boolean
}

const tree = ref<HeadingItem[]>(parseHeadings(props.modelValue))

// ========== 折叠状态：使用 Set 追踪被折叠的 key ==========
const collapsedKeys = ref<Set<string>>(new Set())

let clickLockTimer: ReturnType<typeof setTimeout> | null = null
let scrollSpyLocked = false

function unlockScrollSpy() {
  scrollSpyLocked = false
  if (clickLockTimer) {
    clearTimeout(clickLockTimer)
    clickLockTimer = null
  }
}

function lockScrollSpyForClick(durationMs = 600) {
  scrollSpyLocked = true
  if (clickLockTimer) clearTimeout(clickLockTimer)
  clickLockTimer = setTimeout(() => {
    clickLockTimer = null
    scrollSpyLocked = false
  }, durationMs)
}

// 文件路径变化:从 store 读该文件的折叠状态,避免切换文件时折叠状态串台
// (原来的实现下,两份文档里恰好同名/同级的标题会共用同一 key,折叠会"穿越")
// immediate: true 覆盖初始空 Set;对未保存(path 为 null)的新文档保持空
watch(() => props.filePath, (path) => {
  unlockScrollSpy()
  collapsedKeys.value = path
    ? new Set(outlineStore.getKeysFor(path))
    : new Set()
}, { immediate: true })

function toggleExpand(key: string) {
  const next = new Set(collapsedKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  collapsedKeys.value = next
  // 同步到 store → 触发 App.vue 的 debounce 落盘
  outlineStore.setKeysFor(props.filePath, next)
}

/** 可折叠顶层标题全部处于折叠态时，视为全折叠态 */
const isAllCollapsed = computed(() => {
  const collapsibleRoots = tree.value.filter(it => it.children.length > 0)
  return collapsibleRoots.length > 0 && collapsibleRoots.every(it => collapsedKeys.value.has(it.key))
})

/** 全部折叠:把所有有子项的标题 key 都加入折叠集合 */
function collapseAll() {
  const all = new Set<string>()
  function walk(items: HeadingItem[]) {
    for (const it of items) {
      if (it.children.length > 0) all.add(it.key)
      walk(it.children)
    }
  }
  walk(tree.value)
  collapsedKeys.value = all
  outlineStore.setKeysFor(props.filePath, all)
}

/** 全部展开:清空折叠集合 */
function expandAll() {
  const empty = new Set<string>()
  collapsedKeys.value = empty
  outlineStore.setKeysFor(props.filePath, empty)
}

function toggleCollapseAll() {
  if (isAllCollapsed.value) expandAll()
  else collapseAll()
}

watch(() => props.modelValue, (v) => {
  tree.value = parseHeadings(v)
  // 删除掉再也不存在的折叠键 —— 保留仍然在树里的，跨编辑保持折叠状态
  const live = new Set<string>()
  function walk(items: HeadingItem[]) {
    for (const it of items) { live.add(it.key); walk(it.children) }
  }
  walk(tree.value)
  if (collapsedKeys.value.size) {
    const cleaned = new Set<string>()
    for (const k of collapsedKeys.value) if (live.has(k)) cleaned.add(k)
    if (cleaned.size !== collapsedKeys.value.size) {
      collapsedKeys.value = cleaned
      // 编辑后失效的 key 也要从 store 里清掉,否则下次打开会复活
      outlineStore.setKeysFor(props.filePath, cleaned)
    }
  }
  // 高亮键也可能因为标题文本被改而失效 —— 默认回退到第一个标题,
  // 避免出现"加载完文档,大纲什么都不高亮"的情况。scroll-spy 接下来
  // 会基于实际滚动位置覆盖,这里只是兜底。
  if (currentKey.value && !live.has(currentKey.value)) {
    currentKey.value = tree.value[0]?.key ?? null
  }
  // 首次进入/刚加载文档:tree 重建后,如果还没高亮,就高亮第一个。
  if (!currentKey.value && tree.value[0]) {
    currentKey.value = tree.value[0].key
  }
})

// ========== 将树展平为可视列表 ==========
const flatList = computed<FlatItem[]>(() => {
  const result: FlatItem[] = []
  const collapsed = collapsedKeys.value

  function walk(items: HeadingItem[], depth: number) {
    for (const item of items) {
      const expanded = !collapsed.has(item.key)
      result.push({
        level: item.level,
        text: item.text,
        displayText: item.displayText,
        key: item.key,
        indent: depth,
        hasChildren: item.children.length > 0,
        expanded,
      })
      if (expanded && item.children.length) walk(item.children, depth + 1)
    }
  }
  walk(tree.value, 0)
  return result
})

// 区分两种"空":文档真的没标题 vs 过滤后无匹配
const isDocEmpty = computed(() => tree.value.length === 0)

// 全树索引：(level, displayText) → (自身 key, 祖先 key 链)。
// scroll-spy 据此能在祖先被折叠、自身不在 flatList 时，回退到最近一个仍可见的祖先去高亮。
interface HeadingIndexEntry {
  key: string
  ancestors: string[]
}
const headingIndex = computed<Map<string, HeadingIndexEntry>>(() => {
  const map = new Map<string, HeadingIndexEntry>()
  function walk(items: HeadingItem[], ancestors: string[]) {
    for (const item of items) {
      const k = `${item.level} ${item.displayText}`
      // 同 (level, text) 的重复保留第一个 —— DOM 那边也只能用 textContent 匹配，没办法
      if (!map.has(k)) map.set(k, { key: item.key, ancestors: [...ancestors] })
      walk(item.children, [...ancestors, item.key])
    }
  }
  walk(tree.value, [])
  return map
})

// ========== 滚动到标题 ==========
// 走共享 util(与统一命令面板 @ 符号模式同款 DOM 跳转 + outline-highlight 闪烁)。
function onItemClick(item: FlatItem) {
  if (revealHeadingInDom(item.level, item.displayText)) {
    currentKey.value = item.key
    lockScrollSpyForClick()
    return
  }
  // 没匹配到 = 标题已不在编辑器里(content 回写滞后 / 内容被删)。以 DOM 中
  // 真实存在的标题为准重建一次,避免旧 title 一直挂在面板上且怎么点都没反应。
  const editor = document.querySelector('.ProseMirror')
  // 只读 diff 视图也是一个 .ProseMirror,但它不是当前文档的真相源。
  if (!editor || !editor.closest('.velo-editor')) return
  const flat: { level: number; text: string; displayText: string }[] = []
  editor.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6').forEach((el) => {
    const text = el.textContent?.trim()
    if (text) flat.push({ level: Number(el.tagName.substring(1)), text, displayText: text })
  })
  if (flat.length) tree.value = buildHeadingTree(flat)
}

// ========== 缩进（与文件树一致：base 12px + 每级 12px） ==========
const indentStyleCache = new Map<number, CSSProperties>()
function indentStyle(depth: number): CSSProperties {
  const cached = indentStyleCache.get(depth)
  if (cached) return cached
  const result: CSSProperties = { paddingLeft: `${12 + depth * 12}px` }
  indentStyleCache.set(depth, result)
  return result
}

// ========== Scroll-spy：跟踪编辑器当前滚动到的标题，在大纲中加粗高亮 ==========
const currentKey = ref<string | null>(null)

let scrollContainer: HTMLElement | null = null
let rafId: number | null = null
let attachTimer: ReturnType<typeof setTimeout> | null = null
let scrollSpyActive = false

function getScrollContainer(): HTMLElement | null {
  // 编辑器的可滚动容器是 .velo-editor 的父元素（带 overflow-auto 的那层）
  const editor = document.querySelector('.velo-editor')
  return (editor?.parentElement as HTMLElement | null) ?? null
}

function resolveVisibleKey(level: number, text: string): string | null {
  // 在全树里查匹配项 —— 即使自身因祖先折叠不在 flatList 里也能查到
  const entry = headingIndex.value.get(`${level} ${text}`)
  if (!entry) return null

  const visible = new Set(flatList.value.map(i => i.key))
  if (visible.has(entry.key)) return entry.key
  // 自身被折叠藏起来了：往上找最近一个仍可见的祖先来高亮
  for (let i = entry.ancestors.length - 1; i >= 0; i--) {
    if (visible.has(entry.ancestors[i])) return entry.ancestors[i]
  }
  return null
}

function findCurrentHeading() {
  if (!scrollContainer) return
  const rect = scrollContainer.getBoundingClientRect()
  // "视口顶线"往下 20px 算作当前标题分界线
  const threshold = rect.top + 20

  const headings = scrollContainer.querySelectorAll<HTMLElement>('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4, .ProseMirror h5, .ProseMirror h6')
  if (headings.length === 0) {
    currentKey.value = null
    return
  }

  // 文档已滚到底部时，尾部短标题受文末高度限制永远到不了顶线 threshold，
  // 直接落到最后一个标题（仅在容器已实际向下滚动后生效，避免短文档首屏误高亮末项）。
  const atBottom = scrollContainer.scrollTop > 0
    && scrollContainer.scrollTop + scrollContainer.clientHeight >= scrollContainer.scrollHeight - 2
  if (atBottom) {
    const last = headings[headings.length - 1]
    currentKey.value = resolveVisibleKey(Number(last.tagName.substring(1)), last.textContent?.trim() ?? '')
    return
  }

  let lastAbove: { level: number, text: string } | null = null
  for (const h of headings) {
    if (h.getBoundingClientRect().top <= threshold) {
      lastAbove = {
        level: Number(h.tagName.substring(1)),
        text: h.textContent?.trim() ?? '',
      }
    }
    else {
      break
    }
  }

  if (!lastAbove) {
    // 没有任何 heading 在视口顶线之上 —— 通常发生在:
    //   1) 滚到文档最顶端(第一个 heading 还在 padding 之下,没越过 20px 阈值)
    //   2) 文档还没滚到第一个 heading
    // 这两种情况都应该高亮第一个 heading,而不是空着。
    const first = headings[0]
    currentKey.value = resolveVisibleKey(Number(first.tagName.substring(1)), first.textContent?.trim() ?? '')
    return
  }

  currentKey.value = resolveVisibleKey(lastAbove.level, lastAbove.text)
}

function onScroll() {
  if (scrollSpyLocked) {
    // 点击大纲触发的平滑滚动期间不回写 currentKey，滚动停下 150ms 后自动解锁
    if (clickLockTimer) clearTimeout(clickLockTimer)
    clickLockTimer = setTimeout(() => {
      clickLockTimer = null
      scrollSpyLocked = false
    }, 150)
    return
  }
  if (rafId !== null) return
  rafId = requestAnimationFrame(() => {
    rafId = null
    if (!scrollSpyLocked) findCurrentHeading()
  })
}

function attachScrollListener() {
  if (scrollContainer) {
    scrollContainer.removeEventListener('scroll', onScroll)
    scrollContainer.removeEventListener('wheel', unlockScrollSpy)
    scrollContainer.removeEventListener('pointerdown', unlockScrollSpy)
  }
  scrollContainer = getScrollContainer()
  if (scrollContainer) {
    scrollContainer.addEventListener('scroll', onScroll, { passive: true })
    scrollContainer.addEventListener('wheel', unlockScrollSpy, { passive: true })
    scrollContainer.addEventListener('pointerdown', unlockScrollSpy, { passive: true })
    if (!scrollSpyLocked) findCurrentHeading()
  }
}

function scheduleAttachScrollListener() {
  if (attachTimer) clearTimeout(attachTimer)
  attachTimer = setTimeout(() => {
    attachTimer = null
    if (scrollSpyActive) attachScrollListener()
  }, 200)
}

function detachScrollListener() {
  scrollSpyActive = false
  unlockScrollSpy()
  if (attachTimer) {
    clearTimeout(attachTimer)
    attachTimer = null
  }
  if (scrollContainer) {
    scrollContainer.removeEventListener('scroll', onScroll)
    scrollContainer.removeEventListener('wheel', unlockScrollSpy)
    scrollContainer.removeEventListener('pointerdown', unlockScrollSpy)
    scrollContainer = null
  }
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
}

function activateScrollSpy() {
  scrollSpyActive = true
  attachScrollListener()
  if (!scrollContainer) nextTick(() => {
    if (scrollSpyActive) attachScrollListener()
  })
  scheduleAttachScrollListener()
}

onMounted(() => { activateScrollSpy() })
onActivated(() => { activateScrollSpy() })
onDeactivated(detachScrollListener)
onUnmounted(detachScrollListener)
</script>

<template>
  <!--
    h-full + flex flex-col:撑满外层 aside 的高度,让子项可以 flex-1 分配空间
    列表 min-h-0 flex-1 overflow-y-auto:拿走剩余空间,内容超出时出滚动条
      (min-h-0 关键 —— flex 子项默认 min-height: auto,会撑到内容高度,
       不加 min-h-0 的话 overflow-y-auto 永远没机会触发,这是经典 flex 坑)
    min-w-0(v0.5.5):替换原 min-w-64,允许 splitter 拉到 200px;overflow-hidden
       防止窄态时子元素溢出。
  -->
  <div class="flex h-full min-w-0 flex-col overflow-hidden">
    <SidebarPanelHeader :title="t('sidebar.outline.title')">
      <template v-if="!showSkeleton && !isDocEmpty" #actions>
        <button
          class="flex size-5.5 items-center justify-center rounded text-gray-500 transition-colors hover:bg-[var(--surface-hover)] hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          :title="t(isAllCollapsed ? 'sidebar.outline.expandAll' : 'sidebar.outline.collapseAll')"
          :aria-label="t(isAllCollapsed ? 'sidebar.outline.expandAll' : 'sidebar.outline.collapseAll')"
          @click.stop="toggleCollapseAll"
        >
          <ChevronsUpDown v-if="isAllCollapsed" :size="13" :stroke-width="1.75" class="pointer-events-none" />
          <ChevronsDownUp v-else :size="13" :stroke-width="1.75" class="pointer-events-none" />
        </button>
      </template>
    </SidebarPanelHeader>

    <!-- 骨架屏:启动文档恢复 / 读盘中 -->
    <div v-if="showSkeleton" class="select-none px-3.5 py-1.5" role="status" aria-live="polite">
      <span class="sr-only">{{ t('sidebar.outline.loading') }}</span>
      <div class="animate-pulse space-y-0.5" aria-hidden="true">
        <div
          v-for="(row, i) in skeletonRows"
          :key="i"
          class="flex h-7.5 items-center"
          :style="{ paddingLeft: `${row.indent * 12}px` }"
        >
          <div class="h-2.5 rounded-full bg-gray-200 dark:bg-gray-700/60" :style="{ width: row.width }" />
        </div>
      </div>
    </div>

    <!-- 空态:文档无标题 -->
    <div
      v-else-if="isDocEmpty"
      class="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-gray-400 dark:text-gray-600"
    >
      <List :size="32" :stroke-width="1.2" />
      <span class="text-xs">{{ t('sidebar.outline.empty') }}</span>
    </div>

    <div v-else v-velo-scroll class="min-h-0 flex-1 overflow-y-auto pb-2">
      <div
        v-for="item in flatList"
        :key="item.key"
        :style="indentStyle(item.indent)"
        :class="[
          'group mx-2.5 flex h-7.5 cursor-pointer items-center gap-1 rounded-lg pr-2 text-[13px] transition-colors hover:bg-[var(--surface-hover)]',
          { 'outline-current-row': item.key === currentKey },
        ]"
        :title="item.displayText"
        @click="onItemClick(item)"
      >
        <!-- 展开/折叠箭头（与文件树一致：size-4 容器 + size-3 箭头） -->
        <span
          class="flex size-4 shrink-0 items-center justify-center"
          :class="{ 'cursor-pointer': item.hasChildren }"
          @click.stop="item.hasChildren && toggleExpand(item.key)"
        >
          <ChevronRight
            v-if="item.hasChildren"
            class="size-3 text-gray-400 transition-transform"
            :class="{ 'rotate-90': item.expanded }"
            :stroke-width="2.5"
          />
        </span>

        <!-- 标题文本 -->
        <span
          class="truncate"
          :class="item.key === currentKey
            ? 'font-bold'
            : 'text-[var(--chrome-text-primary)]'"
          :style="item.key === currentKey
            ? { color: 'var(--md-primary-color, #1F71D9)' }
            : undefined"
        >
          {{ item.displayText }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
:global(.outline-highlight) {
  animation: outline-flash 1.5s ease-out;
}
@keyframes outline-flash {
  0%  { background-color: var(--md-primary-color, #1F71D9); color: var(--color-white); border-radius: 4px; }
  100% { background-color: transparent; color: inherit; }
}
/* 当前标题行高亮背景 —— 用 global class 而非 inline style，
   使 hover:bg-[var(--surface-hover)] 的 :hover 伪类能覆盖（specificity 0,2,0 > 0,1,0） */
:global(.outline-current-row) {
  background-color: color-mix(in srgb, var(--md-primary-color, #1F71D9) 12%, transparent);
}
</style>
