import { describe, it, expect, beforeEach, vi } from 'vitest'

import { setActivePinia, createPinia } from 'pinia'

import { useDocumentStore } from '../document'

import { readTextFile, exists, remove } from '@tauri-apps/plugin-fs'

// 自绘确认框在单测里没有 VeloConfirmDialog 挂载,用 ask 桩结算;默认「取消」。
const { confirmAsk } = vi.hoisted(() => ({ confirmAsk: vi.fn() }))

vi.mock('@/stores/confirm', () => ({
  useConfirmStore: () => ({ ask: confirmAsk }),
}))

/**
 * 工具:把 store 拉到一个"可操作"的稳定状态
 *  - content=lastSaved=initialContent,currentFilePath=path
 */
async function setupOpenedFile(initialContent: string, path: string) {
  const store = useDocumentStore()
  store.init(initialContent)
  vi.mocked(readTextFile).mockResolvedValue(initialContent)
  await store.openPath(path)
  return store
}

describe("document store: 加载保真与回退", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 用 resetAllMocks 而不是 clearAllMocks:
    // 还会清掉 mockResolvedValueOnce 的队列,避免上一个测试的 queued value
    // 漏到下一个测试里(这是导致 4d 第二段、6b/6c 失败的根因)
    vi.resetAllMocks()
  })

