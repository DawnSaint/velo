// 宽块级内容横向滚动体验统一插件：
// 1. 统一浮动横向滚动条 + 视口吸底（覆盖表格 .tableWrapper、代码块 / Front Matter <pre>）；
// 2. Shift + 滚轮原地横向滚动；
// 3. 左键拖选边缘持续自动横滚（修复 PM 接管拖选后无法向右/向左滑选问题）。

import { Plugin, PluginKey } from 'prosemirror-state'
import { HScrollOverlay } from './blockHorizontalScroll/hScrollOverlay'
import { attachShiftWheelScroll } from './blockHorizontalScroll/shiftWheelScroll'
import { attachDragAutoScroll } from './blockHorizontalScroll/dragAutoScroll'

const blockHorizontalScrollKey = new PluginKey('blockHorizontalScroll')

export const blockHorizontalScrollPlugin = new Plugin({
  key: blockHorizontalScrollKey,
  view(editorView) {
    editorView.dom.classList.add('velo-hscroll-managed')
    const overlay = new HScrollOverlay(editorView)
    const detachShiftWheel = attachShiftWheelScroll(editorView.dom)
    const detachDragAutoScroll = attachDragAutoScroll(editorView)

    return {
      update() {
        overlay.scheduleSync()
      },
      destroy() {
        detachDragAutoScroll()
        detachShiftWheel()
        overlay.destroy()
        editorView.dom.classList.remove('velo-hscroll-managed')
      },
    }
  },
})
