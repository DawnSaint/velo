// Markdown 链接点击行为 — Obsidian 风格的 inline source edit。
//
// 用户交互流程:
//   1. 普通单击链接 → 把渲染好的链接替换成 markdown 源码文本 [text](url),
//      光标落进 `[` 之后,Decoration 在源码文本上加 .velo-link-source-edit
//      视觉指示这是"编辑源码"态。
//   2. Ctrl/Cmd + 单击 = 跳转(行为保持不变):
//      - href 以 # 开头 → 文档内 querySelector 找 heading[id] → scrollIntoView
//      - 其他 → 调 @tauri-apps/plugin-opener 的 openUrl() 用系统浏览器打开
//   3. 在编辑态下:
//      - 用户编辑文本 → 普通 transaction,plugin state 自动跟随位置
//      - 光标移出 [text](url) 范围 → apply 检测到,view.update 触发 commit
//      - commit:解析源码,如果是合法 [text](url) 就用 text + link mark 替换;
//        如果解析失败(用户改坏了),保留为纯文本,不强行还原
//      - Escape → keymap 拦截,直接还原成点击前的源码文本(放弃编辑)
//
// 设计要点:
//  - 走 handleDOMEvents.click 而不是 NodeView,因为 link 是 inline mark,可以
//    嵌套在 emphasis/strong/code 里,NodeView 只能挂叶子节点。
//  - 修饰键约定:ctrlKey || metaKey(沿用 FootnoteNodeViews 的处理方式)。
//  - 编辑态状态用 Plugin.state 持有,生命周期跟 EditorState 一致 —— 切文件
//    inner 重建时,旧的 session 自然随旧 state 一起消失,不会泄漏到新视图。
//  - 嵌入式格式(链接里的 **bold** / `code`)保留:用 markdownIO.toMarkdown 反
//    序列化源码,用 fromMarkdown 重解析 commit 后的内层文本,得到含 marks 的
//    inline nodes,再贴 link mark。

import { Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import type { Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import type { MarkType, Node as PMNode, ResolvedPos } from 'prosemirror-model'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { keymap } from 'prosemirror-keymap'
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'
import { getActivePinia } from 'pinia'
import { useDocumentStore } from '@/stores/document'
import { dirnameSync } from '@/utils/imagePath'
import { isMarkdownPath } from '@/utils/markdownPath'
import { fromMarkdown, toMarkdown } from '../editor/markdownIO'
import { buildInlineSourceDecorations } from '../editor/inlineSourceDecorations'
import { SKIP_CONTENT_EMIT } from '../editor/transactionMeta'
import { refreshViewport } from '../nodes/viewportPlugin'

export const linkClickPluginKey = new PluginKey('linkClick')

/**
 * 一个正在被编辑的链接的元信息。
 *  - editFrom/editTo: 源码文本在当前 doc 里的范围(随用户编辑随动)
 *  - href: 跳转目标,commit 时回写到 link mark
 *  - originalSource: 用户点击瞬间的源码(供 Escape 还原用)
 */
interface LinkEditSession {
  editFrom: number
  editTo: number
  href: string
  originalSource: string
}

interface LinkEditState {
  session: LinkEditSession | null
  /**
   * apply 检测到光标已经移出 edit 范围,标记一下等下一次 view.update 触发 commit。
   * 不能在 apply 里直接 view.dispatch,会陷入 dispatch → apply → dispatch 循环。
   */
  pendingCommit: LinkEditSession | null
}

function emptyState(): LinkEditState {
  return { session: null, pendingCommit: null }
}

export const linkClickPlugin = new Plugin<LinkEditState>({
  key: linkClickPluginKey,

  state: {
    init() {
      return emptyState()
    },

    apply(tr, value, _oldState, newState) {
      const meta = tr.getMeta(linkClickPluginKey) as
        | { type: 'start', session: LinkEditSession }
        | { type: 'commit' | 'cancel' }
        | undefined

      if (meta?.type === 'start') {
        return { session: meta.session, pendingCommit: null }
      }

      if (meta?.type === 'commit' || meta?.type === 'cancel') {
        return emptyState()
      }

      if (!value.session) return value

      // 普通事务下,把 session 的位置随 tr.mapping 平移
      // bias 关键:在边界处插入的字符**不应**被纳入 edit 范围,否则
      // decoration 扩展到新字符上(用户感知为"在链接后输入也带编辑样式")。
      //  - editFrom 用 +1:在 editFrom 处插入 → editFrom 右移 → 新字符在范围之外
      //  - editTo 用 -1:在 editTo 处插入 → editTo 不动 → 新字符在范围之外
      const session = value.session
      const editFrom = tr.mapping.map(session.editFrom, 1)
      const editTo = tr.mapping.map(session.editTo, -1)
      const updated: LinkEditSession = { ...session, editFrom, editTo }

      // 光标在编辑范围之外 → 标记等 view.update 触发 commit
      const sel = newState.selection
      const inside = sel.from >= editFrom && sel.to <= editTo
      return { session: updated, pendingCommit: inside ? null : updated }
    },
  },

  props: {
    handleDOMEvents: {
      click(view, event) {
        return handleLinkClick(view, event as MouseEvent)
      },
    },

    decorations(state) {
      const pluginState = linkClickPluginKey.getState(state)
      if (!pluginState?.session) return DecorationSet.empty
      const { editFrom, editTo } = pluginState.session
      const source = state.doc.textBetween(editFrom, editTo, '\n', '\n')
      const decos: Decoration[] = [
        Decoration.inline(editFrom, editTo, { 'data-link-source-edit': '' }),
        ...buildInlineSourceDecorations(source, editFrom, editTo, 'link'),
      ]
      return DecorationSet.create(state.doc, decos)
    },
  },

  view(_view) {
    return {
      update(view) {
        const pluginState = linkClickPluginKey.getState(view.state)
        if (pluginState?.pendingCommit) {
          commitLinkEdit(view)
        }
      },
    }
  },
})

/** Escape → 还原点击瞬间的链接,放弃编辑 */
export const linkEditEscapeKeymap = keymap({
  Escape: (state, dispatch) => {
    const pluginState = linkClickPluginKey.getState(state)
    if (!pluginState?.session) return false

    const { editFrom, editTo, originalSource } = pluginState.session
    if (dispatch) {
      let tr = state.tr.setMeta(linkClickPluginKey, { type: 'cancel' } as const)
      const parsed = parseLinkSource(originalSource)
      if (parsed) {
        tr = replaceWithParsedLink(tr, editFrom, editTo, parsed, state.schema)
        const targetPos = Math.min(editFrom + 1, tr.doc.content.size)
        tr = tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos)))
      }
      else {
        tr = tr.delete(editFrom, editTo).insertText(originalSource, editFrom)
        tr = tr.setSelection(TextSelection.create(tr.doc, editFrom + 1))
      }
      dispatch(tr)
    }
    return true
  },
})

// ============================================================
//  Click handler
// ============================================================

function handleLinkClick(view: EditorView, event: MouseEvent): boolean {
  const anchor = findAnchor(view, event.target)
  if (!anchor) return false

  const href = anchor.getAttribute('href')
  if (!href) return false

  // Ctrl/Cmd + 点击 → 跳转(阅读模式下也保留:文档内锚点 / 本地文件 / 外部 URL)
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault()
    navigateLink(view, href)
    return true
  }

  // 普通点击 → 进入 inline source edit(阅读模式 / 只读 diff 视图下不展开,
  // 但必须 preventDefault 阻止 Tauri WebView 原生导航替换整个窗口)
  event.preventDefault()
  if (!view.editable) return true
  startLinkEdit(view, event)
  return true
}

