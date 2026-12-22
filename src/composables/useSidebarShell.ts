import { ref, computed, watch, onBeforeUnmount, type Ref } from 'vue'
import { useEditorStore } from '@/stores/editor'
import { useDocumentStore } from '@/stores/document'
import { useWorkspaceStore, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX } from '@/stores/workspace'
import type { SidebarTab } from '@/stores/persistence'
import { useResizeSplitter } from '@/composables/useResizeSplitter'
import { writeShellLayoutMirror } from '@/utils/themeBoot'

export type LeftPanelView = 'sidebar' | null

const AUTO_COLLAPSE_BELOW = SIDEBAR_WIDTH_MIN + 360
const DRAG_COLLAPSE_BELOW = 80
const SIDEBAR_DRAG_SNAP_MS = 220

export function useSidebarShell(sidebarTransitionsReady: Ref<boolean>) {
  const store = useEditorStore()
  const documentStore = useDocumentStore()
  const workspaceStore = useWorkspaceStore()

  const leftPanelView = ref<LeftPanelView>(store.sidebarOpen ? 'sidebar' : null)
  const isZen = computed(() => store.shellLayout === 'zen')
  const zenEdgePeek = ref(false)
  const zenEdgeStripRef = ref<HTMLElement | null>(null)
  const sidebarAsideRef = ref<HTMLElement | null>(null)
  const sidebarVisible = computed(
    () => leftPanelView.value === 'sidebar' || (isZen.value && zenEdgePeek.value),
  )

  watch(leftPanelView, (view) => {
    store.setSidebarOpen(view === 'sidebar')
  })
  watch(() => store.sidebarOpen, (open) => {
    const next: LeftPanelView = open ? 'sidebar' : null
    if (leftPanelView.value !== next) leftPanelView.value = next
  })

  let zenPeekEnterTimer: ReturnType<typeof setTimeout> | null = null
  let zenPeekLeaveTimer: ReturnType<typeof setTimeout> | null = null

  function clearZenPeekTimers() {
    if (zenPeekEnterTimer) {
      clearTimeout(zenPeekEnterTimer)
      zenPeekEnterTimer = null
    }
    if (zenPeekLeaveTimer) {
      clearTimeout(zenPeekLeaveTimer)
      zenPeekLeaveTimer = null
    }
  }

  function isSidebarInteractionLocked(): boolean {
    return document.querySelector('[data-inline-row], [role="menu"]') !== null
  }

  const dragCollapseRestoreView = ref<LeftPanelView | null>(null)
  const sidebarDragSnapping = ref(false)
  let dragSnapTimer: ReturnType<typeof setTimeout> | null = null

  function clearDragSnapTimer() {
    if (dragSnapTimer) {
      clearTimeout(dragSnapTimer)
      dragSnapTimer = null
    }
  }

  function triggerDragSnap() {
    sidebarDragSnapping.value = true
    clearDragSnapTimer()
    dragSnapTimer = setTimeout(() => {
      sidebarDragSnapping.value = false
      dragSnapTimer = null
    }, SIDEBAR_DRAG_SNAP_MS)
  }

  const sidebarWidthRef = ref<number>(workspaceStore.sidebarWidth)
  const sidebarSplitter = useResizeSplitter({
    width: sidebarWidthRef,
    min: 0,
    max: SIDEBAR_WIDTH_MAX,
    onCommit: (n) => {
      if (n < DRAG_COLLAPSE_BELOW) return
      workspaceStore.setSidebarWidth(Math.max(n, SIDEBAR_WIDTH_MIN))
    },
    collapseBelow: AUTO_COLLAPSE_BELOW,
    onCollapse: () => {
      leftPanelView.value = null
      zenEdgePeek.value = false
    },
    dragCollapseBelow: DRAG_COLLAPSE_BELOW,
    onDragCollapse: () => {
      triggerDragSnap()
      dragCollapseRestoreView.value = leftPanelView.value
      leftPanelView.value = null
      zenEdgePeek.value = false
      clearZenPeekTimers()
    },
    onDragReopen: () => {
      if (dragCollapseRestoreView.value) {
        triggerDragSnap()
        leftPanelView.value = dragCollapseRestoreView.value
      }
    },
  })

  function onZenEdgeEnter() {
    if (!isZen.value || leftPanelView.value === 'sidebar' || sidebarSplitter.isDragging.value) return
    if (zenPeekLeaveTimer) {
      clearTimeout(zenPeekLeaveTimer)
      zenPeekLeaveTimer = null
    }
    if (zenEdgePeek.value || zenPeekEnterTimer) return
    zenPeekEnterTimer = setTimeout(() => {
      zenPeekEnterTimer = null
      if (isZen.value && leftPanelView.value === null && !sidebarSplitter.isDragging.value) {
        zenEdgePeek.value = true
      }
    }, 180)
  }

  function onZenEdgeLeave() {
    if (zenPeekEnterTimer) {
      clearTimeout(zenPeekEnterTimer)
      zenPeekEnterTimer = null
    }
    if (zenEdgePeek.value) {
      onSidebarMouseLeave()
    }
  }

  function onSidebarMouseEnter() {
    if (zenPeekLeaveTimer) {
      clearTimeout(zenPeekLeaveTimer)
      zenPeekLeaveTimer = null
    }
  }

  function onSidebarMouseLeave() {
    if (!isZen.value || !zenEdgePeek.value || leftPanelView.value === 'sidebar') return
    if (zenPeekLeaveTimer) clearTimeout(zenPeekLeaveTimer)
    zenPeekLeaveTimer = setTimeout(() => {
      zenPeekLeaveTimer = null
      if (
        isSidebarInteractionLocked()
        || sidebarSplitter.isDragging.value
        || zenEdgeStripRef.value?.matches(':hover')
        || sidebarAsideRef.value?.matches(':hover')
      ) return
      zenEdgePeek.value = false
    }, 220)
  }

  function dismissZenEdgePeek() {
    if (!zenEdgePeek.value) return
    zenEdgePeek.value = false
    clearZenPeekTimers()
  }

  const sidebarRendered = ref(sidebarVisible.value)
  let sidebarUnmountTimer: ReturnType<typeof setTimeout> | null = null
  watch(sidebarVisible, (visible) => {
    if (sidebarUnmountTimer) {
      clearTimeout(sidebarUnmountTimer)
      sidebarUnmountTimer = null
    }
    if (visible) {
      sidebarRendered.value = true
    } else {
      sidebarUnmountTimer = setTimeout(() => {
        sidebarUnmountTimer = null
        if (!sidebarVisible.value) sidebarRendered.value = false
      }, 200)
    }
  })

  const layoutSwitching = ref(false)
  let layoutSwitchRaf1: number | null = null
  let layoutSwitchRaf2: number | null = null

  function clearLayoutSwitchRafs() {
    if (layoutSwitchRaf1 !== null) {
      cancelAnimationFrame(layoutSwitchRaf1)
      layoutSwitchRaf1 = null
    }
    if (layoutSwitchRaf2 !== null) {
      cancelAnimationFrame(layoutSwitchRaf2)
      layoutSwitchRaf2 = null
    }
  }

  const sidebarSnapActive = computed(
    () => sidebarTransitionsReady.value
      && !layoutSwitching.value
      && (!sidebarSplitter.isDragging.value || sidebarDragSnapping.value),
  )

  watch(() => workspaceStore.sidebarWidth, (n) => {
    sidebarWidthRef.value = n
  })

  watch(() => sidebarSplitter.isDragging.value, (dragging, was) => {
    if (dragging !== was) dragCollapseRestoreView.value = null
    if (dragging) {
      clearDragSnapTimer()
      sidebarDragSnapping.value = false
    }
    if (dragging && (!isZen.value || leftPanelView.value === 'sidebar')) {
      const editorEl = document.querySelector('.velo-editor')
      if (editorEl) {
        const w = (editorEl as HTMLElement).getBoundingClientRect().width
        document.body.style.setProperty('--velo-drag-editor-width', `${w}px`)
        document.body.classList.add('velo-dragging-sidebar')
      }
    } else {
      document.body.classList.remove('velo-dragging-sidebar')
      document.body.style.removeProperty('--velo-drag-editor-width')
    }
  })

  function onSplitterMouseDown(e: MouseEvent) {
    if (zenEdgePeek.value) {
      leftPanelView.value = 'sidebar'
      zenEdgePeek.value = false
      clearZenPeekTimers()
    }
    sidebarWidthRef.value = workspaceStore.sidebarWidth
    sidebarSplitter.startDrag(e)
  }

  function onSplitterDoubleClick() {
    leftPanelView.value = null
    zenEdgePeek.value = false
    clearZenPeekTimers()
  }

  const displaySidebarWidth = computed(() => {
    if (isZen.value) return Math.max(sidebarWidthRef.value, SIDEBAR_WIDTH_MIN)
    if (!leftPanelView.value) return 0
    return Math.max(sidebarWidthRef.value, SIDEBAR_WIDTH_MIN)
  })
  const sidebarInnerWidth = computed(() => Math.max(sidebarWidthRef.value, SIDEBAR_WIDTH_MIN))
  const zenPinnedSidebar = computed(() => isZen.value && leftPanelView.value === 'sidebar')

  watch(
    () => store.shellLayout,
    (layout, prevLayout) => {
      if (prevLayout !== undefined && prevLayout !== layout) {
        layoutSwitching.value = true
        clearLayoutSwitchRafs()
        layoutSwitchRaf1 = requestAnimationFrame(() => {
          layoutSwitchRaf1 = null
          layoutSwitchRaf2 = requestAnimationFrame(() => {
            layoutSwitchRaf2 = null
            layoutSwitching.value = false
          })
        })
      }
      writeShellLayoutMirror(layout)
      document.documentElement.dataset.layout = layout
      clearZenPeekTimers()
      zenEdgePeek.value = false
      if (layout === 'zen') {
        documentStore.pruneCleanInactiveTabs()
      }
    },
    { immediate: true, flush: 'sync' },
  )

  function showSidebarTab(tab: SidebarTab) {
    workspaceStore.setSidebarTab(tab)
    clearZenPeekTimers()
    zenEdgePeek.value = false
    leftPanelView.value = 'sidebar'
  }

  function toggleSidebar() {
    clearZenPeekTimers()
    if (leftPanelView.value === 'sidebar') {
      leftPanelView.value = null
      zenEdgePeek.value = false
    } else {
      zenEdgePeek.value = false
      leftPanelView.value = 'sidebar'
    }
  }

  function onWorkspaceSearchClose() {
    clearZenPeekTimers()
    zenEdgePeek.value = false
    leftPanelView.value = null
  }

  onBeforeUnmount(() => {
    if (sidebarUnmountTimer) {
      clearTimeout(sidebarUnmountTimer)
      sidebarUnmountTimer = null
    }
    clearZenPeekTimers()
    clearDragSnapTimer()
    clearLayoutSwitchRafs()
  })

  return {
    leftPanelView,
    isZen,
    zenEdgePeek,
    zenEdgeStripRef,
    sidebarAsideRef,
    sidebarVisible,
    sidebarRendered,
    sidebarSplitter,
    sidebarSnapActive,
    displaySidebarWidth,
    sidebarInnerWidth,
    zenPinnedSidebar,
    clearZenPeekTimers,
    onZenEdgeEnter,
    onZenEdgeLeave,
    onSidebarMouseEnter,
    onSidebarMouseLeave,
    dismissZenEdgePeek,
    onSplitterMouseDown,
    onSplitterDoubleClick,
    showSidebarTab,
    toggleSidebar,
    onWorkspaceSearchClose,
  }
}
