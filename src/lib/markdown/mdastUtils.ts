// 共享的 mdast 规范化与锚点工具（Layer 0）。
//
// 统一 htmlRenderer 与 pdfPreview 的标题 slug、脚注 slug、[TOC] / 空行占位识别，
// 避免多条导出链路各自维护一份拷贝导致漂移。

/** heading id / 内部锚点用：小写 + 空白替 `-`。 */
export function slugifyHeading(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{Letter}\p{Number}\-_]/gu, '')
    .slice(0, 80)
}

/** 脚注 id 用：大小写敏感、非 [A-Za-z0-9_-] 替 `_`（对齐 FootnoteNodeViews）。 */
export function footnoteSlug(label: string): string {
  return label.replace(/[^a-zA-Z0-9_-]/g, '_') || 'fn'
}

/** 判断 mdast paragraph 是否为 `[TOC]` 独占段落。 */
export function isTocParagraph(node: any): boolean {
  if (!node || node.type !== 'paragraph') return false
  const children = node.children ?? []
  if (children.length !== 1) return false
  if (children[0].type !== 'text') return false
  return (children[0].value ?? '').trim() === '[TOC]'
}

/** 判断 mdast paragraph 是否为 preserveEmptyLine 注入的 `<br />` 空段占位。 */
export function isEmptyBrPlaceholder(para: any): boolean {
  return Array.isArray(para?.children)
    && para.children.length === 1
    && para.children[0].type === 'html'
    && /^<br\s*\/?>$/i.test(String(para.children[0].value ?? '').trim())
}