function startLinkEdit(view: EditorView, event: MouseEvent): void {
  const linkMark = view.state.schema.marks.link

  // 1. 主路径:click 坐标 → doc 位置。真实浏览器布局敏感,即使 link 嵌在 list_item /
  //    blockquote 等复杂结构里也能正确解析
  //    posAtCoords 内部用 document.elementFromPoint —— jsdom 不实现,会抛 TypeError,
  //    catch 后走 fallback 路径
  let pos: number | null = null
  try {
    const coords = view.posAtCoords({ left: event.clientX, top: event.clientY })
    if (coords) {
      const $p = view.state.doc.resolve(coords.pos)
      if (linkMark.isInSet($p.marks())) pos = coords.pos
    }
  }
  catch {
    /* jsdom or other layout-less env: fall through to text-node fallback */
  }

  // 2. fallback:从 anchor 子树找 text 节点 —— 支持 `<a><code>...</code></a>` 等嵌套结构,
  //    jsdom 无布局或点击落在 padding 边界时走这条
  if (pos == null) {
    const anchorEl = findAnchor(view, event.target)
    if (anchorEl) {
      const walker = document.createTreeWalker(anchorEl, NodeFilter.SHOW_TEXT)
      let textNode: Node | null
      while ((textNode = walker.nextNode())) {
        if (!textNode.textContent) continue
        const textPos = view.posAtDOM(textNode, Math.min(1, textNode.textContent.length))
        if (textPos == null) continue
        const $p = view.state.doc.resolve(textPos)
        if (linkMark.isInSet($p.marks())) {
          pos = textPos
          break
        }
      }
    }
  }

  if (pos == null) return

  const $pos = view.state.doc.resolve(pos)
  const range = findLinkRange($pos, linkMark)
  if (!range) return
  const [from, to] = range

  const href = $pos.marks().find(m => m.type === linkMark)?.attrs.href as string ?? ''
  const source = buildLinkSource(view, from, to, href)

  // 替换为源码文本,光标落在 `[` 之后
  const cursorPos = from + 1
  let tr = view.state.tr.replaceWith(from, to, view.state.schema.text(source))
  tr = tr.setSelection(TextSelection.create(tr.doc, cursorPos))
  // 进入编辑态是瞬时视图切换(link mark → 源码纯文本),不是内容编辑 —— 跳过内容
  // 回写,否则 toMarkdown 把纯文本 `[..](..)` 转义成 `\[..\]\(..)` 污染
  // documentStore.content;此时切源代码模式读到转义串,切回所见即所得后 fromMarkdown
  // 解析转义串只得纯文本,无法变回链接。commit / Escape 不挂(需回写重建 link)。
  tr = tr.setMeta(SKIP_CONTENT_EMIT, true)
  tr = tr.setMeta(linkClickPluginKey, {
    type: 'start' as const,
    session: {
      editFrom: from,
      editTo: from + source.length,
      href,
      originalSource: source,
    },
  })

  view.dispatch(tr)
}

function replaceWithParsedLink(
  tr: Transaction,
  editFrom: number,
  editTo: number,
  parsed: { text: string, href: string, title: string },
  schema: EditorView['state']['schema'],
): Transaction {
  // 用 markdownIO 解析内层文本,得到含 marks 的 inline nodes
  const innerDoc = fromMarkdown(parsed.text, schema)
  const paragraph = innerDoc.firstChild
  const inlineNodes: PMNode[] = []
  paragraph?.forEach(child => inlineNodes.push(child))

  tr = tr.delete(editFrom, editTo)

  if (inlineNodes.length === 0) {
    return tr
  }

  // 计算 inline nodes 的总大小,以便正确贴 link mark
  // PM 中 inline node 的位置:节点自身的 pos..pos+nodeSize
  let cursor = editFrom
  // 有 title 才设(schema default null),避免无 title 链接被写成 title='' 影响 toMarkdown
  const linkMark = schema.marks.link.create(
    parsed.title ? { href: parsed.href, title: parsed.title } : { href: parsed.href },
  )
  for (const node of inlineNodes) {
    tr = tr.insert(cursor, node)
    if (node.isText) {
      tr = tr.addMark(cursor, cursor + node.nodeSize, linkMark)
    }
    cursor += node.nodeSize
  }
  return tr
}

/** 把 [editFrom, editTo] 范围解析回链接或纯文本。供 view.update 在 apply 检测到光标离开后调用。 */
function commitLinkEdit(view: EditorView): void {
  const pluginState = linkClickPluginKey.getState(view.state)
  if (!pluginState?.session) return

  const { editFrom, editTo } = pluginState.session
  const sourceText = view.state.doc.textBetween(editFrom, editTo, '\n', '\n')

  // 先用 commit meta 把 state 清掉 —— 避免 commit 自己 dispatch 出的 tr 又触发 view.update
  let tr: Transaction = view.state.tr.setMeta(linkClickPluginKey, { type: 'commit' as const })

  const parsed = parseLinkSource(sourceText)
  if (!parsed) {
    // 源码破坏,放弃 link 还原 —— 让用户保留为纯文本
    view.dispatch(tr)
    return
  }

  tr = replaceWithParsedLink(tr, editFrom, editTo, parsed, view.state.schema)
  view.dispatch(tr)
}

