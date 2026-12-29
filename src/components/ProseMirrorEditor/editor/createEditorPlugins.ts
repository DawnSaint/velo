import { Plugin, PluginKey } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { inputRules, ellipsis } from 'prosemirror-inputrules'
import { keymap } from 'prosemirror-keymap'
import { history, undo, redo } from 'prosemirror-history'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { tableEditing } from 'prosemirror-tables'
import { liftListItem, splitListItem } from 'prosemirror-schema-list'
import { baseKeymap, chainCommands, liftEmptyBlock, selectAll, splitBlock } from 'prosemirror-commands'
import type { Ref } from 'vue'
import { schema } from './schema'
import { createImageNodeView } from './imageNodeView'
import { createHrNodeView } from '../nodes/HrNodeView'
import { createEmojiNodeView } from '../nodes/EmojiNodeView'
import { frontmatterNodeViewPlugin } from '../nodes/FrontmatterNodeView'
import { mathEditPlugin } from '../nodes/MathNodeViews'
import { mermaidDecoration } from '../nodes/MermaidDecoration'
import { taskListPlugin } from '../nodes/TaskListNodeView'
import { footnoteEditPlugin } from '../nodes/FootnoteNodeViews'
import { tocDecoration } from '../nodes/TocDecoration'
import { createHtmlNodeViewPlugin } from '../nodes/HtmlNodeView'
import { codeHighlightPlugin } from '../nodes/CodeHighlightWidget'
import { codeLineNumberPlugin } from '../nodes/CodeLineNumberWidget'
import { codeWrapPlugin } from '../nodes/CodeWrapPlugin'
import { foldDecoration, foldDeleteCommand, foldEnterCommand } from '../nodes/FoldDecoration'
import { viewportPlugin } from '../nodes/viewportPlugin'
import { findHighlight } from '../findreplace/findHighlight'
import { imageKeymapPlugin } from '../image/imageKeymap'
import { imageUploadPlugin } from '../image/imageUploadPlugin'
import { createImageEditPlugin, imageEditEscapeKeymap } from '../image/imageEditPlugin'
import { hasTableEditorView, runTableCommand } from './tableEditor'
import { cmdTableCellEnter, cmdTableCellHardBreak } from './shortcuts/commands/tableCommands'
import {
  headingToParagraph,
  emptyParaBeforeListBackspace,
  selectInsideCodeBlock,
  tabIndent,
  codeBlockEnter,
  mathBlockEnter,
  codeBlockExit,
  shiftEnterExitBlock,
  shiftEnterListItem,
  dollarEnterCmd,
  dollarEnterToMathBlock,
  splitInListItemNestedBlock,
} from './editorKeymaps'
import { addRowAfter, addRowBefore, addColumnAfter, addColumnBefore } from '../composables/useEditorMenus'
import { createTableContextMenuPlugin } from '../plugins/tableContextMenu'
import { createMermaidContextMenuPlugin, type MermaidContextTarget } from '../plugins/mermaidContextMenu'
import { createImageContextMenuPlugin, type ImageContextTarget } from '../plugins/imageContextMenu'
import { createEditorContextMenuPlugin, type EditorContextTarget } from '../plugins/editorContextMenu'
import { createTableColumnResizePlugin } from '../plugins/tableColumnResize'
import { createTableInsertHandlePlugin } from '../plugins/tableInsertHandle'
import { createTableCellInputGuardPlugin } from '../plugins/tableCellInputGuard'
import { linkClickPlugin, linkEditEscapeKeymap } from '../plugins/linkClick'
import { syntaxAutoFormatPlugin } from '../plugins/syntaxAutoFormat'
import { markSourceEditPlugin, markSourceEditEscapeKeymap, flushMarkSourceEdit } from '../plugins/markSourceEdit'
import { htmlSourceEditPlugin, htmlSourceEditEscapeKeymap } from '../plugins/htmlSourceEdit'
import { emojiSourceEditPlugin, emojiSourceEditEscapeKeymap } from '../plugins/emojiSourceEdit'
import { markdownPastePlugin } from '../plugins/markdownPastePlugin'
import { focusModePlugin } from '../plugins/focusMode'
import { typewriterModePlugin } from '../plugins/typewriterMode'
import { customCaretPlugin } from '../plugins/customCaret'
import { blockHorizontalScrollPlugin } from '../plugins/blockHorizontalScroll'
import { cjkLetterSpacingPlugin } from '../plugins/cjkLetterSpacing'
import { cjkAutoFormatPlugin } from '../plugins/cjkAutoFormat'
import { autoPairPlugin } from '../plugins/autoPair'
import { codeBlockEnterCommand, codeBlockBackspaceCommand } from '../syntax/block/codeBlock'
import { frontmatterBackspaceCommand, frontmatterEnterCommand } from '../syntax/block/frontmatter'
import { hrEnterCommand } from '../syntax/block/hr'
import { codeBlockLangSuggestPlugin } from '../plugins/codeBlockLangSuggest'
import { emojiSuggestPlugin } from '../plugins/emojiSuggest'
import { charRefSourceEditPlugin } from '../plugins/charRefSourceEdit'
import { escapeSourceEditPlugin, escapeSourceEditEscapeKeymap } from '../plugins/escapeSourceEdit'
import { buildShortcutKeymap } from './shortcuts'
import type { PluginEntry } from '../plugins/types'
import { resolvePlugins } from '../plugins/resolvePlugins'

