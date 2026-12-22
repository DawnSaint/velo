// Markdown ↔ ProseMirror doc 双向转换。
//
// 已知信息丢失(文档化但不防御):
// - hardbreak attrs.isInline → 统一序列化为 `break`
// - list_item attrs.label → 由 stringify 的 bullet 配置决定
// - table cell colspan/rowspan/colwidth → mdast 不支持
// - mdast `html` 节点 → html_block / html_inline(原样存 attrs.value,
//   NodeView 用 DOMPurify sanitize 后 innerHTML 写入)
//
// mermaid(v0.4.6+):mdast `code` lang='mermaid' → PM `code_block { language: 'mermaid' }`,
// 与其他 fenced code 同管线(codeHighlight 出 shiki 高亮 + toolbar,
// MermaidDecoration widget 叠加 SVG 预览)。`mermaid` atom 节点已废弃。

import remarkStringify from 'remark-stringify'
import type { Schema, Node as PMNode, MarkType } from 'prosemirror-model'
import type { Root, RootContent, PhrasingContent, Table, ListItem } from 'mdast'
import { parseHtmlImageSource } from '../image/imageSource'
import type { FrontmatterLang } from '../syntax/block/frontmatter'
import { createParseProcessor, preprocessSource, preprocessSourceWithMap } from '@/lib/markdown/parseProcessor'
import { CHAR_REF_MARK } from './charRef'
import type { CharRefAt } from './charRef'
import { ESCAPE_MARK } from './escape'
import { annotateMathDelimiterCount, annotateEmphasisMarker, annotateCharRefs, annotatedTextToPM, type MdastLike } from './markdownAnnotate'
import { registerMarkdownStringifier, finalizeMarkdown, toMarkdown, serializeTableRow } from './markdownSerialize'
export { finalizeMarkdown, toMarkdown, serializeTableRow }
// remark-parse 实际解析的是 preprocessSource(md)（空行 → `<br />`、URL 空格 →
// %20 两次改写之后），mdast 的 position.offset 也是相对这份字符串；
// annotateEmphasisMarker / annotateMathDelimiterCount 用 offset 回查源文本，
// 必须喂同一份，否则 offset 错位 → marker / 分隔符数量识别失败。
// 见 parseProcessor.preprocessSource。

// ============================================================
//  unified processor
// ============================================================

/**
 * 自定义 strong / emphasis handler —— 覆盖 mdast-util-to-markdown 默认 handler。
 *
 * 两个 handler 共同解决两个问题:
 *
 * 1. **marker 保真**:默认 handler 用全局 option(strong:'*' / emphasis:'_')决定
 *    分隔符,PM doc 中 mark.attrs.marker 记录的 `*`/`_` 在序列化时丢失。
 *    修复:pmInlineToMdast 把 mark.attrs.marker 写入 mdast 节点的 `_marker` 字段,
 *    handler 优先读 `node._marker`,fallback 到 state.options。
 *    这样 `*xxx*` 的 emphasis(marker='*')序列化后仍是 `*xxx*`,不再变 `_xxx_`。
 *
 * 2. **CJK outside 编码跳过**:默认 strong handler 在内容以标点结尾且后跟字母时,
 *    会把字母编码为 HTML 实体(如 `&#x6B63;`),防 `**` 闭合判定失败。
 *    但 remarkCjkEmphasis 插件已在 parse 阶段修复 CJK 标点问题,outside 编码不再必要。
 *
 * 3. **首尾空白移出界定符(不编码)**:CommonMark 不允许 `**foo **`(闭合界定符前
 *    紧贴空白不构成 strong)。上游 mdast-util-to-markdown 用 inside 编码把边界空格
 *    写成 `&#x20;` 保真;边界空格渲染上与普通空格无异,移到界定符外即可得到
 *    干净且等价的源码(见 wrapAttention)。代价:round-trip 后该空格不再属于 mark run。
 *    前提:parse 侧不把 CommonMark 非法的 `** foo**` 补成 strong
 *    (`remarkCjkEmphasis` 已跳过首尾空白匹配),否则会把用户源码改写成 `**foo**`。
 */

// 把 attention(strong/emphasis)内容首尾的空白移出界定符,而不是编码成 `&#x20;`。
// 内容全是空白时加粗/斜体无意义,直接输出空白(丢弃界定符),避免产出 `****`。
// inner 内容始终以 `**`/`*` 为前后上下文(空白移到界定符外不影响 inner 的
// containerPhrasing 序列化),外层 containerPhrasing 会对完整返回串重新 track。
function wrapAttention(before: string, between: string, after: string): string {
  const lead = between.match(/^[ \t]+/)?.[0] ?? ''
  const trail = between.match(/[ \t]+$/)?.[0] ?? ''
  const inner = between.slice(lead.length, between.length - trail.length)
  if (inner.length === 0) return between
  return lead + before + inner + after + trail
}

