// 全局快捷键注册与分发
//
// 两类 keydown listener:
//   1. onKeydown —— capture 阶段，屏蔽 WebView/浏览器内置热键，并按 shortcutsStore
//      当前生效键位分发全局动作（缩放 / 导航 / 文件 / 视图模式等）。
//   2. onFKey —— bubble 阶段，仅保留 F12 DevTools（非用户可配置调试键）。
//
// 录制期（shortcutsStore.isRecording === true）：
//   仍对浏览器热键调 preventDefault 防止 WebView 弹打印/保存/刷新框，
//   但不 stopPropagation、不分发应用动作，把按键完整交回设置页录制器。
//
// 注册时机:composable 的 onMounted(Vue FIFO,先于 App.vue onMounted 执行)。
// keydown 监听必须在启动期 await 链路(读盘、invoke、openPath)之前挂上 ——
// 否则用户在 await 期间按 Ctrl+F 浏览器自己的 find 会先开,handler 还没挂
// 就拦不住了。capture 阶段 + preventDefault 是另一道保险。

import { onMounted, onBeforeUnmount, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { useDocumentStore } from '@/stores/document'
import { useExportStore } from '@/stores/export'
import { useWorkspaceStore } from '@/stores/workspace'
import { useVersionHistoryStore } from '@/stores/versionHistory'
import { useShortcutsStore } from '@/stores/shortcuts'
import { zoomIn, zoomOut, zoomReset } from '@/composables/zoomCommands'
import { matchesShortcutEvent } from '@/utils/shortcuts'

interface GlobalActionEntry {
  id: string
  /** 是否在 FindReplace / 命令面板聚焦时依然响应（如缩放） */
  allowInOverlay?: boolean
  /** 返回 false 表示当前条件不满足（如无工作区）静默放行 */
  run: () => boolean | void
}

export function useGlobalKeybindings(opts: {
  tauri: boolean
  quickCommandOpen: Ref<boolean>
  quickCommandInitialQuery: Ref<string>
  createNewAppWindow: () => void
  openFind: () => void
  openReplace: () => void
  openWorkspaceSearch: () => void
  openWorkspaceReplace: () => void
  openCommandPalette: () => void
  openQuickOpen: () => void
  showSettingsPanel: () => void
  toggleFullscreen: () => void
  toggleFocusMode: () => void
  toggleTypewriterMode: () => void
}): void {
  const documentStore = useDocumentStore()
  const exportStore = useExportStore()
  const workspaceStore = useWorkspaceStore()
  const versionHistoryStore = useVersionHistoryStore()
  const shortcutsStore = useShortcutsStore()
  const { tauri } = opts

  const actions: GlobalActionEntry[] = [
    // Zoom: 任何焦点状态下都应生效，放在 overlay 检查之前
    { id: 'view.zoomIn', allowInOverlay: true, run: () => { zoomIn() } },
    { id: 'view.zoomOut', allowInOverlay: true, run: () => { zoomOut() } },
    { id: 'view.zoomReset', allowInOverlay: true, run: () => { zoomReset() } },

    // 文件与窗口
    { id: 'file.saveAs', run: () => { void documentStore.saveAs() } },
    { id: 'file.save', run: () => { void documentStore.save() } },
    {
      id: 'window.new',
      run: () => {
        if (!tauri) return false
        void opts.createNewAppWindow()
      },
    },
    { id: 'file.new', run: () => { documentStore.newDoc() } },
    { id: 'file.open', run: () => { void documentStore.open() } },
    { id: 'file.export', run: () => { void exportStore.openExportPanel() } },
    { id: 'settings.open', run: () => { opts.showSettingsPanel() } },

    // 导航与搜索
    {
      id: 'workspace.search',
      run: () => {
        if (!workspaceStore.activeRoot) return false
        opts.openWorkspaceSearch()
      },
    },
    { id: 'edit.find', run: () => { opts.openFind() } },
    {
      id: 'workspace.replace',
      run: () => {
        if (!workspaceStore.activeRoot) return false
        opts.openWorkspaceReplace()
      },
    },
    { id: 'edit.replace', run: () => { opts.openReplace() } },
    {
      id: 'app.commandPalette',
      run: () => {
        if (opts.quickCommandOpen.value && opts.quickCommandInitialQuery.value === '>') {
          opts.quickCommandOpen.value = false
        }
        else {
          opts.openCommandPalette()
        }
      },
    },
    {
      id: 'workspace.quickOpen',
      run: () => {
        if (!workspaceStore.activeRoot) return false
        if (opts.quickCommandOpen.value && opts.quickCommandInitialQuery.value === '') {
          opts.quickCommandOpen.value = false
        }
        else {
          opts.openQuickOpen()
        }
      },
    },

    // 视图与模式
    { id: 'editor.toggleSource', run: () => { documentStore.toggleSourceMode() } },
    {
      id: 'editor.readMode',
      run: () => {
        if (!versionHistoryStore.diffViewActive) {
          documentStore.readOnly = !documentStore.readOnly
        }
      },
    },
    {
      id: 'window.fullscreen',
      run: () => {
        if (!tauri) return false
        void opts.toggleFullscreen()
      },
    },
    { id: 'editor.focusMode', run: () => { opts.toggleFocusMode() } },
    { id: 'editor.typewriterMode', run: () => { opts.toggleTypewriterMode() } },
  ]

  function suppressWebViewHotkeys(e: KeyboardEvent): void {
    // 无 Ctrl/Cmd 修饰的 WebView 浏览器热键:
    // F1(帮助) / F3(查找下一个) / F5(刷新) / F7(Edge 光标浏览弹窗)
    if (e.key === 'F1' || e.key === 'F3' || e.key === 'F5' || e.key === 'F7') {
      e.preventDefault()
      return
    }
    // Alt+Left / Alt+Right: 阻止 WebView 浏览器前进/后退,但放行给表格列移动快捷键
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      return
    }
    if (!(e.ctrlKey || e.metaKey)) return
    const k = e.key.toLowerCase()
    // 无条件 preventDefault 屏蔽所有 WebView/浏览器内置组件快捷键(必须在 data-fr-panel
    // 检查之前,否则焦点在面板内或无工作区时会漏到 WebView2 弹下载/打印/保存网页/查看源码等)。
    if (
      k === 'f' || k === 'g' || k === 'r' || k === 'h'
      || k === 'j' || k === 'p' || k === 's' || k === 'o'
      || k === 'n' || k === 'd' || k === 'e' || k === 'l'
      || k === 'u' || k === 'w'
      || (e.shiftKey && (k === 'i' || k === 'b' || k === 't' || k === 'm' || k === 'delete'))
    ) {
      e.preventDefault()
    }
  }

  function onKeydown(e: KeyboardEvent) {
    suppressWebViewHotkeys(e)

    // 快捷键录制期：仅屏蔽 WebView 浏览器默认行为，不吞事件，交给录制器采集
    if (shortcutsStore.isRecording) return

    const target = e.target as HTMLElement | null
    const inOverlay = !!target?.closest('[data-fr-panel], [data-quick-command-panel]')

    for (const action of actions) {
      if (inOverlay && !action.allowInOverlay) continue
      const keys = shortcutsStore.getBindings(action.id)
      if (!keys.some(spec => matchesShortcutEvent(e, spec))) continue
      const res = action.run()
      if (res === false) return
      e.preventDefault()
      e.stopPropagation()
      return
    }

    // 未命中任何用户快捷键时，拦截浏览器刷新 / find-next / 下载弹窗冒泡
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !inOverlay) {
      const k = e.key.toLowerCase()
      if ((k === 'r' && !e.shiftKey) || k === 'g' || k === 'j') {
        e.stopPropagation()
      }
    }
  }

  // F12 打开 WebView DevTools —— Cargo.toml 开了 `devtools` feature,release 包也能用。
  function onFKey(e: KeyboardEvent) {
    if (shortcutsStore.isRecording) return
    if (e.key === 'F12' && tauri) {
      e.preventDefault()
      void invoke('open_devtools').catch(() => { /* dev 环境无此 command,忽略 */ })
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', onKeydown, { capture: true })
    window.addEventListener('keydown', onFKey)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown, { capture: true })
    window.removeEventListener('keydown', onFKey)
  })
}
