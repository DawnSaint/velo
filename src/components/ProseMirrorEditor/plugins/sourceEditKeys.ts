import { PluginKey } from 'prosemirror-state'

// 两个源码编辑插件互查对方 session，key 与 state 类型下沉到无依赖模块打破循环引用。

export interface EmojiEditSession {
  editFrom: number
  editTo: number
  originalSource: string
}

export interface EmojiSourceEditState {
  session: EmojiEditSession | null
  pendingCommit: EmojiEditSession | null
  reenterOnCommit: boolean
}

export interface MarkSourceEditSession {
  editFrom: number
  editTo: number
  originalSource: string
}

export interface MarkSourceEditState {
  session: MarkSourceEditSession | null
  /** apply 检测到光标移出 edit 范围,标记等下一次 view.update 触发 commit。
   *  不能在 apply 里直接 dispatch,会陷入 dispatch → apply → dispatch 循环。 */
  pendingCommit: MarkSourceEditSession | null
  /** 仅当触发离开的事务是纯选区变化（点击 / 方向键）时置 true，
   *  commit 完成后允许 appendTransaction 对新光标处的目标 mark 立即展开。 */
  reenterOnCommit: boolean
}

export const emojiSourceEditKey = new PluginKey<EmojiSourceEditState>('emojiSourceEdit')
export const markSourceEditKey = new PluginKey<MarkSourceEditState>('markSourceEdit')
