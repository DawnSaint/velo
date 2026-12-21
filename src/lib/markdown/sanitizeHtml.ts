// 共享的 DOMPurify HTML 清洗入口（Layer 0）。
//
// 编辑器（HtmlNodeView）与导出（htmlRenderer / pdfPreview）共用同一套
// FORBID_TAGS / FORBID_ATTR / ALLOWED_URI_REGEXP，避免安全口径漂移。

import DOMPurify from 'dompurify'

type PurifyConfig = Parameters<typeof DOMPurify.sanitize>[1]

const PURIFY_CONFIG: PurifyConfig = {
  FORBID_TAGS: ['script', 'iframe', 'form', 'object', 'embed'],
  FORBID_ATTR: [
    'onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur',
    'onchange', 'onsubmit', 'onkeydown', 'onkeyup', 'onkeypress',
  ],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|ftp|asset|file):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
}

/** 清洗用户写的原始 HTML 字符串，返回安全 HTML。 */
export function sanitizeHtml(raw: string): string {
  if (!raw) return ''
  return DOMPurify.sanitize(raw, PURIFY_CONFIG) as unknown as string
}
