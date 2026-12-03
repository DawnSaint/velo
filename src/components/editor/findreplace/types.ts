// 查找替换通用类型与编辑器后端接口（引擎无关）。

export interface FindOptions {
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

export interface Match {
  /** match 起点（编辑器本地坐标） */
  from: number
  /** match 终点（编辑器本地坐标，exclusive） */
  to: number
}

export interface FindReplaceBackend {
  /** 当前选区文本（空选区 → ''）。Ctrl+F 初始 query 用。 */
  getSelectionText(): string
  /** [from,to) 的实际文本。replaceCurrent 取 match 文本跑 replaceInText（支持 $N）。 */
  getRangeText(from: number, to: number): string
  /** 在当前编辑器文档里找所有 match（本地坐标）。 */
  findMatches(query: string, options: FindOptions): Match[]
  /** 设选区 [from,to]，不滚动（FindReplace 随后单独调 scrollMatchIntoView）。 */
  setSelection(from: number, to: number): void
  /** 把 match from 滚到滚动容器中线。 */
  scrollMatchIntoView(from: number): void
  /** 推高亮（matches / currentIndex 变化后调）。 */
  setHighlight(matches: Match[], currentIndex: number): void
  /** 清高亮。WYSIWYG 侧同时解除「查找面板打开」标记。 */
  clearHighlight(): void
  /** 查找面板开合通知：WYSIWYG 侧冻结会改 doc 的瞬时视图插件，并 flush 已有会话。 */
  setFindActive(active: boolean): void
  /** 订阅文档变化 → 面板打开期间重算 matches，返回取消订阅函数。 */
  onDocChange(cb: () => void): () => void
  /** 替换 [from,to) 为 newText，返回替换后光标应停的 pos（from + newText.length）。 */
  replaceRange(from: number, to: number, newText: string): number
  /** 焦点拉回编辑器（replaceAll / close 后）。 */
  focus(): void
}