const strongHandler = function (node: any, _parent: any, state: any, info: any) {
  const marker = node._marker || state.options.strong || '*'
  const exit = state.enter('strong')
  const tracker = state.createTracker(info)
  const before = tracker.move(marker + marker)

  const between = tracker.move(
    state.containerPhrasing(node, {
      after: marker,
      before,
      ...tracker.current(),
    })
  )

  const after = tracker.move(marker + marker)
  exit()

  // 跳过 outside 编码:不设置 attentionEncodeSurroundingInfo。
  state.attentionEncodeSurroundingInfo = undefined

  return wrapAttention(before, between, after)
}
strongHandler.peek = function (_node: any, _parent: any, state: any) {
  return state.options.strong || '*'
}

/**
 * 自定义 emphasis handler —— 与 strongHandler 同范式。
 * 读 `node._marker` 决定用 `*` 还是 `_`,保 marker 保真。
 * emphasis 单字符分隔符,strong 双字符;其余逻辑(首尾空白移出 / outside 跳过)一致。
 */
const emphasisHandler = function (node: any, _parent: any, state: any, info: any) {
  const marker = node._marker || state.options.emphasis || '_'
  const exit = state.enter('emphasis')
  const tracker = state.createTracker(info)
  const before = tracker.move(marker)

  const between = tracker.move(
    state.containerPhrasing(node, {
      after: marker,
      before,
      ...tracker.current(),
    })
  )

  const after = tracker.move(marker)
  exit()

  state.attentionEncodeSurroundingInfo = undefined

  return wrapAttention(before, between, after)
}
emphasisHandler.peek = function (_node: any, _parent: any, state: any) {
  return state.options.emphasis || '_'
}

// 剔除 mdast-util-to-markdown 对段落行首/行尾/纯空格行的 `&#x20;` / `&#x9;` 实体编码：
// 用户在 WYSIWYG 空行或行首输入普通空格 / Tab 时，源码应保持字面空格而非 `&#x20;`；
// 原始文档自带的实体已由 char_ref mark 走 charRef handler 原样输出，不依赖此规则。
interface MarkdownTextState {
  unsafe?: Array<{ character?: string; inConstruct?: unknown }>
  indexStack: number[]
  safe: (value: string | null | undefined, config: Record<string, unknown>) => string
}

const filteredUnsafeSets = new WeakSet<object>()
function stripPhrasingWhitespaceUnsafe(state: MarkdownTextState): void {
  if (!Array.isArray(state.unsafe) || filteredUnsafeSets.has(state.unsafe)) return
  for (let i = state.unsafe.length - 1; i >= 0; i--) {
    const u = state.unsafe[i]
    if ((u.character === ' ' || u.character === '\t') && u.inConstruct === 'phrasing') {
      state.unsafe.splice(i, 1)
    }
  }
  filteredUnsafeSets.add(state.unsafe)
}

