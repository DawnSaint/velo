import { ref, shallowRef } from 'vue'
import type { EditorView } from 'prosemirror-view'
import { useDocumentStore } from '@/stores/document'
import { resolveImageAssetAbsPath } from '@/utils/imagePath'
import { readClipboardText, writeClipboardText } from '@/utils/clipboard'
import { schema as veloSchema } from '../editor/schema'
import { hasTableEditorView, runTableCommand, runSetCellAlignment } from '../editor/tableEditor'
import {
  insertTable,
  cmdAddRowAfter,
  cmdAddRowBefore,
  cmdDeleteRow,
  cmdAddColumnAfter,
  cmdAddColumnBefore,
  cmdDeleteColumn,
  cmdDeleteTable,
  cmdMoveRow,
  cmdMoveColumn,
  cmdResetTableColumnWidths,
} from '../editor/shortcuts/commands/tableCommands'
import { hasManualColumnWidths } from '../editor/tableAutoWidth'
import { flushMarkSourceEdit } from '../plugins/markSourceEdit'
import type { MermaidContextTarget } from '../plugins/mermaidContextMenu'
import { runMermaidMenuAction, type MermaidMenuAction } from '../nodes/mermaidContextActions'
import { isLocalImageSrc, type ImageContextTarget } from '../plugins/imageContextMenu'
import { runImageMenuAction, type ImageMenuAction } from '../nodes/imageContextActions'
import type { EditorContextTarget } from '../plugins/editorContextMenu'
import type { EditorMenuAction } from '../EditorContextMenu.vue'
import {
  createSlashCommandPlugin,
  commitSlashCommandItem,
  dismissSlashCommand,
  setSlashHighlightIndex,
  INACTIVE_SLASH_SNAPSHOT,
  type SlashCommandSnapshot,
} from '../plugins/slashCommand'
import type { SlashCommandItem } from '../plugins/slashCommands'

export const addRowAfter = (anchorPos?: number) => cmdAddRowAfter(veloSchema, anchorPos)
export const addRowBefore = (anchorPos?: number) => cmdAddRowBefore(veloSchema, anchorPos)
const deleteRow = (anchorPos?: number) => cmdDeleteRow(veloSchema, anchorPos)
export const addColumnAfter = (anchorPos?: number) => cmdAddColumnAfter(veloSchema, anchorPos)
export const addColumnBefore = (anchorPos?: number) => cmdAddColumnBefore(veloSchema, anchorPos)
const deleteColumn = (anchorPos?: number) => cmdDeleteColumn(veloSchema, anchorPos)
const deleteTable = (anchorPos?: number) => cmdDeleteTable(veloSchema, anchorPos)
const moveRowUp = () => cmdMoveRow(-1)
const moveRowDown = () => cmdMoveRow(1)
const moveColLeft = () => cmdMoveColumn(-1)
const moveColRight = () => cmdMoveColumn(1)

