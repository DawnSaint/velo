import { describe, it, expect, beforeEach, vi } from 'vitest'

import { setActivePinia, createPinia } from 'pinia'

import { useDocumentStore } from '../document'

import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'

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

describe("document store: 标题同步与外部变更", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 用 resetAllMocks 而不是 clearAllMocks:
    // 还会清掉 mockResolvedValueOnce 的队列,避免上一个测试的 queued value
    // 漏到下一个测试里(这是导致 4d 第二段、6b/6c 失败的根因)
    vi.resetAllMocks()
  })

  // 1.5 syncTitle IPC 频率:每个键击都过 IPC 太吵,只在 title 实际变化时调。
  describe('syncTitle IPC 频率(避免每个键击都过 IPC)', () => {
    let setTitleMock: any
    // 从 setup.ts 拿那个 module-scope 的单例 mock
    beforeEach(async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      setTitleMock = vi.mocked(getCurrentWindow().setTitle)
    })

    it('init 后 title 已落地,后续 setContent 不改变 title 时不再触发 setTitle', async () => {
      const store = useDocumentStore()
      store.init('hello')           // title: "未命名 - Velo Editor"(clean)
      const callsAfterInit = setTitleMock.mock.calls.length
      // 几次"无效果"的 setContent(dirty 一直 false)
      store.setContent('hello')     // dirty 仍 false
      store.setContent('hello')     // dirty 仍 false
      store.setContent('hello')     // dirty 仍 false
      expect(setTitleMock.mock.calls.length).toBe(callsAfterInit)
    })

    it('dirty 状态切换时才触发 setTitle(clean→dirty 一次)', async () => {
      const store = useDocumentStore()
      store.saveMode = 'manual'
      store.init('hello')           // title 落地一次
      const callsBeforeEdit = setTitleMock.mock.calls.length

      // 真正编辑 → dirty 变 true → title 末尾的 " •" 出现 → setTitle 一次
      store.setContent('hello!')
      const callsAfterEdit = setTitleMock.mock.calls.length
      expect(callsAfterEdit).toBe(callsBeforeEdit + 1)
      // 这条调用的 title 字符串里应有 "•"
      const lastCall = setTitleMock.mock.calls.at(-1)!
      expect(String(lastCall[0])).toContain('•')

      // 继续编辑(仍 dirty):title 字符串不变 → 不应再触发
      store.setContent('hello!!')
      store.setContent('hello!!!')
      expect(setTitleMock.mock.calls.length).toBe(callsAfterEdit)
    })

    it('save 成功后 dirty 回到 false → 再触发一次 setTitle(• 消失)', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.saveMode = 'manual'
      store.setContent('hello!')    // dirty=true
      const callsBeforeSave = setTitleMock.mock.calls.length

      vi.mocked(writeTextFile).mockResolvedValueOnce()
      await store.save()
      // dirty=false → "•" 消失 → title 变化 → 再触发一次 setTitle
      expect(setTitleMock.mock.calls.length).toBe(callsBeforeSave + 1)
      const lastCall = setTitleMock.mock.calls.at(-1)!
      expect(String(lastCall[0])).not.toContain('•')
    })

    it('loadContent 切到新 fileName → title 变化 → setTitle', async () => {
      const store = useDocumentStore()
      store.init('hello')
      const callsBefore = setTitleMock.mock.calls.length

      vi.mocked(readTextFile).mockResolvedValue('x')
      await store.openPath('/new.md')
      // fileName 从 "未命名" 变 "/new.md" 的 basename("new.md")→ title 变化
      expect(setTitleMock.mock.calls.length).toBeGreaterThan(callsBefore)
      const lastCall = setTitleMock.mock.calls.at(-1)!
      expect(String(lastCall[0])).toContain('new.md')
    })
  })

  // 2. setContent 不推进基线 —— 回归:echo 误吞导致 checkExternalChange 误报
  describe('setContent 不推进基线(回归 echo 误吞 bug)', () => {
    it('setContent 后 dirty 正确反映 content vs lastSaved 的差异', () => {
      const store = useDocumentStore()
      store.init('hello')
      // 编辑器回吐同样内容(规范化后不变)—— 不应推进基线
      store.setContent('hello')
      expect(store.dirty).toBe(false)

      // 用户真实编辑 —— 应变脏
      store.setContent('hello world')
      expect(store.dirty).toBe(true)
    })

    // 回归:用户编辑后立刻切窗口再 focus,不应弹"外部修改"对话框。
    // 根因是 echosToAccept 计数器把用户编辑误吞成 echo,推进了 lastSavedContent,
    // 导致 checkExternalChange 看到 disk(旧) !== lastSaved(新) !== content(新)。
    it('编辑后切窗口 focus 不误报外部修改', async () => {
      const store = await setupOpenedFile('hello\n', '/p.md')
      store.setContent('hello world\n') // 用户真实编辑
      expect(store.dirty).toBe(true)

      // 切窗口再 focus:磁盘内容仍是 'hello\n'(未保存)
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.checkExternalChange()

      // disk === lastSavedContent('hello\n') → 应早退,不弹 confirm,content 不变
      expect(confirmAsk).not.toHaveBeenCalled()
      expect(store.content).toBe('hello world\n') // 用户编辑保留
    })

    // 回归:磁盘原文 ≠ PM canonical(多余空行 / whitespace normalize)时,
    // 编辑后切窗口 focus 不应误报"外部修改"。
    // 根因:loadContentInto 把 lastSavedContent 设为 canonical(disk 经 markdownIO
    // round-trip),但磁盘原文仍是 raw。checkExternalChange 读到 raw disk 后直接
    // 和 canonical lastSavedContent 比 → 不等 → 误判"外部修改"。
    // 修法:checkExternalChange 在 exact match 失败后,把 disk 也 canonicalize 再比。
    it('非 canonical 磁盘文件:打开保留 raw 原文,编辑后切窗口 focus 不误报外部修改', async () => {
      // 磁盘原文用 CRLF 行尾,打开时逐字节保留 raw,不做静默规范化
      const rawDisk = 'hello\r\n'
      const store = await setupOpenedFile(rawDisk, '/p.md')
      expect(store.dirty).toBe(false)
      expect(store.content).toBe(rawDisk)

      // 用户编辑
      store.setContent(store.content + 'edited')
      expect(store.dirty).toBe(true)

      // 切窗口再 focus:磁盘内容仍是 rawDisk(未保存)
      vi.mocked(readTextFile).mockResolvedValue(rawDisk)
      await store.checkExternalChange()

      // disk === lastSavedContent → 应早退,不弹 confirm
      expect(confirmAsk).not.toHaveBeenCalled()
      // 用户编辑保留
      expect(store.content).toContain('edited')
    })

    it('loadContent 切到新文件后,内容一致则不变脏', async () => {
      const store = useDocumentStore()
      store.init('')

      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPath('/p1')
      expect(store.dirty).toBe(false)
      expect(store.content).toBe('hello\n')
    })

    // 回归:多空行文件 + 输入空格再删除,不应该一直 dirty。
    // 根因是 markdownIO 的 round-trip(块级 `<br />` 占位公式 + PM 段落兄弟序列化)
    // 对多空行不是 identity:磁盘原文"X\n\n\n\n\n\n\n"经过 fromMarkdown→toMarkdown
    // 后变成"X\n\n\n\n\n"(丢 N),导致 PM canonical 与磁盘原文不等。
    // 修法:loadContent 时把磁盘内容走一遍 markdownIO,canonical 形式同时塞进
    // `content` 与 `lastSavedContent`,editor 后续 emit 是同 canonical,edit+revert 归零。
    it('多空行文件 load 后保留 raw 原文,type 再 delete 回到原状 → dirty=false', async () => {
      const store = useDocumentStore()
      store.init('')
      const disk = 'X\n\n\n\n\n\n\n\n' // 8 个 \n = 7 个视觉空行
      vi.mocked(readTextFile).mockResolvedValueOnce(disk)
      await store.openPath('/multi-blank.md')
      // load 时保留 raw 原文,不静默改写
      expect(store.dirty).toBe(false)
      expect(store.content).toBe(disk)

      // 编辑器在某空段输入空格 —— dirty=true
      store.setContent(disk.replace('\n\n', '\n\n '))
      expect(store.dirty).toBe(true)

      // 编辑器删掉空格(块级原文切片保真通过 PMNode.eq 还原为 disk)—— 与基线一致
      store.setContent(disk)
      expect(store.dirty).toBe(false)
    })
  })

  // 4. checkExternalChange 四分支
  describe('checkExternalChange 四分支', () => {
    it('a. disk === lastSavedContent(自己的写),忽略', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      // 模拟 save 已经把 baseline 推进到 'hello';disk 也读到 'hello' === lastSaved
      vi.mocked(readTextFile).mockResolvedValue('hello')

      const before = store.content
      await store.checkExternalChange()
      expect(store.content).toBe(before) // 没被重载
      expect(confirmAsk).not.toHaveBeenCalled()
    })

    it('b. disk === content(别人重写为同样内容),只刷新基线', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello world') // 真实编辑:content='hello world', lastSaved='hello'
      // disk 读到 'hello world' === content(但 !== lastSaved)
      vi.mocked(readTextFile).mockResolvedValue('hello world')

      await store.checkExternalChange()
      // baseline 被刷新到 'hello world' → dirty 清零
      expect(store.dirty).toBe(false)
      expect(confirmAsk).not.toHaveBeenCalled()
    })

    it('c. !dirty,disk 变化 → 静默重载,不弹确认', async () => {
      const store = await setupOpenedFile('hello\n', '/p.md')
      // dirty=false;disk 读到 'hello updated\n'(不同于 content/lastSaved)
      vi.mocked(readTextFile).mockResolvedValue('hello updated\n')

      await store.checkExternalChange()
      expect(store.content).toBe('hello updated\n')
      expect(store.dirty).toBe(false)
      expect(confirmAsk).not.toHaveBeenCalled()
    })

    it('d-同意. dirty,disk 变化 → 弹确认,同意则 reload', async () => {
      const store = await setupOpenedFile('hello\n', '/p.md')
      store.setContent('hello edited\n') // dirty=true
      vi.mocked(readTextFile).mockResolvedValue('hello updated\n')
      confirmAsk.mockResolvedValueOnce(true)
      await store.checkExternalChange()
      expect(store.content).toBe('hello updated\n')
      expect(confirmAsk).toHaveBeenCalledTimes(1)
    })

    it('d-拒绝. dirty,disk 变化 → 弹确认,拒绝则保留本地版本', async () => {
      const store = await setupOpenedFile('hello\n', '/p.md')
      store.setContent('hello edited\n') // dirty=true
      vi.mocked(readTextFile).mockResolvedValue('hello updated\n')
      confirmAsk.mockResolvedValueOnce(false)
      await store.checkExternalChange()
      expect(store.content).toBe('hello edited\n') // 本地版本保留
      expect(confirmAsk).toHaveBeenCalledTimes(1)
    })
  })
})