// 主线程 processor = parse 管线（共享） + stringify 配置（仅主线程需要）。
// parse 部分由 createParseProcessor() 提供，与 markdownWorker.ts 共享同一配置。
const processor = createParseProcessor()
  .use(remarkStringify, {
    bullet: '-',
    listItemIndent: 'one',
    emphasis: '_',
    strong: '*',
    fences: true,
    rule: '-',
    ruleSpaces: false,
    handlers: {
      // 自定义 strong / emphasis handler(见上方定义):
      // 读 node._marker 保 `*`/`_` 分隔符往返不串(emphasis 默认 '_',
      // strong 默认 '*' → 恒定输出会丢 PM doc 中 mark.attrs.marker)。
      strong: strongHandler,
      emphasis: emphasisHandler,
      text(
        node: { value: string },
        parent: { children?: unknown[] } | undefined,
        state: MarkdownTextState,
        info: Record<string, unknown>,
      ) {
        stripPhrasingWhitespaceUnsafe(state)
        const siblings = parent?.children ?? []
        const index = state.indexStack[state.indexStack.length - 1]
        return state.safe(node.value, {
          ...info,
          afterNode: siblings[index + 1],
          beforeNode: siblings[index - 1],
        })
      },
      // ==xxx== 高亮。mdast 没有原生 highlight 节点,这里走 state.write
      // 原样输出 `==`,内层 children 走 state.all 让 remark-stringify 自己序列化
      // (嵌套 strong / emphasis / link 都正确)。
      highlight(state: any, node: any) {
        state.write('==')
        if (Array.isArray(node.children) && node.children.length > 0) {
          state.all(node)
        }
        state.write('==')
      },
      // <u>text</u> 下划线。与 highlight 同范式:state.write 原样输出 <u> / </u>,
      // 内层 children 走 state.all 让 remark-stringify 自己序列化。
      underline(state: any, node: any) {
        state.write('<u>')
        if (Array.isArray(node.children) && node.children.length > 0) {
          state.all(node)
        }
        state.write('</u>')
      },
      // ^text^ 上标。与 highlight 同范式:state.write 原样输出 `^`,
      // 内层 children 走 state.all 让 remark-stringify 自己序列化。
      superscript(state: any, node: any) {
        state.write('^')
        if (Array.isArray(node.children) && node.children.length > 0) {
          state.all(node)
        }
        state.write('^')
      },
      // ~text~ 下标。与 highlight 同范式:state.write 原样输出 `~`,
      // 内层 children 走 state.all 让 remark-stringify 自己序列化。
      subscript(state: any, node: any) {
        state.write('~')
        if (Array.isArray(node.children) && node.children.length > 0) {
          state.all(node)
        }
        state.write('~')
      },
      // 行内公式:覆盖 remark-math 的 inlineMath handler,根据 delimiterCount
      // 决定输出 `$value$`(单 $)还是 `$$value$$`(双 $)。remark-math 默认总用
      // 单 $,会把 doc 里的 `$$x$$` 降级成 `$x$`。padding / value 含 $ 升级 size
      // 的逻辑保留自 mdast-util-math 的 inlineMath handler,确保边缘场景一致。
      // handler 签名 (node, parent, state, info) —— 见 mdast-util-to-markdown。
      inlineMath(node: any, _parent: any, _state: any) {
        let value = node.value || ''
        const delimiterCount = (node.delimiterCount as number) || 1
        let size = delimiterCount
        // value 里若出现 size 个连续 $ 的孤立序列,升级 size 防提前闭合
        while (new RegExp('(^|[^$])' + '\\$'.repeat(size) + '([^$]|$)').test(value)) {
          size++
        }
        const sequence = '$'.repeat(size)
        // padding:value 首尾是空格/换行 或 首尾是 $ 时,前后补空格防歧义
        if (
          /[^ \r\n]/.test(value) &&
          ((/^[ \r\n]/.test(value) && /[ \r\n]$/.test(value)) || /^\$|\$$/.test(value))
        ) {
          value = ' ' + value + ' '
        }
        return sequence + value + sequence
      },
      // 图片:覆盖默认 handler,不转义 URL 中的 `(` `)` —— 本地文件路径常含
      // 括号(如 `(null).png`),默认 safe() 会转义成 `\(` `\)`,导致源码模式
      // 出现转义符号。CommonMark 规范允许 balanced 括号出现在 link destination,
      // remark-parse 也能正确解析,因此不转义不影响 round-trip。
      // URL 含空格时用 `<>` 包裹(CommonMark 要求),否则直接输出。
      image(node: any) {
        const alt = (node.alt || '').replace(/\\/g, '\\\\').replace(/([[\]])/g, '\\$1')
        const rawUrl = node.url || ''
        const title = node.title ? ` "${node.title}"` : ''
        const url = /\s/.test(rawUrl) ? `<${rawUrl}>` : rawUrl
        return `![${alt}](${url}${title})`
      },
      // 字符实体:原样输出字面量,不走 state.safe(它会把 & 转义成 \&,
      // 写盘后实体就变成了普通文本)。
      charRef(node: { value?: string }) {
        return node.value || ''
      },
      // 反斜杠转义:原样输出 `\<char>`,不走 state.safe 二次转义。
      escapedChar(node: { value?: string }) {
        return node.value || ''
      },
    },
    // `highlight` 是自定义 mdast 节点,Options 类型联合里没有 —— 用 any 绕过
  } as any)

// ============================================================
//  fromMarkdown:string → ProseMirror Node
// ============================================================

/**
 * mdast tree → ProseMirror doc（共享核心：fromMarkdown 和 fromMarkdownAsync 共用）。
 *
 * annotateMathDelimiterCount 需要 md 原文回查 offset，mdastBlockToPM 需要 schema —— 两步
 * 都依赖主线程上下文，不能在 Worker 里做。Worker 只负责 parse + runSync 产出 mdast。
 */
interface RawBlockSlice {
  node: PMNode
  raw: string
}

interface RawGapSlice {
  emptyCount: number
  raw: string
}

export interface RawDocBaseline {
  raw: string
  eol: '\r\n' | '\n'
  /** 整篇只有空段（realBlocks 为空）时的初始空段数 */
  allEmptyCount: number
  realBlocks: RawBlockSlice[]
  /** 长度 = realBlocks.length + 1（当 realBlocks 非空时） */
  gaps: RawGapSlice[]
}

function mdastToPMDoc(tree: Root, md: string, schema: Schema): PMNode {
  annotateMathDelimiterCount(tree, md)
  annotateEmphasisMarker(tree, md)
  annotateCharRefs(tree, md)
  const blocks = tree.children.flatMap(n => mdastBlockToPM(n, schema))
  if (blocks.length === 0) {
    return schema.node('doc', null, [schema.node('paragraph')])
  }
  if (blocks.length === 1 && blocks[0].type.name === 'frontmatter') {
    blocks.push(schema.node('paragraph'))
  }
  return schema.node('doc', null, blocks)
}

