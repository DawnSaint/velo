// WYSIWYG 编辑器对外统一契约（引擎无关）。
//
// App.vue、useCrossModeSync 等壳层代码只依赖此接口，不直接访问底层
// EditorView / Schema / 插件元信息，便于后续并行接入 Wordgard 等其他引擎。

import type { CrossModeAnchor } from '@/components/crossModeSync'
import type { FindReplaceBackend } from './findreplace/types'

export interface ReorganizeAssetPayload {
  oldAbsPath: string
  newSrc: string
  mode: 'copy' | 'move'
}

export interface WysiwygEditorHandle {
  /** 返回当前编辑器的查找替换后端；未就绪或已销毁时返回 null。 */
  getFindBackend(): FindReplaceBackend | null
  /** 抓出当前光标与滚动位置的跨模式文本锚点。 */
  captureAnchor(): CrossModeAnchor | null
  /** 将跨模式锚点应用到当前编辑器（恢复光标与滚动）。 */
  applyAnchor(anchor: CrossModeAnchor): void
  /** 跳转到文档中匹配 level + displayText 的标题并同步光标与焦点。 */
  revealHeading(level: number, displayText: string): void
  /** 资产面板点击定位第 occurrence 个 src 匹配的图片节点。 */
  locateImage(src: string, occurrence: number): void
  /** 资产面板复制 / 移动 / 删除图片后，重写或移除文档中对应图片引用。 */
  reorganizeAsset(payload: ReorganizeAssetPayload): void
  /** 对当前文档执行全文 CJK 智能排版并拉回焦点。 */
  formatCJK(): void
  /** 将焦点拉回编辑器。 */
  focus(): void
}
