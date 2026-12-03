// 从原始 markdown 扫描所有代码块与 frontmatter 语言 id（经 shiki 别名归一化），
// 供启动预装 shiki grammar 与导出管线共享（引擎无关）。

import type { Root, RootContent } from 'mdast'
import { createParseProcessor } from './parseProcessor'
import { resolveShikiLang } from '../codeHighlight/codeBlockLangs'

const parseOnlyProcessor = createParseProcessor()

/**
 * 预扫 markdown 文档里出现的所有 fenced code block 语言 + frontmatter 语言（yaml / toml），
 * 经过 resolveShikiLang 归一并去重。
 * 容器 / 引用块嵌套的 fence 都能正确识别，与编辑器实际看到的语义一致。
 */
export function extractLangsFromDoc(md: string): string[] {
  if (!md) return []
  const tree = parseOnlyProcessor.parse(md) as Root
  const seen = new Set<string>()
  type VisitNode = Root | RootContent | { type: 'yaml' | 'toml'; value: string }
  const visit = (n: VisitNode): void => {
    if (n.type === 'code' && n.lang) {
      seen.add(resolveShikiLang(n.lang))
    }
    if (n.type === 'yaml' || n.type === 'toml') {
      seen.add(n.type)
    }
    if ('children' in n && Array.isArray((n as { children?: unknown }).children)) {
      for (const c of (n as { children: RootContent[] }).children) visit(c)
    }
  }
  visit(tree)
  return Array.from(seen)
}