function mdastToPMDocWithBaseline(
  tree: Root,
  raw: string,
  preprocessed: string,
  toRaw: Int32Array,
  schema: Schema,
): { doc: PMNode; baseline: RawDocBaseline | null } {
  if (!raw) {
    return { doc: mdastToPMDoc(tree, preprocessed, schema), baseline: null }
  }
  annotateMathDelimiterCount(tree, preprocessed)
  annotateEmphasisMarker(tree, preprocessed)
  annotateCharRefs(tree, preprocessed)

  const blocks: PMNode[] = []
  const realBlocks: RawBlockSlice[] = []
  const gaps: RawGapSlice[] = []
  let emptyCount = 0
  let cursorRaw = 0
  let baselineValid = true

  for (const child of tree.children) {
    if (child.type === 'html' && child.value === '<br />') {
      blocks.push(schema.node('paragraph'))
      emptyCount++
      continue
    }
    const pmNodes = mdastBlockToPM(child, schema)
    if (pmNodes.length === 0) {
      // 含被丢弃的块级节点（如未支持的引用定义 definition）时不启用切片基线，避免半边残留
      baselineValid = false
      continue
    }
    blocks.push(...pmNodes)
    if (!baselineValid) continue
    if (pmNodes.length !== 1 || (pmNodes[0].type.name === 'paragraph' && pmNodes[0].childCount === 0)) {
      baselineValid = false
      continue
    }
    const sOff = child.position?.start?.offset
    const eOff = child.position?.end?.offset
    if (typeof sOff !== 'number' || typeof eOff !== 'number'
      || sOff < 0 || eOff > preprocessed.length || sOff > eOff) {
      baselineValid = false
      continue
    }
    let rawStart = toRaw[sOff]
    const rawEnd = toRaw[eOff]
    if (rawStart < cursorRaw || rawEnd < rawStart || rawEnd > raw.length) {
      baselineValid = false
      continue
    }
    // 缩进代码块 / 前导空格块：把同行行首缩进一并归入块自身，避免缩进残留在前序 gap
    while (rawStart > cursorRaw && (raw[rawStart - 1] === ' ' || raw[rawStart - 1] === '\t')) {
      rawStart--
    }
    gaps.push({
      emptyCount,
      raw: raw.slice(cursorRaw, rawStart),
    })
    realBlocks.push({
      node: pmNodes[0],
      raw: raw.slice(rawStart, rawEnd),
    })
    cursorRaw = rawEnd
    emptyCount = 0
  }

  if (blocks.length === 0) {
    blocks.push(schema.node('paragraph'))
  }
  else if (blocks.length === 1 && blocks[0].type.name === 'frontmatter') {
    blocks.push(schema.node('paragraph'))
    emptyCount++
  }

  const pmDoc = schema.node('doc', null, blocks)
  if (!baselineValid) return { doc: pmDoc, baseline: null }

  const eol: '\r\n' | '\n' = raw.includes('\r\n') ? '\r\n' : '\n'
  if (realBlocks.length === 0) {
    return {
      doc: pmDoc,
      baseline: { raw, eol, allEmptyCount: pmDoc.childCount, realBlocks: [], gaps: [] },
    }
  }
  gaps.push({
    emptyCount,
    raw: raw.slice(cursorRaw, raw.length),
  })
  return {
    doc: pmDoc,
    baseline: { raw, eol, allEmptyCount: 0, realBlocks, gaps },
  }
}

export function fromMarkdown(md: string, schema: Schema): PMNode {
  const tree = processor.runSync(processor.parse(md) as Root) as Root
  // 用 remark-parse 实际解析的预处理字符串回查 offset（见文件顶部 import 注释）
  return mdastToPMDoc(tree, preprocessSource(md), schema)
}

export function fromMarkdownWithBaseline(
  md: string,
  schema: Schema,
): { doc: PMNode; baseline: RawDocBaseline | null } {
  const tree = processor.runSync(processor.parse(md) as Root) as Root
  const { text, toRaw } = preprocessSourceWithMap(md)
  return mdastToPMDocWithBaseline(tree, md, text, toRaw, schema)
}

// ============================================================
//  fromMarkdownAsync: Web Worker 后台 parse → 主线程 mdastToPMDoc
// ============================================================
//
// C1: 将 remark-parse + runSync（大文档主线程瓶颈）移入 Worker。
// Worker 只做 parse + runSync，返回 mdast JSON；主线程拿到后执行 mdastToPMDoc
// （需要 schema + md 原文，不能在 Worker 做）。
//
// Worker 失败（创建失败 / parse 报错 / 超时）时自动降级到同步 fromMarkdown。

let _worker: Worker | null = null
let _workerFailed = false
let _nextId = 1

function getWorker(): Worker | null {
  if (_workerFailed) return null
  if (_worker) return _worker
  try {
    _worker = new Worker(
      new URL('../../../lib/markdown/markdownWorker.ts', import.meta.url),
      { type: 'module' },
    )
    _worker.onerror = (e) => {
      // Worker 创建后发生不可恢复错误，标记失败，后续请求降级到同步
      console.warn('[markdownIO] Worker error, falling back to sync:', e.message || e)
      _workerFailed = true
      _worker = null
    }
    return _worker
  } catch (e) {
    console.warn('[markdownIO] Worker creation failed, falling back to sync:', e)
    _workerFailed = true
    return null
  }
}

/**
 * 异步 parse：Worker 后台 parse + runSync → 主线程 mdastToPMDocWithBaseline。
 *
 * Worker 不可用时降级到同步 fromMarkdownWithBaseline。
 * 超时（默认 10s）也降级到同步。
 */