// ============================================================
//  Helpers
// ============================================================

/**
 * 沿 DOM 向上找最近的 <a href>,停在 view.dom 边界(view.dom 之外的点击不归我们管)。
 */
function findAnchor(view: EditorView, target: EventTarget | null): HTMLAnchorElement | null {
  let el = target as Element | null
  while (el && el !== view.dom) {
    if (el instanceof HTMLAnchorElement) return el
    el = el.parentElement
  }
  return null
}

/**
 * 找点击位置所在 link mark 的连续范围(同一父节点内的所有带 link mark 的子节点合并)。
 *  - 跨 block 的 link 在 PM 里不合法,这里不处理
 *  - 父节点通常是 paragraph,但 list_item / heading 也兼容
 */
function findLinkRange($pos: ResolvedPos, markType: MarkType): [number, number] | null {
  if (!markType.isInSet($pos.marks())) return null

  const parent = $pos.parent
  const offsetInParent = $pos.parentOffset
  const parentStart = $pos.start()

  let from = offsetInParent
  let to = offsetInParent

  parent.forEach((child: PMNode, offset: number) => {
    if (!markType.isInSet(child.marks)) return
    const childStart = offset
    const childEnd = offset + child.nodeSize
    // 简单做法:与当前范围重叠或相邻就合并
    if (childStart <= to && childEnd >= from) {
      from = Math.min(from, childStart)
      to = Math.max(to, childEnd)
    }
  })

  return [parentStart + from, parentStart + to]
}

/**
 * 把 [from, to] 范围(渲染态的 link 内容)序列化为 markdown 源码。
 * 例: `[**bold** text](url)` → "[**bold** text](url)"
 *
 * 关键:slice 里文本自带 link mark,直接 toMarkdown 会再包一层成 [[..]](url),
 * 所以序列化前先剥掉 link mark,保留其他 mark(bold / italic / code / ...)。
 */
function buildLinkSource(view: EditorView, from: number, to: number, href: string): string {
  const slice = view.state.doc.slice(from, to)
  const schema = view.state.schema
  const linkMarkType = schema.marks.link
  const paragraphChildren: PMNode[] = []
  slice.content.forEach((child) => {
    if (child.isText) {
      const filteredMarks = child.marks.filter(m => m.type !== linkMarkType)
      paragraphChildren.push(schema.text(child.text ?? '', filteredMarks))
    }
    else {
      paragraphChildren.push(child)
    }
  })
  const paragraph = schema.node('paragraph', null, paragraphChildren)
  const doc = schema.node('doc', null, [paragraph])
  const md = toMarkdown(doc)
  // toMarkdown 会带尾随换行,strip 掉
  const text = md.replace(/\n+/g, '').trim()
  return `[${text}](${href})`
}

/**
 * 解析 commit 时的源码文本。
 * 返回 { text, href, title } 或 null(用户改坏了)。
 */