// 9. C0 + C0b + C3: pendingPmDoc 传递 + 大文档跳过 canonical + 大文档延迟 fromMarkdown
// C0: loadContentInto 解析的 PM Node 存入 pendingPmDoc,EditorInner 消费后跳过冗余 fromMarkdown
// C0b: > 2000 行的文档跳过 toMarkdown canonical round-trip,直接用 raw 内容
// C3: > 2000 行的文档进一步跳过同步 fromMarkdown,pendingPmDoc 为 null,延迟到 modelValue watch
describe('C0 + C0b + C3: pendingPmDoc + 大文档跳过 canonical + 延迟 fromMarkdown', () => {
    it('loadContent 后 consumePendingPmDoc 返回 PM Node,二次消费返回 null(一次性)', () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('# hello', '/p.md')

      const pmDoc = store.consumePendingPmDoc()
      expect(pmDoc).not.toBeNull()
      // 二次消费返回 null
      expect(store.consumePendingPmDoc()).toBeNull()
    })

    it('init 不设 pendingPmDoc(空白文档不经 loadContentInto)', () => {
      const store = useDocumentStore()
      store.init('# hello')
      expect(store.consumePendingPmDoc()).toBeNull()
    })

    it('小文档(≤ 2000 行):content 保留 raw 原文(CRLF 不被静默改写)', () => {
      const store = useDocumentStore()
      store.init('')
      const rawDisk = 'hello\r\nworld\r\n'
      store.loadContent(rawDisk, '/p.md')

      expect(store.content).toBe(rawDisk)
      expect(store.dirty).toBe(false)
    })

    it('大文档(> 2000 行):content 是 raw 形式(跳过 canonical round-trip)', () => {
      const store = useDocumentStore()
      store.init('')
      const lines = Array.from({ length: 2001 }, (_, i) => `line ${i}`)
      const rawDisk = lines.join('\n')
      store.loadContent(rawDisk, '/p.md')

      // content 与 rawDisk 字节相等(跳过了 toMarkdown canonical)
      expect(store.content).toBe(rawDisk)
      expect(store.dirty).toBe(false)
    })

    it('大文档(> 2000 行)CRLF:content 保留 CRLF(跳过 canonical)', () => {
      const store = useDocumentStore()
      store.init('')
      const lines = Array.from({ length: 2001 }, (_, i) => `line ${i}`)
      const rawDisk = lines.join('\r\n')
      store.loadContent(rawDisk, '/p.md')

      // CRLF 保留(未经过 toMarkdown 规范化)
      expect(store.content).toBe(rawDisk)
      expect(store.dirty).toBe(false)
    })

    it('大文档不设置 pendingPmDoc(C3:fromMarkdown 延迟到 modelValue watch)', () => {
      const store = useDocumentStore()
      store.init('')
      const lines = Array.from({ length: 2001 }, (_, i) => `line ${i}`)
      store.loadContent(lines.join('\n'), '/p.md')

      // C3: 大文档跳过同步 fromMarkdown,pendingPmDoc 为 null,
      // EditorInner modelValue watch 的 fallback 在双 rAF 后执行 fromMarkdown
      expect(store.consumePendingPmDoc()).toBeNull()
    })
  })

  // 字符实体文档打开保真:含 &#x20; / &#8203; 等的文档 load 时保留 raw,不做
  // canonical round-trip —— 否则 toMarkdown 把实体解码成空格再规范化掉,静默改写
  // 磁盘内容且因 content===lastSavedContent 不显示 dirty(用户报告"编辑器里实体
  // 没了但盘上还在")。无实体文档照旧 canonical,保住 CRLF / 多空行 dirty 归零。
  describe('字符实体文档打开保真(不 canonical 剥离实体)', () => {
    it('含 &#x20; 的文档:content 保留 raw 实体,dirty=false', () => {
      const store = useDocumentStore()
      store.init('')
      const raw = '- `math`**&#x20;模块** ：是纯 Python 实现的。\n'
      store.loadContent(raw, '/p.md')

      expect(store.content).toBe(raw)
      expect(store.content).toContain('&#x20;')
      expect(store.dirty).toBe(false)
    })

    it('含十进制实体 &#8203; 的文档同样保留 raw', () => {
      const store = useDocumentStore()
      store.init('')
      const raw = '**foo**&#8203;\n'
      store.loadContent(raw, '/p.md')

      expect(store.content).toBe(raw)
      expect(store.dirty).toBe(false)
    })

    it('含实体文档仍设 pendingPmDoc(小文档同步解析供编辑器渲染)', () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('**&#x20;XXX**\n', '/p.md')

      expect(store.consumePendingPmDoc()).not.toBeNull()
    })

    it('含实体 + CRLF:raw 逐字节保留(实体触发跳过 canonical,CRLF 也不规范化)', () => {
      const store = useDocumentStore()
      store.init('')
      const raw = '**&#x20;XXX**\r\nsecond\r\n'
      store.loadContent(raw, '/p.md')

      expect(store.content).toBe(raw)
      expect(store.dirty).toBe(false)
    })

    it('无实体的加粗夹代码文档:canonical 不自动添加 &#x20;', () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('**a `b` c**\n', '/p.md')

      expect(store.content).not.toContain('&#x20;')
      expect(store.dirty).toBe(false)
    })

    it('命名实体 &nbsp; / &amp; 同样保留 raw(不只是数字实体)', () => {
      const store = useDocumentStore()
      store.init('')
      const raw = 'a&nbsp;b &amp; c\n'
      store.loadContent(raw, '/p.md')

      expect(store.content).toBe(raw)
      expect(store.dirty).toBe(false)
    })

    it('代码块内的字面实体同样逐字节保留 raw', () => {
      const store = useDocumentStore()
      store.init('')
      const raw = '```md\r\n代码 &#x20; 示例\r\n```\r\n'
      store.loadContent(raw, '/p.md')

      expect(store.content).toBe(raw)
      expect(store.dirty).toBe(false)
    })

    it('行内代码内的字面实体同样逐字节保留 raw', () => {
      const store = useDocumentStore()
      store.init('')
      const raw = '正文 `字面 &#x20;` 行内代码\r\n第二行\r\n'
      store.loadContent(raw, '/p.md')

      expect(store.content).toBe(raw)
      expect(store.dirty).toBe(false)
    })

    it('正文实体 + CRLF:仍逐字节保留(排除代码区没有误伤正文)', () => {
      const store = useDocumentStore()
      store.init('')
      const raw = '正文实体 &#x20; 在这里\r\n第二行\r\n'
      store.loadContent(raw, '/p.md')

      expect(store.content).toBe(raw)
      expect(store.dirty).toBe(false)
    })
  })

  describe('revertUnsavedChanges 回退未保存修改', () => {
    it('含多空行与特殊格式的文档编辑后点回退修改：完全恢复磁盘基线且 dirty 归零', async () => {
      const rawDisk = '\n\n\n\n# 标题\n\n* 列表 (128*-1)\r\n'
      const store = await setupOpenedFile(rawDisk, '/repro.md')
      expect(store.dirty).toBe(false)

      // 模拟用户编辑并触发草稿
      store.setContent('\n\n# 标题已改\n\n- 列表 (128\\*-1)\n')
      expect(store.dirty).toBe(true)
      vi.mocked(exists).mockResolvedValue(true)
      vi.mocked(remove).mockResolvedValue()

      await store.revertUnsavedChanges('/repro.md')

      expect(store.content).toBe(rawDisk)
      expect(store.lastSavedContent).toBe(rawDisk)
      expect(store.dirty).toBe(false)
      expect(vi.mocked(remove)).toHaveBeenCalled()
    })
  })
})