export async function fromMarkdownAsyncWithBaseline(
  md: string,
  schema: Schema,
  opts?: { signal?: AbortSignal; timeout?: number },
): Promise<{ doc: PMNode; baseline: RawDocBaseline | null }> {
  const worker = getWorker()
  if (!worker) {
    return fromMarkdownWithBaseline(md, schema)
  }

  const id = _nextId++
  const timeout = opts?.timeout ?? 10_000

  return new Promise<{ doc: PMNode; baseline: RawDocBaseline | null }>((resolve) => {
    let settled = false

    const cleanup = () => {
      worker.removeEventListener('message', onMessage)
      worker.removeEventListener('error', onError)
      if (timer) clearTimeout(timer)
      opts?.signal?.removeEventListener('abort', onAbort)
    }

    const fallback = () => {
      if (settled) return
      settled = true
      cleanup()
      console.warn('[markdownIO] Worker parse fallback (error/timeout), using sync')
      resolve(fromMarkdownWithBaseline(md, schema))
    }

    const onMessage = (e: MessageEvent) => {
      if (e.data?.id !== id) return
      if (settled) return
      settled = true
      cleanup()
      const { tree, error } = e.data
      if (error || !tree) {
        resolve(fromMarkdownWithBaseline(md, schema))
        return
      }
      const { text, toRaw } = preprocessSourceWithMap(md)
      resolve(mdastToPMDocWithBaseline(tree as Root, md, text, toRaw, schema))
    }

    const onError = () => fallback()
    const onAbort = () => fallback()

    const timer = setTimeout(fallback, timeout)
    opts?.signal?.addEventListener('abort', onAbort)

    worker.addEventListener('message', onMessage)
    worker.addEventListener('error', onError)
    worker.postMessage({ id, md })
  })
}


// extractLangsFromDoc 已下沉到引擎无关的 `@/lib/markdown/extractLangs`，保留 re-export 兼容内部调用与测试。
export { extractLangsFromDoc } from '@/lib/markdown/extractLangs'

// remarkEncodeLinkUrls 在 parse 前把 URL 内部空格 encode 成 %20,mdast link 节点的
// url 字段因此含 %20。mdast → PM 的 link 分支(decodeURIComponent)把它还原为可读形式,
// 保 toMarkdown / linkClick 看到的 href 是用户友好形态,不会再二次 encode。

/**
 * mdast 块级节点 → 0..N 个 PM 节点(0 个发生在不支持的节点被吞掉时)。
 *
 * 参数覆盖 RootContent 外加 remark-frontmatter 输出的 toml 节点(type='toml',
 * 不在 mdast 默认 RootContent 联合中)。
 */
