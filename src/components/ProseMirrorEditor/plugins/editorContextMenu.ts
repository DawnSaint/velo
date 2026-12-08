// 编辑器常规正文右键菜单 plugin —— 兜底接管未命中 mermaid / image / table 的右键事件。
//
// 顺序约定（plugins/order.ts）：必须排在 mermaidContextMenu / imageContextMenu /
// tableContextMenu 之后，借助 ProseMirror someProp 短路机制，仅当三类专属菜单均未命中时才进入。
//
// 选区处理：
// - 右键落在当前非空选区内 → 保留选区（支持直接复制 / 剪切）
// - 否则若能由点击坐标解析出文档位置 → 将光标移至点击处（支持“在哪右键就在哪插表”）

import { Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import { canInsertTable } from '../editor/shortcuts/commands/tableCommands'

export interface EditorContextTarget {
  x: number
  y: number
  editable: boolean
  hasSelection: boolean
  canInsertTable: boolean
}

export interface EditorContextMenuOptions {
  onEditorContextMenu: (target: EditorContextTarget) => void
}

const editorContextMenuKey = new PluginKey('editorContextMenu')

export function createEditorContextMenuPlugin(opts: EditorContextMenuOptions): Plugin {
  return new Plugin({
    key: editorContextMenuKey,
    props: {
      handleDOMEvents: {
        contextmenu(view, event) {
          const { target } = event
          if (!(target instanceof Node)) return false

          // 放行内嵌表单控件（如代码块语言输入框等）自身的右键菜单
          if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
            return false
          }

          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY })
          const sel = view.state.selection
          const clickInsideSelection =
            !sel.empty
            && coords != null
            && coords.pos >= sel.from
            && coords.pos <= sel.to

          if (!clickInsideSelection && coords != null) {
            try {
              const $pos = view.state.doc.resolve(coords.pos)
              view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))
            }
            catch { /* 坐标落到异常边界时保持原选区 */ }
          }

          event.preventDefault()
          event.stopPropagation()

          opts.onEditorContextMenu({
            x: event.clientX,
            y: event.clientY,
            editable: view.editable,
            hasSelection: !view.state.selection.empty,
            canInsertTable: view.editable && canInsertTable(view.state),
          })
          return true
        },
      },
    },
  })
}
