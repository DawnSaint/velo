// 全局快捷键注册与分发
//
// 两类 keydown listener:
//   1. onKeydown —— Ctrl/Cmd 组合键(S/F/H/N/O/E/P/R/` 等),capture 阶段
//      + preventDefault 压过浏览器内置 find-in-page / 刷新。
//   2. onFKey —— F11 全屏 / F8 专注 / F9 打字机 / F12 DevTools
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
import { zoomIn, zoomOut, zoomReset } from '@/composables/zoomCommands'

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
  const { tauri } = opts

  // 全局 Ctrl/Cmd+S / Ctrl/Cmd+F / Ctrl/Cmd+H 等
  //
  // 必须 capture 阶段 + preventDefault 才能压过浏览器/WebView 内置快捷键
  // (find-in-page / 下载弹窗 / 打印 / 查看源码 / 刷新 / 历史记录等)。
  // 注意:仅需屏蔽 WebView 默认行为但要放行给编辑器的键(如 Ctrl+U 下划线、
  // Ctrl+Shift+I 插入图片、Alt+Left/Right 表格移列)只调 preventDefault(),
  // 不调 stopPropagation()。
  function onKeydown(e: KeyboardEvent) {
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
    // —— Zoom(v0.7.12):走全局 keydown 而非 ProseMirror keymap,
    //    编辑器未 focus 时也能生效。用 e.code 判断物理键位,
    //    不受键盘布局影响(US: Shift+= → +;其他布局可能不同)。
    //    放在 data-fr-panel 检查之前 —— zoom 在任何焦点状态下都应生效。
    if (e.shiftKey && !e.altKey && (e.code === 'Equal' || k === '+' || k === '=')) {
      e.preventDefault()
      e.stopPropagation()
      zoomIn()
      return
    }
    if (e.shiftKey && !e.altKey && (e.code === 'Minus' || k === '_' || k === '-')) {
      e.preventDefault()
      e.stopPropagation()
      zoomOut()
      return
    }
    if (e.shiftKey && !e.altKey && (e.code === 'Digit0' || k === ')' || k === '0')) {
      e.preventDefault()
      e.stopPropagation()
      zoomReset()
      return
    }
    const target = e.target as HTMLElement | null
    // 焦点在 FindReplace / 命令面板里 → 让面板自己处理(避免双触发)。
    // WorkspaceSearchPanel 不挂这条:它的输入框只接 ArrowUp/Down/Enter/Esc,
    // 不抢 Ctrl+F / Ctrl+Shift+F 等全局快捷键 —— 焦点在搜索框内仍允许触发
    // 文档级查找、再次激活搜索等动作。
    if (target?.closest('[data-fr-panel], [data-quick-command-panel]')) return
    // 带 Alt 的组合键(如 Ctrl+Alt+H 高亮 / Ctrl+Alt+. 上标 / Ctrl+Alt+, 下标)放行给编辑器
    if (e.altKey) return
    if (k === 's' && e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      void documentStore.saveAs()
    }
    else if (k === 's') {
      e.preventDefault()
      e.stopPropagation()
      void documentStore.save()
    }
    else if (k === 'n' && e.shiftKey) {
      if (!tauri) return
      e.preventDefault()
      e.stopPropagation()
      void opts.createNewAppWindow()
    }
    else if (k === 'n') {
      e.preventDefault()
      e.stopPropagation()
      documentStore.newDoc()
    }
    else if (k === 'o') {
      e.preventDefault()
      e.stopPropagation()
      void documentStore.open()
    }
    else if (k === 'f' && e.shiftKey) {
      // Ctrl+Shift+F 工作区全文搜索(v0.5.2,v0.6.x 改为侧栏 tab):无工作区静默。
      // 不 toggle —— 已在 search tab 时也不关闭;有选区时把内容塞进搜索框。
      if (!workspaceStore.activeRoot) return
      e.preventDefault()
      e.stopPropagation()
      opts.openWorkspaceSearch()
    }
    else if (k === 'f') {
      e.preventDefault()
      e.stopPropagation()
      opts.openFind()
    }
    else if (k === 'h' && e.shiftKey) {
      // Ctrl+Shift+H 全工作区替换:无工作区静默,打开侧栏搜索 tab 并展开替换行
      if (!workspaceStore.activeRoot) return
      e.preventDefault()
      e.stopPropagation()
      opts.openWorkspaceReplace()
    }
    else if (k === 'h') {
      e.preventDefault()
      e.stopPropagation()
      opts.openReplace()
    }
    else if (k === '`') {
      e.preventDefault()
      e.stopPropagation()
      documentStore.toggleSourceMode()
    }
    else if (k === ',' && !e.shiftKey) {
      // Ctrl/Cmd+, 打开设置页(VSCode 风格)
      e.preventDefault()
      e.stopPropagation()
      opts.showSettingsPanel()
    }
    else if (k === 'e' && e.shiftKey) {
      // 导出(Ctrl/Cmd+Shift+E):走原生 saveDialog 多 filter(HTML / PDF)
      e.preventDefault()
      e.stopPropagation()
      void exportStore.openExportPanel()
    }
    else if (k === 'p' && e.shiftKey) {
      // Ctrl+Shift+P 命令模式(v0.6.2):已开在同模式 → 关,否则切到 '>' 命令模式
      e.preventDefault()
      e.stopPropagation()
      if (opts.quickCommandOpen.value && opts.quickCommandInitialQuery.value === '>') opts.quickCommandOpen.value = false
      else opts.openCommandPalette()
    }
    else if (k === 'p' && !e.shiftKey) {
      // Ctrl+P 查找文件(v0.6.2):无工作区静默;已开在同模式 → 关,否则切到 '' 文件模式
      if (!workspaceStore.activeRoot) return
      e.preventDefault()
      e.stopPropagation()
      if (opts.quickCommandOpen.value && opts.quickCommandInitialQuery.value === '') opts.quickCommandOpen.value = false
      else opts.openQuickOpen()
    }
    else if (k === 'r' && e.shiftKey) {
      // 阅读模式 toggle(Ctrl/Cmd+Shift+R):复用 Ctrl+Shift+R 这个本属浏览器硬刷新
      // 的快捷键 —— 应用层 capture 阶段 preventDefault 让 webview 永远拿不到刷新信号。
      // 与上方 Ctrl+R / F5 拦截配合,桌面 markdown editor 下不存在"误刷新丢未保存"的路径。
      // diff 视图激活时为只读,不允许切换。
      e.preventDefault()
      e.stopPropagation()
      if (!versionHistoryStore.diffViewActive) {
        documentStore.readOnly = !documentStore.readOnly
      }
    }
    else if (k === 'r' && !e.shiftKey) {
      // Ctrl/Cmd+R: suppress browser reload (preventDefault 已在上方无条件调用,
      // 此处 stopPropagation 防止冒泡到其他可能触发刷新的 handler)
      e.stopPropagation()
    }
    else if (k === 'g' || k === 'j') {
      // Ctrl/Cmd+G(find-next/prev)、Ctrl/Cmd+J(WebView 下载弹窗):
      // preventDefault 已在上方无条件调用,此处 stopPropagation 收尾
      e.stopPropagation()
    }
  }

  // F11 切全屏 + F12 打开 WebView DevTools —— Cargo.toml 开了 `devtools` feature,release 包也能用。
  // tauri command `open_devtools` 在 src-tauri/src/lib.rs 注册。dev 环境 Vite/浏览器
  // 自带 F12,这里 invoke 会失败,catch 掉就行。
  function onFKey(e: KeyboardEvent) {
    if (e.key === 'F11' && tauri) {
      e.preventDefault()
      void opts.toggleFullscreen()
      return
    }
    if (e.key === 'F8') {
      e.preventDefault()
      opts.toggleFocusMode()
      return
    }
    if (e.key === 'F9') {
      e.preventDefault()
      opts.toggleTypewriterMode()
      return
    }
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