type BlockContentWide = RootContent | { type: 'toml'; value: string }
function mdastBlockToPM(node: BlockContentWide, schema: Schema): PMNode[] {
  if ((node as any).type === 'alert') {
    const alertNode = node as any
    return [schema.node('alert', {
      variant: String(alertNode.variant ?? 'note').toLowerCase(),
    }, ((alertNode.children ?? []) as RootContent[]).flatMap((c: RootContent) => mdastBlockToPM(c, schema)))]
  }

  switch (node.type) {
    case 'paragraph': {
      // [TOC] 独占段落 → toc 节点(trim 容忍首尾空白,不误伤正文含 [TOC] 或转义 \[TOC] 的段落)
      const hasEscapes = node.children.some(c => (((c as MdastLike & { _escapes?: number[] })._escapes?.length ?? 0) > 0))
      const text = node.children.map(c => c.type === 'text' ? c.value : '').join('')
      if (!hasEscapes && text.trim() === '[TOC]') {
        return [schema.node('toc')]
      }
      return [schema.node('paragraph', null, mdastInlineToPM(node.children, schema))]
    }

    case 'heading':
      return [schema.node('heading', { level: node.depth },
        mdastInlineToPM(node.children, schema))]

    case 'blockquote':
      return [schema.node('blockquote', null,
        node.children.flatMap(c => mdastBlockToPM(c, schema)))]

    case 'thematicBreak':
      return [schema.node('hr')]

    case 'code': {
      // mermaid 与其他 fenced code 一视同仁 → code_block { language: 'mermaid' }。
      // MermaidDecoration widget 负责在 pre 之后叠加 SVG 预览。
      const content = node.value ? [schema.text(node.value)] : []
      return [schema.node('code_block', { language: node.lang ?? '' }, content)]
    }

    case 'math':
      // B2:math_block content 含首尾 `$$`,source 前后补 `$$\n` 包裹,使 `$$` 独占一行。
      // `$$\n${value}\n$$` → 编辑态 source 3 行,阅读态 stripDelimiters 得 ${value} 给 katex。
      // 空 value 仍需 `$$` 占位,否则节点 content 为空文本(合法但 NodeView 占位态)。
      return [schema.node('math_block', null, schema.text(`$$\n${node.value}\n$$`))]

    case 'list': {
      const isOrdered = node.ordered === true
      const listType = isOrdered ? 'ordered_list' : 'bullet_list'
      const attrs: Record<string, unknown> = { spread: node.spread === true }
      if (isOrdered) attrs.order = node.start ?? 1
      const items = node.children.map(item => mdastListItemToPM(item, isOrdered, schema))
      return [schema.node(listType, attrs, items)]
    }

    case 'footnoteDefinition': {
      const label = node.identifier
      const children = node.children.flatMap(c => mdastBlockToPM(c, schema))
      // footnote_definition 要求 'footnote_label block+',children 至少一个
      // 描述段;但 label 强制由 footnote_label 节点承载(mdast identifier → 文本)。
      // 描述段为 0 时,自动补一个空 paragraph 满足 'block+'。
      if (children.length === 0) children.push(schema.node('paragraph'))
      // 把 mdast identifier 放在 children 最前,作为 footnote_label text content。
      // schema 不允许把 label 塞进 attrs.label(已删除),改走 content 路径
      // —— 与 footnote_reference 的 'label as text content' 修复同范式。
      const labelNode = schema.node('footnote_label', null,
        label ? [schema.text(label)] : [])
      return [schema.node('footnote_definition', null, [labelNode, ...children])]
    }

    case 'table':
      return [mdastTableToPM(node, schema)]

    case 'html': {
      // 块级 HTML 整体存 attrs.value;空 value 过滤(不渲染空 div 块)
      if (!node.value) return []
      // preserveEmptyLine 注入的 <br /> 占位:代表"1 个空段",转空 paragraph。
      // 不走 html_block 路径(那个会被 NodeView 渲染成单独的 <div> 块,
      // 跟"空段"语义对不上)。toMarkdown 靠 childCount=0 识别空段,无需 attr。
      if (node.value === '<br />') {
        return [schema.node('paragraph')]
      }
      // 单行 <hr> / <hr /> / <hr  > 等 HTML 分割线 → hr 节点(同 --- 语义)。
      // 不保留原始 HTML 形态(round-trip 后序列化为 ---),不支持展开源码编辑。
      if (/^<hr\b[^>]*>$/i.test(node.value)) {
        return [schema.node('hr')]
      }
      // 独立 <img src="..." alt="..." title="..."> 标签(仅 src/alt/title 属性)
      // → 接管为 image 节点(htmlSource=true),可选中 + 点按钮展开源码编辑。
      // 含额外属性(width 等)或 img 嵌套在 HTML 内 → 不匹配,保留 html_block。
      const standaloneImg = parseHtmlImageSource(node.value)
      if (standaloneImg) {
        const { extraAttrs, ...imgAttrs } = standaloneImg
        return [schema.node('paragraph', null, [
          schema.node('image', {
            ...imgAttrs,
            htmlSource: true,
            htmlAttrs: Object.keys(extraAttrs).length ? extraAttrs : null,
          }),
        ])]
      }
      return [schema.node('html_block', { value: node.value })]
    }

    case 'yaml':
    case 'toml': {
      // remark-frontmatter 解析出的 frontmatter 块(yaml / toml)→ frontmatter 节点。
      // mdast 节点类型即种类,存入 lang 属性以驱动序列化分隔符 + shiki grammar;
      // value 是 fence 之间的原始文本(不含分隔符)。
      // node 类型收窄为 'yaml'|'toml',但 RootContent 联合未列出 toml —— 按
      // 带 value 的 frontmatter 形状做局部类型断言,避免 TS2678。
      const fmNode = node as { type: FrontmatterLang; value: string }
      const content = fmNode.value ? [schema.text(fmNode.value)] : []
      return [schema.node('frontmatter', { lang: fmNode.type }, content)]
    }

    default:
      // 不支持的块级节点 → 静默丢弃
      return []
  }
}

function mdastListItemToPM(item: ListItem, isOrdered: boolean, schema: Schema): PMNode {
  const children = item.children.flatMap(c => mdastBlockToPM(c, schema))
  // list_item 要求 'paragraph block*',首子必须是 paragraph
  if (children.length === 0 || children[0].type.name !== 'paragraph') {
    children.unshift(schema.node('paragraph'))
  }
  const attrs: Record<string, unknown> = {
    listType: isOrdered ? 'ordered' : 'bullet',
    spread: item.spread !== false,
    checked: item.checked == null ? null : item.checked,
  }
  return schema.node('list_item', attrs, children)
}

function mdastTableToPM(table: Table, schema: Schema): PMNode {
  const rows = table.children
  if (rows.length === 0) {
    // 空表兜底:1 行 header 1 个空 cell
    const empty = schema.node('paragraph')
    const headerCell = schema.node('table_header', null, [empty])
    return schema.node('table', null, [
      schema.node('table_header_row', null, [headerCell]),
    ])
  }

  const align = table.align ?? []
  const headerCells = rows[0].children.map((cell, i) =>
    schema.node('table_header', { alignment: align[i] ?? 'left' },
      [paragraphFromInline(cell.children, schema)]))
  const headerRow = schema.node('table_header_row', null, headerCells)

  const bodyRows = rows.slice(1).map(row => {
    const cells = row.children.map((cell, i) =>
      schema.node('table_cell', { alignment: align[i] ?? 'left' },
        [paragraphFromInline(cell.children, schema)]))
    return schema.node('table_row', null, cells)
  })

  return schema.node('table', null, [headerRow, ...bodyRows])
}

function paragraphFromInline(inline: PhrasingContent[], schema: Schema): PMNode {
  return schema.node('paragraph', null, mdastInlineToPM(inline, schema))
}

// ============================================================
//  mdast 行内 → PM(text + marks + atom inline)
// ============================================================