export interface CreateEditorPluginsOptions {
  getView: () => EditorView | null
  imageSrcProxy: (url: string) => string
  resolveImageAbsPath: (src: string) => string | null
  slashCommandPlugin: Plugin
  showTablePicker: Ref<boolean>
  onCloseTablePicker: () => void
  closeAllEditorMenus: () => void
  tableMenuAnchorPos: Ref<number | null>
  tableMenuInHeader: Ref<boolean>
  tableMenuIsCellSelection: Ref<boolean>
  tableMenuX: Ref<number>
  tableMenuY: Ref<number>
  tableMenuHideMoveRow: Ref<boolean>
  tableMenuHideMoveColumn: Ref<boolean>
  tableMenuHasManualWidths: Ref<boolean>
  showTableMenu: Ref<boolean>
  computeTableMenuHideMoveColumn: (anchorPos: number) => boolean
  computeTableMenuHasManualWidths: (anchorPos: number) => boolean
  onEditorContextMenu: (target: EditorContextTarget) => void
  onMermaidContextMenu: (target: MermaidContextTarget) => void
  onImageContextMenu: (target: ImageContextTarget) => void
}

export function createEditorPlugins(opts: CreateEditorPluginsOptions): Plugin[] {
  const imageNodeView = createImageNodeView({
    proxyDomURL: opts.imageSrcProxy,
    resolveAbsPath: opts.resolveImageAbsPath,
  })
  const imageEditPlugin = createImageEditPlugin({ proxyDomURL: opts.imageSrcProxy })
  const htmlNodeViewPlugin = createHtmlNodeViewPlugin({ proxyDomURL: opts.imageSrcProxy })

  const imageInlineViewPlugin = new Plugin({
    key: new PluginKey('imageInlineView'),
    props: { nodeViews: { image: imageNodeView } },
  })
  const hrNodeViewPlugin = new Plugin({
    key: new PluginKey('hrNodeView'),
    props: { nodeViews: { hr: createHrNodeView() } },
  })
  const emojiNodeViewPlugin = new Plugin({
    key: new PluginKey('emojiNodeView'),
    props: { nodeViews: { emoji: createEmojiNodeView() } },
  })

  const pluginEntries: PluginEntry[] = [
    { id: 'codeBlockLangSuggest', plugin: codeBlockLangSuggestPlugin },
    { id: 'emojiSuggest', plugin: emojiSuggestPlugin },
    { id: 'slashCommand', plugin: opts.slashCommandPlugin },
    {
      id: 'keymap.backspaceDeleteSelectAll',
      plugin: keymap({
        Backspace: chainCommands(foldDeleteCommand, frontmatterBackspaceCommand, codeBlockBackspaceCommand, headingToParagraph, emptyParaBeforeListBackspace, baseKeymap['Backspace']),
        Delete: chainCommands(foldDeleteCommand, headingToParagraph, baseKeymap['Delete']),
        'Mod-a': chainCommands(selectInsideCodeBlock, selectAll),
      }),
    },
    {
      id: 'keymap.undoRedo',
      plugin: keymap({
        'Mod-z': (state, dispatch, view) => {
          if (opts.showTablePicker.value) {
            opts.onCloseTablePicker()
            return true
          }
          return undo(state, dispatch, view)
        },
        'Mod-y': redo,
        'Mod-Shift-z': redo,
      }),
    },
    {
      id: 'keymap.enter',
      plugin: keymap({
        Enter: chainCommands(
          foldEnterCommand,
          codeBlockEnter,
          mathBlockEnter,
          cmdTableCellEnter(),
          dollarEnterCmd,
          codeBlockEnterCommand,
          frontmatterEnterCommand,
          hrEnterCommand,
          splitListItem(schema.nodes.list_item),
          splitInListItemNestedBlock,
          liftListItem(schema.nodes.list_item),
          liftEmptyBlock,
          splitBlock,
        ),
        'Shift-Enter': chainCommands(
          codeBlockExit,
          cmdTableCellHardBreak(),
          shiftEnterExitBlock,
          shiftEnterListItem,
          splitBlock,
        ),
      }),
    },
    { id: 'keymap.base', plugin: keymap(baseKeymap) },
    { id: 'tabIndent', plugin: tabIndent },
    { id: 'dollarEnterToMathBlock', plugin: dollarEnterToMathBlock },
    { id: 'imageKeymap', plugin: imageKeymapPlugin },
    { id: 'dropCursor', plugin: dropCursor({ color: false, class: 'velo-drop-cursor' }) },
    { id: 'gapCursor', plugin: gapCursor() },
    { id: 'history', plugin: history() },
    {
      id: 'tableColumnResizing',
      plugin: createTableColumnResizePlugin(),
    },
    { id: 'tableCellInputGuard', plugin: createTableCellInputGuardPlugin() },
    { id: 'tableEditing', plugin: tableEditing(), requires: ['tableColumnResizing', 'tableCellInputGuard'] },
    {
      id: 'tableInsertHandle',
      plugin: createTableInsertHandlePlugin({
        onInsert: (cellPos, type, dir) => {
          if (!hasTableEditorView()) return
          const v = opts.getView()
          const flushMap = v ? flushMarkSourceEdit(v) : null
          const pos = flushMap ? flushMap.map(cellPos) : cellPos
          if (type === 'row') {
            runTableCommand(dir === 'before' ? addRowBefore(pos) : addRowAfter(pos))
          } else {
            runTableCommand(dir === 'before' ? addColumnBefore(pos) : addColumnAfter(pos))
          }
        },
      }),
    },
    {
      id: 'tableContextMenu',
      plugin: createTableContextMenuPlugin({
        onTableContextMenu: (clickCellPos, inHeader, isCellSelection, x, y) => {
          opts.closeAllEditorMenus()
          opts.tableMenuAnchorPos.value = clickCellPos
          opts.tableMenuInHeader.value = inHeader
          opts.tableMenuIsCellSelection.value = isCellSelection
          opts.tableMenuX.value = x
          opts.tableMenuY.value = y
          opts.tableMenuHideMoveRow.value = inHeader
          opts.tableMenuHideMoveColumn.value = opts.computeTableMenuHideMoveColumn(clickCellPos)
          opts.tableMenuHasManualWidths.value = opts.computeTableMenuHasManualWidths(clickCellPos)
          opts.showTableMenu.value = true
        },
      }),
    },
    {
      id: 'editorContextMenu',
      plugin: createEditorContextMenuPlugin({ onEditorContextMenu: opts.onEditorContextMenu }),
    },
    { id: 'imageUpload', plugin: imageUploadPlugin },
    { id: 'markdownPaste', plugin: markdownPastePlugin },
    { id: 'linkClick', plugin: linkClickPlugin },
    { id: 'linkEditEscape', plugin: linkEditEscapeKeymap },
    { id: 'imageEdit', plugin: imageEditPlugin },
    { id: 'imageEditEscape', plugin: imageEditEscapeKeymap },
    { id: 'markSourceEdit', plugin: markSourceEditPlugin },
    { id: 'markSourceEditEscape', plugin: markSourceEditEscapeKeymap },
    { id: 'htmlSourceEdit', plugin: htmlSourceEditPlugin },
    { id: 'htmlSourceEditEscape', plugin: htmlSourceEditEscapeKeymap },
    { id: 'emojiSourceEdit', plugin: emojiSourceEditPlugin },
    { id: 'emojiSourceEditEscape', plugin: emojiSourceEditEscapeKeymap },
    { id: 'charRefSourceEdit', plugin: charRefSourceEditPlugin },
    { id: 'escapeSourceEdit', plugin: escapeSourceEditPlugin },
    { id: 'escapeSourceEditEscape', plugin: escapeSourceEditEscapeKeymap },
    { id: 'syntaxAutoFormat', plugin: syntaxAutoFormatPlugin },
    { id: 'viewport', plugin: viewportPlugin },
    { id: 'codeHighlight', plugin: codeHighlightPlugin, requires: ['foldDecoration', 'mermaidDecoration'] },
    { id: 'codeWrap', plugin: codeWrapPlugin },
    { id: 'codeLineNumber', plugin: codeLineNumberPlugin, requires: ['foldDecoration', 'mermaidDecoration'] },
    { id: 'imageInlineView', plugin: imageInlineViewPlugin },
    { id: 'hrNodeView', plugin: hrNodeViewPlugin },
    { id: 'emojiNodeView', plugin: emojiNodeViewPlugin },
    { id: 'frontmatterNodeView', plugin: frontmatterNodeViewPlugin },
    { id: 'htmlNodeView', plugin: htmlNodeViewPlugin },
    { id: 'mathEdit', plugin: mathEditPlugin },
    { id: 'mermaidDecoration', plugin: mermaidDecoration },
    {
      id: 'mermaidContextMenu',
      plugin: createMermaidContextMenuPlugin({ onMermaidContextMenu: opts.onMermaidContextMenu }),
    },
    {
      id: 'imageContextMenu',
      plugin: createImageContextMenuPlugin({
        onImageContextMenu: opts.onImageContextMenu,
        resolveAbsPath: opts.resolveImageAbsPath,
      }),
    },
    { id: 'taskList', plugin: taskListPlugin },
    { id: 'footnoteEdit', plugin: footnoteEditPlugin },
    { id: 'tocDecoration', plugin: tocDecoration },
    { id: 'foldDecoration', plugin: foldDecoration },
    { id: 'findHighlight', plugin: findHighlight },
    { id: 'customCaret', plugin: customCaretPlugin },
    { id: 'blockHorizontalScroll', plugin: blockHorizontalScrollPlugin },
    { id: 'focusMode', plugin: focusModePlugin },
    { id: 'typewriterMode', plugin: typewriterModePlugin },
    { id: 'cjkLetterSpacing', plugin: cjkLetterSpacingPlugin },
    { id: 'cjkAutoFormat', plugin: cjkAutoFormatPlugin },
    { id: 'autoPair', plugin: autoPairPlugin },
    { id: 'inputRules', plugin: inputRules({ rules: [ellipsis] }) },
    { id: 'shortcutKeymap', plugin: buildShortcutKeymap() },
  ]

  return resolvePlugins(pluginEntries)
}
