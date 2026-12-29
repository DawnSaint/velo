/**
 * Canonical plugin loading order — the single source of truth.
 *
 * `resolvePlugins` sorts registered entries by their index in this list.
 * Adding / removing / renaming a plugin in `EditorInner.vue` **requires**
 * updating this array; the resolver will throw on set mismatch.
 *
 * The order encodes implicit ProseMirror plugin `apply` ordering:
 * plugins earlier in the array have their `apply` called first, so later
 * plugins can read the former's state via `pluginKey.getState(state)`.
 */
export const CANONICAL_PLUGIN_ORDER: readonly string[] = [
  // ── Suggest ─────────────────────────────────────────────────────────
  'codeBlockLangSuggest', // handleKeyDown must precede Enter keymap chain
  'emojiSuggest', // handleKeyDown must precede keymap
  'slashCommand', // handleKeyDown must precede Enter keymap chain

  // ── Keymap ──────────────────────────────────────────────────────────
  'keymap.backspaceDeleteSelectAll',
  'keymap.undoRedo',
  'keymap.enter',
  'keymap.base',
  'tabIndent',
  'dollarEnterToMathBlock',
  'imageKeymap',

  // ── Cursor & History ────────────────────────────────────────────────
  'dropCursor',
  'gapCursor',
  'history',

  // ── Context Menus ──────────────────────────────────────────────────
  // 右键拦截必须早于其它 handleDOMEvents 消费者:PM 的 someProp 遇到返回
  // true 的 handler 即停止遍历。mermaid 菜单排在 tableContextMenu 之前,
  // SVG foreignObject 里万一出现 td 也不会被表格菜单抢走;image 菜单排最后,
  // 图片 NodeView 内不含表格 / mermaid,顺序只影响「同时命中」时的归属。
  'mermaidContextMenu',
  'imageContextMenu',

  // ── Table ───────────────────────────────────────────────────────────
  'tableColumnResizing', // must precede tableEditing (resize handles first)
  'tableCellInputGuard', // must precede tableEditing (paste interception)
  'tableEditing',
  'tableInsertHandle',
  'tableContextMenu',
  // 常规正文右键菜单必须排在 mermaid / image / table 专属右键菜单之后，
  // 仅当三类专属菜单均未命中时兜底接管。
  'editorContextMenu',

  // ── Paste & Upload ──────────────────────────────────────────────────
  'imageUpload',
  'markdownPaste',

  // ── Link & Image Edit ───────────────────────────────────────────────
  'linkClick',
  'linkEditEscape',
  'imageEdit',
  'imageEditEscape',

  // ── Source Edit (must precede syntaxAutoFormat) ─────────────────────
  'markSourceEdit',
  'markSourceEditEscape',
  'htmlSourceEdit',
  'htmlSourceEditEscape',
  'emojiSourceEdit',
  'emojiSourceEditEscape',
  'charRefSourceEdit', // must back off when other source edit sessions are active
  'escapeSourceEdit', // must back off when other source edit sessions are active
  'escapeSourceEditEscape',

  // ── Syntax & Input ──────────────────────────────────────────────────
  'syntaxAutoFormat',

  // ── Viewport (must precede decoration plugins) ──────────────────────
  'viewport',

  // ── Code Decorations (read viewport state) ──────────────────────────
  // foldDecoration 必须排在所有"读取 ancestor-folded 集合"的装饰 plugin 之前
  // (codeHighlight / codeLineNumber / mermaidDecoration / tocDecoration):
  // 这些 plugin 的 apply 阶段会读 FoldDecoration 维护的 module-level
  // set,若 foldDecoPlugin.apply 晚于它们运行,会读到 stale 旧 pos 集合而误
  // 渲染 code block / mermaid / toc 的 header —— 祖先折叠时整段应隐,
  // header 不能孤悬在外。recomputeFoldedCodeBlockPos 在 foldDecoPlugin.apply
  // 内同步刷新集合,故 foldDecoration 前置即可保证消费者读到最新集合。
  'foldDecoration',
  // mermaidDecoration 必须排在 codeHighlight / codeLineNumber 之前:
  // 后两者的 apply 阶段(viewport 滚动 / 首次 docChanged 建缓存 / 增量更新)会读
  // mermaidDecoKey.getState(newState) 判断 mermaid 是否展开;若 mermaidDecoration
  // 靠后,apply 期 getState(newState) 恒为 undefined → 展开的 mermaid header 消失。
  'mermaidDecoration',
  'codeHighlight',
  'codeWrap',
  'codeLineNumber',

  // ── NodeView ────────────────────────────────────────────────────────
  'imageInlineView',
  'hrNodeView',
  'emojiNodeView',
  'frontmatterNodeView',
  'htmlNodeView',

  // ── Math ────────────────────────────────────────────────────────────
  'mathEdit',

  // ── Misc Decorations ────────────────────────────────────────────────
  'taskList',
  'footnoteEdit',
  'tocDecoration',
  'findHighlight',

  // ── Mode ────────────────────────────────────────────────────────────
  'customCaret', // view-only plugin, no state; order irrelevant for apply
  'blockHorizontalScroll', // view-only plugin: sticky horizontal scrollbar + shift-wheel + drag autoscroll
  'focusMode',
  'typewriterMode',

  // ── CJK (letterSpacing → autoFormat → autoPair) ─────────────────────
  'cjkLetterSpacing',
  'cjkAutoFormat',
  'autoPair',

  // ── Tail (after all base plugins) ───────────────────────────────────
  'inputRules',
  'shortcutKeymap',
]