function mdastInlineToPM(nodes: PhrasingContent[], schema: Schema): PMNode[] {
  const out: PMNode[] = []
  for (const n of nodes) {
    out.push(...inlineNodeToPM(n, schema, []))
  }
  return mergeHtmlInlineRuns(schema, out)
}

/**
 * 合并相邻的 html_inline 节点 + 其间的纯文本节点,形成完整的 HTML 区域。
 *
 * remark 把 `<kbd>Ctrl</kbd>` 拆成 3 个 mdast 节点(html("<kbd>") / text("Ctrl") /
 * html("</kbd>")),逐个转 PM 会得到 3 个独立 atom 节点,NodeView 把每个渲染成独立
 * span:开标签 span 渲染成空 kbd、文本游离在 span 外、闭标签 span 空。视觉上
 * `<kbd>Ctrl</kbd>` 变成 `<kbd></kbd>Ctrl` 然后挂个孤立闭标签。
 *
 * 这里走一个简易标签栈状态机:遇到第一个 html_inline 节点开始缓冲,持续收
 * html + text 直到标签栈清空(说明完整标签对已收齐)。栈用简易正则扫 —— 只
 * 关心开始 / 结束 / 自闭合标签,够覆盖 sample.md 全部场景。
 *
 * 已知限制:HTML 区域内的文本如果带 mark(emphasis / strong 等),合并后 mark
 * 会丢 —— 我们用 `.text` 拿纯文本。保 mark 需要保留各 PM 节点原样,但那正
 * 好是当前问题。后续要做的话改 span tree。
 */
function mergeHtmlInlineRuns(schema: Schema, nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = []
  let buf: string | null = null
  let openTags: string[] = []

  const flush = () => {
    if (buf !== null) {
      out.push(schema.node('html_inline', { value: buf }))
      buf = null
      openTags = []
    }
  }

  // 扫 <tag> / </tag> / <tag/> 三种。attr 内容里可能有 > 之外的字符,<script> 这种
  // 也照样能匹配;够用。
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*\/?>/g

  for (const node of nodes) {
    if (node.type.name === 'html_inline') {
      const value = node.attrs.value as string
      if (buf === null) buf = ''
      buf += value
      // 更新标签栈
      for (const m of value.matchAll(tagRe)) {
        const tag = m[1]
        const isClose = m[0].startsWith('</')
        const isSelfClose = m[0].endsWith('/>')
        if (isClose) {
          const idx = openTags.lastIndexOf(tag)
          if (idx >= 0) openTags.splice(idx, 1)
        }
        else if (!isSelfClose) {
          openTags.push(tag)
        }
      }
      // 标签栈空 → 整段 HTML 区域已收齐,flush
      if (openTags.length === 0) flush()
    }
    else if (node.type.name === 'text' && buf !== null) {
      // HTML 区域内的纯文本:并入缓冲区(marks 会丢,见函数注释)
      buf += node.text ?? ''
    }
    else {
      // HTML 区域外的节点 / 区域内的非文本节点(如 hardbreak):先 flush,再透传
      flush()
      out.push(node)
    }
  }
  // 收尾:还有未 flush 的 buffer(说明 HTML 标签没正常闭合),照原样当一个区域
  flush()
  return out
}

/**
 * 单个 mdast 行内节点 → 0..N 个 PM 节点。
 * `activeMarks` 是从外层(emphasis/strong/link/delete/inlineCode)继承下来的 mark
 * 类型 + attrs,递归时 push,返回时 pop —— 与 ProseMirror 的 mark addToSet 等价。
 */
interface ActiveMark { type: MarkType; attrs?: Record<string, unknown> }

