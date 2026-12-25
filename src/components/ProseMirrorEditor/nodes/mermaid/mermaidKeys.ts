import { PluginKey } from 'prosemirror-state'
import type { DecorationSet } from 'prosemirror-view'
import type { CachedSvg, RenderOutcome } from './mermaidRenderer'

// 行号插件需要读 mermaid 源码展开态；key 与 state 类型下沉避免回引装饰插件造成循环依赖。

export interface MermaidDecoState {
  svgCache: Map<string, CachedSvg>
  errorCache: Map<string, string>
  pending: Map<string, Promise<RenderOutcome>>
  /** 正在展开源码的 mermaid contentStart 集合(assoc=-1)。 */
  editNodeSet: Set<number>
  /** 一次性 focus 标记，由 view.update 消费一次后清除。 */
  pendingFocusSet: Set<number>
  /** 已装饰过的 mermaid contentStart 粘性集合。 */
  seenSet: Set<number>
  decoSet: DecorationSet | null
}

export const mermaidDecoKey = new PluginKey<MermaidDecoState>('mermaidDecoration')