function parseLinkSource(source: string): { text: string, href: string, title: string } | null {
  // href 允许内部空格/中文 —— 与 syntax/inline/link.ts 的 pattern 对齐:
  // 键入 `[回到开头](# Markdown 语法)` / fromMarkdown 解析锚点都把含空格串整段当
  // href。旧 [^()\s]* 排空格 → 这类链接 commit 判残缺 → 纯文本被 toMarkdown 转义成
  // \[..\]\(..)。现 [^()']*? 允许空格不含 () 与 '(单引号 title 走双引号分支不匹配,
  // 排 ' 避免被吞进 href);可选 " title"(link mark 有 title attr)。
  const match = source.match(/^\[([\s\S]*?)\]\(([^()']*?)(?:\s+"([^"]*)")?\s*\)\s*$/)
  if (!match) return null
  return { text: match[1], href: match[2], title: match[3] ?? '' }
}

/**
 * #anchor → view.dom 内查找 heading[id],命中则平滑滚动。
 */
function slugifyHeadingId(id: string): string {
  return id.toLowerCase().trim().replace(/\s+/g, '-')
}

function scrollToAnchor(view: EditorView, rawId: string): void {
  let id = rawId
  try {
    id = decodeURIComponent(rawId)
  }
  catch {
    /* 解不出来就用原值 */
  }

  const candidates = [id, slugifyHeadingId(id)]
  let target: Element | null = null
  for (const candidate of candidates) {
    target = view.dom.querySelector(`[id="${CSS.escape(candidate)}"]`)
    if (target) break
  }
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    // 程序化跳转:同步刷新 viewport,decoration 在下一帧前完成构建
    refreshViewport(view)
  }
}

const EXTERNAL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/

function isExternalUrl(href: string): boolean {
  return EXTERNAL_SCHEME_RE.test(href) && !WINDOWS_DRIVE_RE.test(href)
}

/**
 * 把相对 / 本地路径 href 基于当前文档路径解析为规范化绝对路径。
 * 保留 currentFilePath 的路径分隔符风格（Windows `\` / POSIX `/`），
 * 使 documentStore.findTabByPath 精确复用已打开标签。
 */
export function resolveRelativeLinkPath(
  href: string,
  currentFilePath: string | null,
): string | null {
  const rawPath = href.split(/[?#]/, 1)[0]
  if (!rawPath) return null

  let decoded = rawPath
  try {
    decoded = decodeURIComponent(rawPath)
  }
  catch {
    /* 保留原值 */
  }

  const normalized = decoded.replace(/\\/g, '/')
  const isAbs = normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized)
  let combined: string
  if (isAbs) {
    combined = normalized
  }
  else {
    if (!currentFilePath) return null
    const baseDir = dirnameSync(currentFilePath).replace(/\\/g, '/')
    combined = baseDir ? `${baseDir}/${normalized}` : normalized
  }

  let prefix = ''
  let rest = combined
  const driveMatch = /^[a-zA-Z]:/.exec(rest)
  if (driveMatch) {
    prefix = driveMatch[0]
    rest = rest.slice(prefix.length)
  }
  const hasLeadingSlash = rest.startsWith('/')
  const segments: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (segments.length > 0) segments.pop()
    }
    else {
      segments.push(part)
    }
  }

  const joined = `${prefix}${hasLeadingSlash ? '/' : ''}${segments.join('/')}`
  return currentFilePath?.includes('\\') ? joined.replace(/\//g, '\\') : joined
}

/**
 * 统一链接跳转入口（Markdown 链接 Ctrl/Cmd+点击 与 HtmlNodeView 内 <a> 点击共用）：
 *  - `#anchor` → 文档内标题平滑滚动
 *  - 外链（http/https/mailto 等）→ 系统浏览器 openUrl
 *  - 本地 Markdown 文件 → Velo 标签页打开（openPathInTab）
 *  - 其他本地文件（如 LICENSE）→ 系统文件管理器定位（revealItemInDir）
 */
export function navigateLink(view: EditorView, href: string): void {
  const trimmed = href.trim()
  if (!trimmed) return

  if (trimmed.startsWith('#')) {
    scrollToAnchor(view, trimmed.slice(1))
    return
  }

  if (isExternalUrl(trimmed)) {
    void openExternal(trimmed)
    return
  }

  if (!getActivePinia()) return
  const docStore = useDocumentStore()
  const resolved = resolveRelativeLinkPath(trimmed, docStore.currentFilePath)
  if (!resolved) return

  if (isMarkdownPath(resolved)) {
    void docStore.openPathInTab(resolved)
  }
  else {
    void revealLocalFile(resolved)
  }
}

/** 调系统浏览器打开外部 URL;失败仅 console.warn,不抛。 */
async function openExternal(url: string): Promise<void> {
  try {
    await openUrl(url)
  }
  catch (e) {
    console.warn('[linkClick] failed to open', url, e)
  }
}

/** 在系统文件管理器中定位非 Markdown 本地文件;失败仅 console.warn,不抛。 */
async function revealLocalFile(path: string): Promise<void> {
  try {
    await revealItemInDir(path)
  }
  catch (e) {
    console.warn('[linkClick] failed to reveal', path, e)
  }
}

// linkClickPluginKey 是 session 唯一的对外接口:syntaxAutoFormatPlugin 通过它的
// getState 读 session 范围,与之相交的 textblock 不抢用户改源码。
