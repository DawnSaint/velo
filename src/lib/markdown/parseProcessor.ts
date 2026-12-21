// 共享的 parse-only unified processor 配置。
//
// 被 markdownIO.ts（主线程，追加 remarkStringify）和 markdownWorker.ts（Worker，
// 只做 parse + runSync）共同引用，确保两边的 parse 管线配置完全一致。
//
// 不包含 remarkStringify —— stringify 配置（handlers / options）只在主线程需要，
// Worker 只负责 parse + runSync 产出 mdast JSON。

import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { remarkStrictMath } from '@/lib/markdown/plugins/strictMath'
import { remarkPreserveEmptyLine, preprocessBlankLines, preprocessBlankLinesWithMap } from '@/lib/markdown/plugins/preserveEmptyLine'
import { remarkAlert } from '@/lib/markdown/plugins/remarkAlert'
import { remarkEncodeLinkUrls, encodeLinkUrlSpaces, encodeLinkUrlSpacesWithMap } from '@/lib/markdown/plugins/remarkEncodeLinkUrls'
import { remarkHighlight } from '@/lib/markdown/plugins/remarkHighlight'
import { remarkUnderline } from '@/lib/markdown/plugins/remarkUnderline'
import { remarkCjkEmphasis } from '@/lib/markdown/plugins/remarkCjkEmphasis'
import { remarkSupSub } from '@/lib/markdown/plugins/remarkSupSub'
import { remarkEmoji } from '@/lib/markdown/plugins/remarkEmoji'
import { remarkTrackEscapes } from '@/lib/markdown/plugins/remarkTrackEscapes'
import { remarkMergeHtmlBlocks } from '@/lib/markdown/plugins/remarkMergeHtmlBlocks'
import remarkFrontmatter from 'remark-frontmatter'

/**
 * md → remark-parse 实际看到的字符串。
 *
 * 链上有两个 parser wrapper 会在调 remark-parse 前改写源文本：
 * remarkEncodeLinkUrls(URL 空格 → %20)和 remarkPreserveEmptyLine(多空行 →
 * `<br />` 块)。mdast 的 position.offset 是相对**改写后**字符串的，
 * markdownIO 的 annotateEmphasisMarker / annotateMathDelimiterCount 要用
 * offset 回查源文本，必须喂这份字符串 —— 否则 offset 与源文本错位，
 * emphasis/strong 的 `*`/`_` marker 与数学分隔符数量会识别错。
 *
 * 顺序按 wrapper 的嵌套：encodeLinkUrlSpaces 挂在外层，先跑。
 * 两个改写都不动换行，彼此顺序不影响结果。
 *
 * 新增 / 修改任何改写源文本的 parser wrapper，必须同步此函数。
 */
export function preprocessSource(md: string): string {
  return preprocessBlankLines(encodeLinkUrlSpaces(md))
}

/**
 * 与 preprocessSource 输出完全一致，同时返回预处理串偏移 → 原始 md 偏移映射表。
 */
export function preprocessSourceWithMap(md: string): { text: string; toRaw: Int32Array } {
  const step1 = encodeLinkUrlSpacesWithMap(md)
  return preprocessBlankLinesWithMap(step1.text, step1.toRaw)
}

/**
 * 创建 parse-only unified processor（不含 remarkStringify）。
 *
 * 插件顺序与 markdownIO.ts 原有 processor 的 parse 部分完全一致。
 * 修改插件链时必须同步此处，否则 Worker parse 结果与主线程不一致 → round-trip 断裂。
 */
export function createParseProcessor() {
  return unified()
    .use(remarkParse)
    .use(remarkTrackEscapes)
    .use(remarkPreserveEmptyLine)
    .use(remarkEncodeLinkUrls)
    // remarkGfm 配 singleTilde:false（单 `~` 留作下标）与 tablePipeAlign:false：
    // 关闭跨行空格对齐，避免删改某行或 emoji UTF-16 长度差异连带改写整表其他行的空格与分隔线。
    .use(remarkSupSub)
    .use(remarkGfm, { singleTilde: false, tablePipeAlign: false })
    // 严格版要求块级围栏必须有独占一行的闭合 `$$`,否则开围栏当普通文本。
    // 同时它不再注册 `$` 的 unsafe 规则,段落里的 `$` 不会被转义成 `\$`
    // (因为严格解析下裸 `$` 已经不会造成吞并,转义不再是必需的安全措施)。
    .use(remarkStrictMath)
    .use(remarkAlert)
    .use(remarkHighlight)
    .use(remarkUnderline)
    .use(remarkCjkEmphasis)
    .use(remarkEmoji)
    .use(remarkFrontmatter, ['yaml', 'toml'])
    .use(remarkMergeHtmlBlocks)
}
