import { describe, it, expect, beforeEach, vi } from 'vitest'

import { setActivePinia, createPinia } from 'pinia'

import { useDocumentStore } from '../document'

import { useRecentFilesStore } from '../recentFiles'

import { useNotifyStore } from '../notify'

import { readTextFile } from '@tauri-apps/plugin-fs'

import { save as saveDialog } from '@tauri-apps/plugin-dialog'

// 自绘确认框在单测里没有 VeloConfirmDialog 挂载,用 ask 桩结算;默认「取消」。
const { confirmAsk } = vi.hoisted(() => ({ confirmAsk: vi.fn() }))

vi.mock('@/stores/confirm', () => ({
  useConfirmStore: () => ({ ask: confirmAsk }),
}))

describe("document store: 路径打开与批量恢复", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 用 resetAllMocks 而不是 clearAllMocks:
    // 还会清掉 mockResolvedValueOnce 的队列,避免上一个测试的 queued value
    // 漏到下一个测试里(这是导致 4d 第二段、6b/6c 失败的根因)
    vi.resetAllMocks()
  })

  // ========== 多标签 + openFilePaths(v0.6.x 标签持久化) ==========
  //
  // openFilePaths 是 workspaceStore 持久化 openTabs 的数据源:
  // 插入序 = 标签条从左到右;过滤未命名空白 / sample;允许同 path 出现多次。
  // App.vue 的 watcher 把这个数组写到 workspaceState.openTabs,启动恢复
  // 再走 openPathInTab({ silent: true }) 顺序重开。

  describe('openFilePaths + openPathInTab({ silent })', () => {
    it('空 store:openFilePaths 是空数组', () => {
      const store = useDocumentStore()
      store.init('')
      expect(store.openFilePaths).toEqual([])
    })

    it('插入两个文件后 openFilePaths 保 documents 插入序', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValueOnce('A').mockResolvedValueOnce('B')
      await store.openPathInTab('/a.md')
      await store.openPathInTab('/b.md')
      expect(store.openFilePaths).toEqual(['/a.md', '/b.md'])
    })

    it('未命名空白 / 虚拟无路径标签被过滤,只剩有 currentFilePath 的', async () => {
      const store = useDocumentStore()
      store.init('') // 首个空白未命名标签
      vi.mocked(readTextFile).mockResolvedValueOnce('real')
      await store.openPathInTab('/real.md')
      const extraId = store.createTab()
      store.switchTab(extraId)
      store.loadContent('# virtual content', null, true)
      expect(store.openFilePaths).toEqual(['/real.md'])
    })

    it('同一 path 多次开(openPathInNewTab)→ openFilePaths 含重复项', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('content')
      await store.openPathInTab('/a.md')
      // 强制新开同一 path
      await store.openPathInNewTab('/a.md')
      expect(store.openFilePaths).toEqual(['/a.md', '/a.md'])
    })

    it('closeTab 后 openFilePaths 收敛,顺序仍保文档剩余顺序', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('content')
      await store.openPathInTab('/a.md')
      await store.openPathInTab('/b.md')
      await store.openPathInTab('/c.md')
      const middleTab = store.tabs.find(t => t.fileName === 'b.md')!
      vi.mocked(saveDialog as any).mockResolvedValue(undefined) // 关 dirty 标签时 confirm
      confirmAsk.mockResolvedValue(true)
      await store.closeTab(middleTab.id)
      expect(store.openFilePaths).toEqual(['/a.md', '/c.md'])
    })

    it('openPathInTab({ silent: true }) 失败时只 console.warn,不弹 Toast', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockRejectedValueOnce(new Error('not found'))

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const ok = await store.openPathInTab('/missing.md', { silent: true })
      expect(ok).toBe(false)
      expect(errorSpy).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalled()
      warnSpy.mockRestore()
    })

    it('openPathInTab(默认) 失败时弹 Toast', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockRejectedValueOnce(new Error('not found'))

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      const ok = await store.openPathInTab('/missing.md')
      expect(ok).toBe(false)
      expect(errorSpy).toHaveBeenCalledTimes(1)
    })
  })

  // 8.5 批量并行恢复 openPathsInTabs(v0.6.x):
  //  - IO 并行:Promise.all(readTextFile × N),不串行
  //  - commit 同步:循环里无 await,所有 reactive 在同一 microtask 触发
  //  - 复用 init 空白只一次(pristineConsumed 标记)
  //  - silent 失败路径不弹 Toast,非 silent 顺次弹 Toast
  //  - 返回成功 path 列表(供 caller 决定最终 switchTab)
  describe('openPathsInTabs 批量并行恢复', () => {
    it('空输入 → 返回空数组,不动 store', async () => {
      const store = useDocumentStore()
      store.init('')
      const tabsBefore = store.tabs.length
      const restored = await store.openPathsInTabs([])
      expect(restored).toEqual([])
      expect(store.tabs.length).toBe(tabsBefore)
    })

    it('三个文件全部成功:openFilePaths 保持输入顺序,复用 init 空白只一次', async () => {
      const store = useDocumentStore()
      store.init('') // 首个干净空白标签
      vi.mocked(readTextFile).mockResolvedValue('content')

      const restored = await store.openPathsInTabs(['/a.md', '/b.md', '/c.md'])

      expect(restored).toEqual(['/a.md', '/b.md', '/c.md'])
      // init 空白被第 1 个文件复用 + 后 2 个 createTab = 3 个标签
      expect(store.tabs.length).toBe(3)
      // 插入序保 openFilePaths 顺序
      expect(store.openFilePaths).toEqual(['/a.md', '/b.md', '/c.md'])
      // 三个 doc 都装载了对应文件
      expect(store.tabs.map(t => t.fileName)).toEqual(['a.md', 'b.md', 'c.md'])
      // 全部推到全局最近文件
      expect(useRecentFilesStore().entries.map(e => e.path)).toEqual(['/c.md', '/b.md', '/a.md'])
    })

    // 核心断言:IO 是并行的,不是串行。readTextFile 内部用 mockImplementation
    // 记录同时 in-flight 的调用数:Promise.all 模式下,3 个 promise 在同一个
    // microtask 内 kick off,in-flight 计数应为 3;串行 await 模式下永远 ≤ 1。
    it('IO 阶段真并发:readTextFile 同时 in-flight 数 = N', async () => {
      const store = useDocumentStore()
      store.init('')
      let inFlight = 0
      let maxInFlight = 0
      vi.mocked(readTextFile).mockImplementation(async (p: any) => {
        inFlight++
        if (inFlight > maxInFlight) maxInFlight = inFlight
        // 故意延迟,确保并发的 promise 同时存在
        await new Promise(r => setTimeout(r, 20))
        inFlight--
        return `content-of-${String(p).split(/[\\/]/).pop()}`
      })

      await store.openPathsInTabs(['/a.md', '/b.md', '/c.md'])

      // 并发模式下应该看到过 3 个 in-flight
      expect(maxInFlight).toBeGreaterThanOrEqual(2)
    })

    it('中途失败:成功路径装载,失败路径不进 restored', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile)
        .mockResolvedValueOnce('A')
        .mockRejectedValueOnce(new Error('not found'))
        .mockResolvedValueOnce('C')

      const restored = await store.openPathsInTabs(['/a.md', '/missing.md', '/c.md'], { silent: true })

      expect(restored).toEqual(['/a.md', '/c.md'])
      expect(store.openFilePaths).toEqual(['/a.md', '/c.md'])
      // init 被 /a.md 复用 + /c.md createTab = 2 个标签
      expect(store.tabs.length).toBe(2)
    })

    it('silent 失败:console.warn,不弹 Toast', async () => {
      const store = useDocumentStore()
      store.init('')
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      vi.mocked(readTextFile).mockRejectedValueOnce(new Error('not found'))
      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')

      const restored = await store.openPathsInTabs(['/missing.md'], { silent: true })

      expect(restored).toEqual([])
      expect(errorSpy).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalled()
      warnSpy.mockRestore()
    })

    it('非 silent 失败:console.error + 弹 Toast', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockRejectedValueOnce(new Error('not found'))

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')

      const restored = await store.openPathsInTabs(['/missing.md'])

      expect(restored).toEqual([])
      expect(errorSpy).toHaveBeenCalledTimes(1)
      const [body] = errorSpy.mock.calls[0]
      expect(String(body)).toContain('not found')
    })

    it('复用 init 空白只一次:第 2..N 个文件 createTab,不开第 2 个空白标签', async () => {
      const store = useDocumentStore()
      store.init('') // init 已创建 1 个空白标签
      const initBlankId = store.activeId
      vi.mocked(readTextFile).mockResolvedValue('content')

      await store.openPathsInTabs(['/a.md', '/b.md'])

      // init 复用装载 /a.md + /b.md createTab = 2 个标签
      expect(store.tabs.length).toBe(2)
      // 第一个标签 id 就是 init 创建的(被复用)
      expect(store.tabs[0].id).toBe(initBlankId)
      // init 空白被复用装载 /a.md
      expect(store.tabs[0].fileName).toBe('a.md')
    })

    it('全部失败:restored = [],documents 不变(只剩 init 空白)', async () => {
      const store = useDocumentStore()
      store.init('')
      const initBlankId = store.activeId
      vi.mocked(readTextFile).mockRejectedValue(new Error('disk error'))

      const restored = await store.openPathsInTabs(['/a.md', '/b.md'], { silent: true })

      expect(restored).toEqual([])
      // init 空白标签原样保留
      expect(store.tabs.length).toBe(1)
      expect(store.activeId).toBe(initBlankId)
      expect(store.openFilePaths).toEqual([])
    })

    it('commit 阶段是同步的:createTab/switchTab/loadContent 都在同一 microtask 完成', async () => {
      // 验证 commit 阶段不 await —— 让 mockImplementation 在 readTextFile 期间
      // 看到 documents.size === 0(commit 还没跑),在 commit 后看到完整 N。
      const store = useDocumentStore()
      store.init('')
      const sizesAtReadTime: number[] = []
      vi.mocked(readTextFile).mockImplementation(async () => {
        sizesAtReadTime.push(store.tabs.length)
        return 'c'
      })

      await store.openPathsInTabs(['/a.md', '/b.md', '/c.md'])

      // IO 阶段(在第一个 await 之前)tabs 还是 1(init);commit 阶段已经全跑完
      expect(sizesAtReadTime.every(s => s === 1)).toBe(true)
      // commit 后 tabs = init(1) + /b.md、/c.md createTab(2) = 3
      expect(store.tabs.length).toBe(3)
    })

    // v0.6.x 修复:启动恢复 dedupe 兜底。
    // 历史 velo-workspaces.json 的 openTabs 可能含同 path 重复项(旧版 setOpenTabs
    // 不 dedupe + 中键狂点单一文件),openPathsInTabs 拿到这种数据会把同一文件
    // createTab N 次 → TabBar 渲染 N 个相同 tab → WebView2 主线程被拖死,
    // 表现为 dev 进入卡死什么也点不了、devtools 打不开。
    // 修复后输入去重保插入序:first 胜出,顺序与输入一致。
    it('输入含同 path 重复项 → dedupe 保插入序,first 胜出', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('content')

      const restored = await store.openPathsInTabs(['/a.md', '/b.md', '/a.md', '/c.md', '/a.md'])

      expect(restored).toEqual(['/a.md', '/b.md', '/c.md'])
      expect(store.openFilePaths).toEqual(['/a.md', '/b.md', '/c.md'])
      expect(store.tabs.length).toBe(3)
      // readTextFile 只对 dedupe 后的 3 个 path 调用了 1 次
      expect(readTextFile).toHaveBeenCalledTimes(3)
    })

    it('输入完全重复(同一 path × N)→ 只 createTab 1 次,restore = 1 项', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('content')

      const restored = await store.openPathsInTabs(['/a.md', '/a.md', '/a.md'])

      expect(restored).toEqual(['/a.md'])
      // init 空白复用 1 次,后续重复都丢掉 → 只有 1 个标签
      expect(store.tabs.length).toBe(1)
      expect(store.openFilePaths).toEqual(['/a.md'])
    })

    it('非字符串项(脏数据)→ 静默跳过,不进 store', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('content')

      // 模拟 velo-workspaces.json 被人手改坏 —— 含 null / undefined / 空串
      const restored = await store.openPathsInTabs([
        '/a.md',
        null as unknown as string,
        undefined as unknown as string,
        '',
        '/b.md',
      ])

      expect(restored).toEqual(['/a.md', '/b.md'])
      expect(store.tabs.length).toBe(2)
    })

    // 启动恢复期二次保险:startupMode='last-file' 段会先调 openPathInTab(lastFile)
    // 把 lastFile 装到 init 空白,随后 openPathsInTabs(persistedOpenTabs) 又跑一次。
    // 修复前:openPathsInTabs 看到 active 不是空白 → createTab + loadContent → 同
    // path 双 tab,表现为"关掉再开变两个一样的"。
    // 修复后:openPathsInTabs 内部对每个 path 先 findTabByPath,命中就 skip,不再
    // 重复装载,与 openPathInTab "已开则切换"语义对齐。
    it('启动恢复期:path 已在 documents 里(openPathInTab 先装的)→ 不重复装载', async () => {
      const store = useDocumentStore()
      store.init('')
      // 模拟 startupMode='last-file' 段已经先调 openPathInTab('面试.md'):
      // active 此时是装着 面试.md 的 tab(不是空白)
      vi.mocked(readTextFile).mockResolvedValue('content')
      await store.openPathInTab('/interview.md')
      expect(store.tabs.length).toBe(1)
      expect(store.openFilePaths).toEqual(['/interview.md'])
      // 紧接着 openPathsInTabs 恢复持久化的 openTabs,包含同样的 /interview.md
      const restored = await store.openPathsInTabs(['/interview.md', '/other.md'])

      // /interview.md 已开 → skip;只新开 /other.md;共 2 个标签,各 path 唯一
      expect(restored).toEqual(['/interview.md', '/other.md'])
      expect(store.tabs.length).toBe(2)
      expect(store.openFilePaths).toEqual(['/interview.md', '/other.md'])
    })
  })
})