function inlineNodeToPM(
  node: PhrasingContent,
  schema: Schema,
  activeMarks: ActiveMark[],
): PMNode[] {
  const marks = activeMarks.map(m => m.type.create(m.attrs))

  // remarkHighlight 注入的 'highlight' 节点不在 PhrasingContent 类型联合里,
  // 把 node 当 any 处理 —— 各分支访问的字段都在运行时存在。
  const n = node as any

  switch (n.type) {
    case 'text': {
      if (!n.value) return []
      // 字符实体 / 反斜杠转义:按标注切成普通文本 / char_ref / escape 节点。
      const refs = n._charRefs as CharRefAt[] | undefined
      const escapes = n._escapes as number[] | undefined
      if ((refs?.length && schema.marks[CHAR_REF_MARK])
        || (escapes?.length && schema.marks[ESCAPE_MARK])) {
        return annotatedTextToPM(n.value, refs ?? [], escapes ?? [], marks, schema)
      }
      // CommonMark soft break(\n)在 mdast text 里是字面 \n,但 PM text 节点不应
      // 含 \n —— CSS pre-wrap 会渲染它,但 PM 的 DOM ↔ doc 同步在编辑时可能
      // 把 \n 拆成 <br>,导致结构突变(toMarkdown 输出变化 → 触发 reload)。
      // 拆成 text + hardbreak(soft) + text + ... 保证 PM doc 结构正确。
      // hardbreak 不带 attrs → toMarkdown 序列化为 \n(soft break);
      // mdast break(hard)→ hardbreak 带 {hard:true} → 序列化为 \\\n。
      const parts = n.value.split('\n')
      if (parts.length === 1) return [schema.text(n.value, marks)]
      const out: PMNode[] = []
      for (let k = 0; k < parts.length; k++) {
        if (parts[k]) out.push(schema.text(parts[k], marks))
        if (k < parts.length - 1) out.push(schema.node('hardbreak'))
      }
      return out
    }

    case 'inlineCode':
      return [schema.text(n.value, marks.concat(schema.marks.code.create()))]

    case 'emphasis':
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({ type: schema.marks.emphasis, attrs: { marker: n._marker ?? '*' } })))

    case 'strong':
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({ type: schema.marks.strong, attrs: { marker: n._marker ?? '*' } })))

    case 'highlight':
      // remarkHighlight 注入的自定义节点,无 GFM 原生对应物。
      // children 复用 inlineNodeToPM 递归 + 把 highlight mark push 到 activeMarks。
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({ type: schema.marks.highlight })))

    case 'underline':
      // remarkUnderline 注入的自定义节点,无 GFM 原生对应物。
      // children 复用 inlineNodeToPM 递归 + 把 underline mark push 到 activeMarks。
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({ type: schema.marks.underline })))

    case 'superscript':
      // remarkSupSub 注入的自定义节点,无 GFM 原生对应物。
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({ type: schema.marks.superscript })))

    case 'subscript':
      // remarkSupSub 注入的自定义节点,无 GFM 原生对应物。
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({ type: schema.marks.subscript })))

    case 'delete':
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({ type: schema.marks.strike_through })))

    case 'link': {
      // remarkParse 看到的 url 是经 remarkEncodeLinkUrls 预处理过的,
      // URL 里的内部空格被 encode 成 %20。这里 decode 回可读形式,
      // 让 doc.link.attrs.href 是用户友好形态:
      //   输入 `[回到开头](# Markdown 语法)` → PM doc 里 href = '# Markdown 语法'
      //   序列化 toMarkdown 也直接写回 '# Markdown 语法'(round-trip 友好)
      // scrollToAnchor 走 slug 化降级匹配跳转(plugins/linkClick.ts)。
      let href = n.url
      try {
        href = decodeURIComponent(href)
      }
      catch {
        /* decode 失败就保留原值(可能本来就是 %20 字面量) */
      }
      return n.children.flatMap((c: PhrasingContent) =>
        inlineNodeToPM(c, schema,
          activeMarks.concat({
            type: schema.marks.link,
            attrs: { href, title: n.title ?? null },
          })))
    }

    case 'image':
      return [schema.node('image', {
        src: n.url,
        alt: n.alt ?? '',
        title: n.title ?? '',
      })]

    case 'break':
      // hard: true 区分"来自 mdast break(hard break)"和"来自 text \n(soft break)"
      return [schema.node('hardbreak', { hard: true })]

    case 'inlineMath':
      // B1:content 含 `$` 分隔符 —— `$` + value + `$`。NodeView 渲染时剥离 $ 给 katex
      // delimiterCount(2026-07-01):`$$x^2$$` 保留双 $,避免打开文件后降级成单 $。
      // 由 fromMarkdown 的 annotateMathDelimiterCount 回查原始 md 标注。
    {
      const dc = (n.delimiterCount as number) || 1
      const d = '$'.repeat(dc)
      return [schema.node('math_inline', null,
        n.value ? [schema.text(`${d}${n.value}${d}`)] : [])]
    }

    case 'footnoteReference':
      // label 作为 footnote_reference 的 text content(非 attrs.label)。
      // schema 里 footnote_reference 是 content:'text*' 的非 atom inline 节点,
      // PM selection 能进入 sup 逐字符编辑 label。
      return [schema.node('footnote_reference', null,
        n.identifier ? [schema.text(n.identifier)] : [])]

    case 'emoji':
      // remarkEmoji 注入的 emoji 节点 → PM emoji atom 节点(shortcode 在 attrs)。
      return [schema.node('emoji', { shortcode: n.shortcode ?? '' })]

    case 'html':
      // 行内 HTML:atom 节点,不带外层 marks(对照 image 行为)
      if (!n.value) return []
      return [schema.node('html_inline', { value: n.value })]

    default:
      return []
  }
}

// ============================================================
//  toMarkdown:ProseMirror Node → string
// ============================================================

/**
 * 文档级收尾:尾部空段补偿 + 空文档特例。
 *
 * mdast-util-to-markdown 强制文档以单个 \n 收尾并吃掉尾部空段,但 PM doc 里
 * 这些空段是活的(preprocessBlankLines 注入的 <br /> 占位转成的空 paragraph)。
 * 按 doc 尾部连续空段数 K 补 \n,使 toMarkdown(fromMarkdown(x)) 对尾部空行
 * 严格 idempotent:K=1 → 补 3 个 \n,K=2 → 补 5 个 \n(2K+1);K=0 → 单 \n。
 * 边界:恰好 1 个尾部空行(X\n\n)CommonMark 不可表示,fromMarkdown 不产空段,
 * 与 VSCode/Typora 同行为。
 *
 * 块级增量序列化(blockSerializer.ts)拼回全文后也调这里 —— 文档级后处理
 * 只有一份实现,避免两处补偿公式漂移。
 */

registerMarkdownStringifier((tree) => processor.stringify(tree).toString())