export function useEditorMenus(getView: () => EditorView | null, focusEditor: () => void) {
  const showTableMenu = ref(false)
  const tableMenuX = ref(0)
  const tableMenuY = ref(0)
  const tableMenuAnchorPos = ref<number | null>(null)
  const tableMenuInHeader = ref(false)
  const tableMenuIsCellSelection = ref(false)
  const tableMenuHideMoveRow = ref(false)
  const tableMenuHideMoveColumn = ref(false)
  const tableMenuHasManualWidths = ref(false)

  function onTableMenuAction(action: string) {
    if (!hasTableEditorView()) return
    const flushMap = (() => {
      const v = getView()
      return v ? flushMarkSourceEdit(v) : null
    })()
    let anchor: number | undefined = tableMenuAnchorPos.value ?? undefined
    if (anchor != null && flushMap) anchor = flushMap.map(anchor)
    switch (action) {
      case 'add-row-after': runTableCommand(addRowAfter(anchor)); break
      case 'add-row-before': runTableCommand(addRowBefore(anchor)); break
      case 'move-row-up': runTableCommand(moveRowUp()); break
      case 'move-row-down': runTableCommand(moveRowDown()); break
      case 'delete-row': runTableCommand(deleteRow(anchor)); break
      case 'add-column-left': runTableCommand(addColumnBefore(anchor)); break
      case 'add-column-right': runTableCommand(addColumnAfter(anchor)); break
      case 'move-column-left': runTableCommand(moveColLeft()); break
      case 'move-column-right': runTableCommand(moveColRight()); break
      case 'delete-column': runTableCommand(deleteColumn(anchor)); break
      case 'align-left': runSetCellAlignment('left', anchor); break
      case 'align-center': runSetCellAlignment('center', anchor); break
      case 'align-right': runSetCellAlignment('right', anchor); break
      case 'reset-column-widths': runTableCommand(cmdResetTableColumnWidths(anchor)); break
      case 'delete-table': runTableCommand(deleteTable(anchor)); break
    }
  }

  function computeTableMenuHideMoveColumn(anchorPos: number): boolean {
    const view = getView()
    if (!view) return true
    const $from = view.state.doc.resolve(anchorPos)
    for (let d = $from.depth; d > 0; d--) {
      const n = $from.node(d)
      if (n.type.name === 'table') {
        return n.child(0).childCount <= 1
      }
    }
    return true
  }

  function computeTableMenuHasManualWidths(anchorPos: number): boolean {
    const view = getView()
    if (!view) return false
    const $from = view.state.doc.resolve(anchorPos)
    for (let d = $from.depth; d > 0; d--) {
      const n = $from.node(d)
      if (n.type.name === 'table') {
        return hasManualColumnWidths(n)
      }
    }
    return false
  }

  const showMermaidMenu = ref(false)
  const mermaidMenuCtx = shallowRef<MermaidContextTarget | null>(null)

  function onMermaidContextMenu(target: MermaidContextTarget) {
    closeAllEditorMenus()
    mermaidMenuCtx.value = target
    showMermaidMenu.value = true
  }

  function onMermaidMenuAction(action: MermaidMenuAction) {
    const ctx = mermaidMenuCtx.value
    if (!ctx) return
    void runMermaidMenuAction(getView(), ctx, action)
  }

  const showImageMenu = ref(false)
  const imageMenuCtx = shallowRef<ImageContextTarget | null>(null)

  function resolveImageAbsPath(src: string): string | null {
    if (!isLocalImageSrc(src)) return null
    const docPath = useDocumentStore().currentFilePath
    if (!docPath) return src
    return resolveImageAssetAbsPath(src, docPath)
  }

  function onImageContextMenu(target: ImageContextTarget) {
    closeAllEditorMenus()
    imageMenuCtx.value = target
    showImageMenu.value = true
  }

  function onImageMenuAction(action: ImageMenuAction) {
    const ctx = imageMenuCtx.value
    if (!ctx) return
    void runImageMenuAction(getView(), ctx, action, useDocumentStore().currentFilePath)
  }

  const showEditorMenu = ref(false)
  const editorMenuCtx = shallowRef<EditorContextTarget | null>(null)
  const showTablePicker = ref(false)
  const tablePickerX = ref(0)
  const tablePickerY = ref(0)
  const slashState = shallowRef<SlashCommandSnapshot>(INACTIVE_SLASH_SNAPSHOT)

  function onSlashSelect(item: SlashCommandItem) {
    const view = getView()
    if (!view || view.isDestroyed) return
    commitSlashCommandItem(view, item)
  }

  function onSlashHover(index: number) {
    const view = getView()
    if (!view || view.isDestroyed) return
    setSlashHighlightIndex(view, index)
  }

  const slashCommandPlugin = createSlashCommandPlugin({
    onStateChange: (snapshot) => {
      if (snapshot.active) {
        showTableMenu.value = false
        showMermaidMenu.value = false
        showImageMenu.value = false
        showEditorMenu.value = false
        showTablePicker.value = false
      }
      slashState.value = snapshot
    },
  })

  function closeAllEditorMenus() {
    showTableMenu.value = false
    showMermaidMenu.value = false
    showImageMenu.value = false
    showEditorMenu.value = false
    showTablePicker.value = false
    if (slashState.value.active) {
      const view = getView()
      if (view && !view.isDestroyed) dismissSlashCommand(view)
    }
  }

  function openTableSizePickerAtCursor(view: EditorView) {
    closeAllEditorMenus()
    try {
      const coords = view.coordsAtPos(view.state.selection.head)
      tablePickerX.value = coords.left
      tablePickerY.value = coords.bottom + 4
    } catch {
      const rect = view.dom.getBoundingClientRect()
      tablePickerX.value = rect.left + 24
      tablePickerY.value = rect.top + 24
    }
    showTablePicker.value = true
  }

  function onInsertTableWithSize(rows: number, cols: number) {
    closeAllEditorMenus()
    if (!hasTableEditorView()) return
    const v = getView()
    if (v) flushMarkSourceEdit(v)
    runTableCommand(insertTable(veloSchema, rows, cols))
  }

  function onCloseTablePicker() {
    showTablePicker.value = false
    focusEditor()
  }

  function onEditorContextMenu(target: EditorContextTarget) {
    closeAllEditorMenus()
    editorMenuCtx.value = target
    showEditorMenu.value = true
  }

  function onEditorMenuAction(action: EditorMenuAction) {
    const view = getView()
    if (!view || view.isDestroyed) return
    const { from, to, empty } = view.state.selection
    if (action === 'copy') {
      if (empty) return
      view.focus()
      if (!document.execCommand('copy')) {
        void writeClipboardText(view.state.doc.textBetween(from, to, '\n', '\n'))
      }
      return
    }
    if (action === 'cut') {
      if (!view.editable || empty) return
      view.focus()
      if (!document.execCommand('cut')) {
        const selected = view.state.doc.textBetween(from, to, '\n', '\n')
        void writeClipboardText(selected)
        view.dispatch(view.state.tr.deleteSelection())
      }
      return
    }
    if (action === 'paste') {
      if (!view.editable) return
      void readClipboardText().then((text) => {
        if (!text || view.isDestroyed || !view.editable) return
        view.focus()
        view.pasteText(text)
      })
    }
  }

  return {
    showTableMenu,
    tableMenuX,
    tableMenuY,
    tableMenuAnchorPos,
    tableMenuInHeader,
    tableMenuIsCellSelection,
    tableMenuHideMoveRow,
    tableMenuHideMoveColumn,
    tableMenuHasManualWidths,
    onTableMenuAction,
    computeTableMenuHideMoveColumn,
    computeTableMenuHasManualWidths,
    showMermaidMenu,
    mermaidMenuCtx,
    onMermaidContextMenu,
    onMermaidMenuAction,
    showImageMenu,
    imageMenuCtx,
    resolveImageAbsPath,
    onImageContextMenu,
    onImageMenuAction,
    showEditorMenu,
    editorMenuCtx,
    showTablePicker,
    tablePickerX,
    tablePickerY,
    slashState,
    slashCommandPlugin,
    onSlashSelect,
    onSlashHover,
    closeAllEditorMenus,
    openTableSizePickerAtCursor,
    onInsertTableWithSize,
    onCloseTablePicker,
    onEditorContextMenu,
    onEditorMenuAction,
  }
}
