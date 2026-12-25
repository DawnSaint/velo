import { describe, it, expect, beforeEach, vi } from 'vitest'

import { setActivePinia, createPinia } from 'pinia'

import { useDocumentStore } from '../document'

import { useRecentFilesStore } from '../recentFiles'

import { useNotifyStore } from '../notify'

import { useWorkspaceStore } from '../workspace'

import { useVersionHistoryStore } from '../versionHistory'

import { readTextFile, writeTextFile, watch, exists, readDir, remove, rename } from '@tauri-apps/plugin-fs'

import { save as saveDialog } from '@tauri-apps/plugin-dialog'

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

describe("document store: 保存 / 另存为 / 草稿", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 用 resetAllMocks 而不是 clearAllMocks:
    // 还会清掉 mockResolvedValueOnce 的队列,避免上一个测试的 queued value
    // 漏到下一个测试里(这是导致 4d 第二段、6b/6c 失败的根因)
    vi.resetAllMocks()
  })

  // 1. save() 写盘前推进 lastSavedContent,写盘抛错回滚
  describe('save()', () => {
    it('写盘成功:基线推进、dirty 清零', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello world') // 真实编辑
      expect(store.dirty).toBe(true)

      vi.mocked(writeTextFile).mockResolvedValueOnce()
      const ok = await store.save()

      expect(ok).toBe(true)
      expect(store.dirty).toBe(false)
    })

    it('写盘失败:基线回滚、dirty 恢复', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello world') // 真实编辑
      expect(store.dirty).toBe(true)

      vi.mocked(writeTextFile).mockRejectedValueOnce(new Error('disk full'))
      const ok = await store.save()

      expect(ok).toBe(false)
      expect(store.dirty).toBe(true) // 基线回滚 → 又变脏
    })

    it('写盘失败:弹 Toast 提示用户,错误原因写入消息体', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello world')

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      vi.mocked(writeTextFile).mockRejectedValueOnce(new Error('disk full'))

      const ok = await store.save()

      expect(ok).toBe(false)
      expect(errorSpy).toHaveBeenCalledTimes(1)
      // 消息体里要有原始原因
      const [body] = errorSpy.mock.calls[0]
      expect(String(body)).toContain('disk full')
      // toast 无 kind 选项,仅校验消息体
    })

    it('写盘成功:不弹错误提示', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello world')

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      vi.mocked(writeTextFile).mockResolvedValueOnce()

      const ok = await store.save()

      expect(ok).toBe(true)
      expect(errorSpy).not.toHaveBeenCalled()
    })
  })

  // 5. saveAs 路径切换时启停 fs.watch
  describe('saveAs() 路径切换', () => {
    it('用户取消另存为时,路径和监听都不变', async () => {
      const store = await setupOpenedFile('hello', '/old.md')

      const watchCallsBefore = vi.mocked(watch).mock.calls.length
      vi.mocked(saveDialog).mockResolvedValueOnce(null) // 用户取消
      const ok = await store.saveAs()

      expect(ok).toBe(false)
      expect(store.currentFilePath).toBe('/old.md')
      expect(vi.mocked(watch).mock.calls.length).toBe(watchCallsBefore) // 没启新 watch
    })


    it('另存为写盘失败:弹 Toast 提示用户', async () => {
      const store = await setupOpenedFile('hello', '/old.md')
      store.setContent('hello world') // 真实编辑,触发 dirty

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      vi.mocked(saveDialog).mockResolvedValueOnce('/new.md')
      vi.mocked(writeTextFile).mockRejectedValueOnce(new Error('permission denied'))

      const ok = await store.saveAs()

      expect(ok).toBe(false)
      expect(errorSpy).toHaveBeenCalledTimes(1)
      const [body] = errorSpy.mock.calls[0]
      expect(String(body)).toContain('permission denied')
    })

    // 回归:saveAs 写盘后到 startWatchOf 之前的窗口里,如果还挂着旧 watcher,
    // 旧路径的 notify-rs 事件触发 checkExternalChange 时,它读到的是新路径 +
    // 新 snapshot,会走 disk === lastSavedContent 直接 return,旧路径上的
    // 外部修改被静默吞掉。修复后必须先把旧 unwatch 调掉。
    it('saveAs:写盘后先 stopWatch(旧 unwatch 被调),再切路径(防竞态)', async () => {
      // 用 mockImplementation 接管 watch,每次返回可追踪的 unwatch fn
      // 跟 path 绑定,这样断言能区分"哪个 watcher 被停"
      const unwatchFns: Array<{ fn: any, path: string }> = []
      vi.mocked(watch).mockImplementation(async (path: any) => {
        const fn = vi.fn()
        unwatchFns.push({ fn, path: String(path) })
        return fn as any
      })

      const store = await setupOpenedFile('hello', '/old.md')
      // setupOpenedFile 内部走过的 watch 一定在 unwatchFns[0](loadContent 里的 startWatchOf)
      expect(unwatchFns.length).toBeGreaterThanOrEqual(1)
      const oldEntry = unwatchFns[0]
      expect(oldEntry.path).toBe('/old.md')
      expect(oldEntry.fn).not.toHaveBeenCalled() // 此时还没停

      vi.mocked(writeTextFile).mockResolvedValueOnce()
      vi.mocked(saveDialog).mockResolvedValueOnce('/new.md')

      await store.saveAs()

      // 关键断言:旧 unwatch 必须被调过
      expect(oldEntry.fn).toHaveBeenCalledTimes(1)
      // 新 watcher 也挂上了
      const newEntry = unwatchFns.at(-1)!
      expect(newEntry.path).toBe('/new.md')
      expect(newEntry.fn).not.toHaveBeenCalled() // 新 watcher 自己不该被立即停
      // 状态切到了新路径
      expect(store.currentFilePath).toBe('/new.md')
    })

    // 回归:锁定只读文档(readOnlyLocked)点另存为不应被静默拦截 —— 另存为写新路径,
    // 不覆盖只读源,且是只读锁文档唯一的"翻回可编辑"出口(状态栏 tooltip 承诺)。
    // 修复前 saveAsDoc 入口 `if (... || d.readOnlyLocked) return false` 直接吞掉,
    // 无弹窗无报错,路径/只读态都不变。
    it('saveAs:锁定只读文档正常弹窗 + 写盘 + 切路径 + 翻回可编辑', async () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('# readonly content', null, true)
      store.virtualFileName = 'readonly.md'
      expect(store.readOnlyLocked).toBe(true)
      expect(store.currentFilePath).toBeNull()

      vi.mocked(saveDialog).mockResolvedValueOnce('/workspace/copy.md')
      vi.mocked(writeTextFile).mockResolvedValueOnce()

      const ok = await store.saveAs()

      // 1. 走到了 dialog(没被静默拦截)
      expect(vi.mocked(saveDialog)).toHaveBeenCalledTimes(1)
      expect(ok).toBe(true)
      // 2. 写盘到用户挑的新路径,而非静默跳过(保留原始文本)
      expect(vi.mocked(writeTextFile)).toHaveBeenCalledWith('/workspace/copy.md', '# readonly content')
      // 3. 路径切换
      expect(store.currentFilePath).toBe('/workspace/copy.md')
      // 4. 翻回可编辑 + 清掉虚拟标题(标题改显示真实路径)
      expect(store.readOnlyLocked).toBe(false)
      expect(store.readOnly).toBe(false)
      expect(store.virtualFileName).toBeNull()
    })
  })

  // 6. confirmDiscardIfDirty 三态
  describe('confirmDiscardIfDirty() 三态', () => {
    it('干净时直接 true,不弹确认', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      const result = await store.confirmDiscardIfDirty()
      expect(result).toBe(true)
      expect(confirmAsk).not.toHaveBeenCalled()
    })

    it('脏 + 同意 → true', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello edited')
      confirmAsk.mockResolvedValueOnce(true)
      const result = await store.confirmDiscardIfDirty()
      expect(result).toBe(true)
    })

    it('脏 + 拒绝 → false', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello edited')
      confirmAsk.mockResolvedValueOnce(false)
      const result = await store.confirmDiscardIfDirty()
      expect(result).toBe(false)
    })
  })

  // 7. dirty 是 computed
  describe('dirty 是 computed', () => {
    it('setContent 改变后立刻反映;改回 baseline 后清零', () => {
      const store = useDocumentStore()
      store.init('hello')
      expect(store.dirty).toBe(false)

      store.setContent('hello world') // 真实编辑
      expect(store.dirty).toBe(true)

      store.setContent('hello') // 回到 baseline
      expect(store.dirty).toBe(false)
    })
  })

  // 8. 崩溃恢复草稿(Hot Exit,per-workspace)
  // 草稿按 workspace 隔离:saveCurrentDraft / saveAllDrafts 需要 activeWorkspaceRoot。
  // 启动恢复在 loadContentIntoTabs 里优先读草稿,有草稿则用草稿内容恢复(dirty=true)。
  describe('草稿(draft)管理', () => {
    /** 在测试中设置 workspace root,让草稿 IO 能正常走 */
    function setupWorkspace(root = '/test-ws') {
      const wsStore = useWorkspaceStore()
      wsStore.setActiveRoot(root)
    }

    it('saveCurrentDraft:clean 时直接 return,不调底层写盘', async () => {
      const store = useDocumentStore()
      store.init('hello')
      setupWorkspace()
      const writes = vi.mocked(writeTextFile)
      writes.mockClear()

      await store.saveCurrentDraft()
      expect(writes).not.toHaveBeenCalled()
    })

    it('saveCurrentDraft:无 workspace 时仍落盘到 fallback 目录', async () => {
      const store = useDocumentStore()
      store.init('')
      store.setContent('dirty content')
      // 不调 setupWorkspace → activeWorkspaceRoot 回退到 _no_workspace
      const writes = vi.mocked(writeTextFile)
      writes.mockClear()

      await store.saveCurrentDraft()
      expect(writes).toHaveBeenCalled()
      // 草稿路径中包含 drafts/ 子目录(fallback key 被 Base64 编码后不含 _no_workspace 原文)
      const calledPaths = writes.mock.calls.map(c => String(c[0]))
      const hit = calledPaths.some(p => p.includes('drafts/') && p.endsWith('.json.tmp'))
      expect(hit).toBe(true)
    })

    it('saveCurrentDraft:dirty 时写一份草稿到 appDataDir/drafts/{workspaceKey}/', async () => {
      const store = useDocumentStore()
      store.init('hello')
      store.setContent('hello world') // dirty
      setupWorkspace()
      const writes = vi.mocked(writeTextFile)
      writes.mockClear()

      await store.saveCurrentDraft()
      expect(writes).toHaveBeenCalled()
      // 写出路径里应包含 drafts/ 子目录(per-workspace)
      const calledPaths = writes.mock.calls.map(c => String(c[0]))
      const hit = calledPaths.some(p => p.includes('drafts/') && p.endsWith('.json.tmp'))
      expect(hit).toBe(true)
    })

    it('saveCurrentDraft:非 ASCII 路径下能正常落盘(回归 btoa 编码 bug)', async () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('你好', '/文档/笔记.md')
      store.setContent('你好世界') // dirty
      setupWorkspace()
      const writes = vi.mocked(writeTextFile)
      writes.mockClear()

      await store.saveCurrentDraft()

      expect(writes).toHaveBeenCalled()
      const calledPaths = writes.mock.calls.map(c => String(c[0]))
      const hit = calledPaths.some(p => p.includes('file-') && p.endsWith('.json.tmp'))
      expect(hit).toBe(true)
    })

    it('saveCurrentDraft:同一路径两次 dirty,落盘 id 稳定(原地覆盖)', async () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('v1', '/文档/v.md')
      store.setContent('v1-edited') // dirty
      setupWorkspace()
      const writes = vi.mocked(writeTextFile)
      writes.mockClear()
      await store.saveCurrentDraft()
      const firstPaths = writes.mock.calls.map(c => String(c[0]))

      store.setContent('v1-edited-again')
      writes.mockClear()
      await store.saveCurrentDraft()
      const secondPaths = writes.mock.calls.map(c => String(c[0]))

      const finalOf = (paths: string[]) => paths.find(p => !p.endsWith('.tmp')) ?? ''
      expect(finalOf(firstPaths)).toBe(finalOf(secondPaths))
    })

    it('saveCurrentDraft:不同 workspace 下同一文件草稿路径不同', async () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('base', '/same.md')
      store.setContent('window one')
      setupWorkspace('/ws-a')
      const writes = vi.mocked(writeTextFile)
      writes.mockClear()
      await store.saveCurrentDraft()
      const firstPath = writes.mock.calls.map(c => String(c[0])).find(p => p.endsWith('.json.tmp')) ?? ''

      setupWorkspace('/ws-b')
      writes.mockClear()
      await store.saveCurrentDraft()
      const secondPath = writes.mock.calls.map(c => String(c[0])).find(p => p.endsWith('.json.tmp')) ?? ''

      // 草稿文件名相同(file-{id}),但目录不同(per-workspace)
      expect(firstPath).not.toBe(secondPath)
    })
  })

    // 阻塞 #2:CLI 启动 / cli-args 走 openPath 失败时用户必须能看到反馈。
    // 之前 readTextFile 抛错会冒泡成 unhandled rejection(那两处都是 void openPath(...)),
    // 用户看到"启动正常但文件不存在",根本不知道发生了什么。
    it('openPath 读文件失败:弹 Toast 提示,不调 loadContent(不污染状态)', async () => {
      const store = useDocumentStore()
      store.init('keep this') // 已有内容 / path
      const before = store.content
      const pathBefore = store.currentFilePath

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      vi.mocked(readTextFile).mockRejectedValueOnce(new Error('No such file'))

      // 不应抛
      await expect(store.openPath('/missing.md')).resolves.toBe(false)

      expect(errorSpy).toHaveBeenCalledTimes(1)
      const [body] = errorSpy.mock.calls[0]
      expect(String(body)).toContain('/missing.md')
      expect(String(body)).toContain('No such file')

      // 关键:loadContent 没被调 → 状态保持
      expect(store.content).toBe(before)
      expect(store.currentFilePath).toBe(pathBefore)
    })

    it('openPath 成功:不弹错误提示', async () => {
      const store = useDocumentStore()
      store.init('keep this')

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      vi.mocked(readTextFile).mockResolvedValueOnce('new content')

      const ok = await store.openPath('/new.md')

      expect(ok).toBe(true)
      expect(errorSpy).not.toHaveBeenCalled()
      expect(store.content).toBe('new content')
      expect(store.currentFilePath).toBe('/new.md')
      expect(useRecentFilesStore().entries.map(e => e.path)).toEqual(['/new.md'])
    })

    it('save() 成功后会清掉当前文档的草稿(走 clearCurrentDraft)', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello world')
      // 把底层 IO 写权限都打开
      vi.mocked(writeTextFile).mockResolvedValue()
      const { remove, exists } = await import('@tauri-apps/plugin-fs')
      vi.mocked(exists).mockResolvedValue(true)
      vi.mocked(remove).mockResolvedValue()

      // clearDraftForDoc 需要 activeWorkspaceRoot; mock workspace store
      const wsStore = useWorkspaceStore()
      wsStore.setActiveRoot('/test-ws')

      await store.save()
      // remove 至少要调一次(删草稿)
      expect(vi.mocked(remove)).toHaveBeenCalled()
    })

    it('无变化时 save() 跳过写盘 + 快照(不生成空 diff 历史条目)', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      // 不 setContent → content === lastSavedContent → clean
      expect(store.dirty).toBe(false)

      // 清掉 setupOpenedFile 期间 recentFiles 落盘等对 writeTextFile 的调用
      vi.mocked(writeTextFile).mockClear()
      vi.mocked(writeTextFile).mockResolvedValue()
      const ok = await store.save()

      // 成功返回;writeTextFile 不应以文档路径 /p.md 被调用(无变化 early return)
      expect(ok).toBe(true)
      const docWrites = vi.mocked(writeTextFile).mock.calls.filter(
        ([p]) => String(p) === '/p.md',
      )
      expect(docWrites).toHaveLength(0)
    })

    // 自动保存快照合并:判断已下沉到 persistence 层(读磁盘),不依赖 UI 缓存。
    // 旧实现用 versionHistoryStore.snapshotsByFile 判断,而该缓存只在打开版本
    // 历史面板时才填充 → 面板未打开 / 重启 / 换文件期间合并静默失效。
    function mockDiskSnapshots(snaps: Array<{
      id: string
      content: string
      savedAt: number
      trigger: 'manual' | 'auto' | 'blur'
    }>) {
      const snapshots = snaps.map(s => ({ version: 1, filePath: '/p.md', ...s }))
      vi.mocked(exists).mockResolvedValue(true)
      vi.mocked(readDir).mockImplementation(async p => {
        if (!String(p).startsWith('/appData/versions/')) return [] as any
        return snapshots.map(s => ({ name: `${s.id}.json` })) as any
      })
      vi.mocked(readTextFile).mockImplementation(async p => {
        const id = (String(p).split('/').pop() ?? '').replace(/\.json$/, '')
        return JSON.stringify(snapshots.find(s => s.id === id) ?? {})
      })
      vi.mocked(remove).mockResolvedValue()
      vi.mocked(rename).mockResolvedValue()
      vi.mocked(writeTextFile).mockResolvedValue()
      return snapshots
    }

    it('auto 保存回到合并起点:只删旧快照不写新快照(无变化条目不进历史)', async () => {
      // 初始状态对应磁盘上最近一次 auto 保存(content='hello!')
      const store = await setupOpenedFile('hello!', '/p.md')
      const vhStore = useVersionHistoryStore()
      const wsStore = useWorkspaceStore()
      wsStore.setActiveRoot('/test-ws')

      const now = Date.now()
      // 磁盘真相:最新一条 auto(content='hello!'),其前一条 manual 是合并基线(content='hello')
      const snaps = mockDiskSnapshots([
        { id: 'auto-1', content: 'hello!', savedAt: now, trigger: 'auto' },
        { id: 'manual-baseline', content: 'hello', savedAt: now - 200_000, trigger: 'manual' },
      ])
      // 面板缓存与磁盘一致,验证同步逻辑
      vhStore.snapshotsByFile.set('/p.md', snaps)

      // 用户改回 'hello' → 新内容与合并基线相同 → 回到合并起点
      store.setContent('hello')
      store.saveMode = 'auto'
      vi.mocked(writeTextFile).mockClear()
      await store.save('auto')

      // 磁盘:删掉旧 auto 快照,没有写新的 .json.tmp
      expect(vi.mocked(remove).mock.calls.some(([p]) => String(p).endsWith('auto-1.json'))).toBe(true)
      expect(vi.mocked(writeTextFile).mock.calls.some(([p]) => String(p).endsWith('.json.tmp'))).toBe(false)
      // 缓存:只剩 manual 基线
      const cached = vhStore.snapshotsByFile.get('/p.md')!
      expect(cached).toHaveLength(1)
      expect(cached[0].id).toBe('manual-baseline')
    })

    it('版本历史面板未打开(缓存为空)时,auto 保存仍按磁盘快照合并', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      const wsStore = useWorkspaceStore()
      wsStore.setActiveRoot('/test-ws')

      const now = Date.now()
      // 磁盘上有一条 30 秒前的 auto 快照,落在 5 分钟合并窗口内
      mockDiskSnapshots([
        { id: 'auto-1', content: 'hello!', savedAt: now - 30_000, trigger: 'auto' },
        { id: 'manual-baseline', content: 'hello', savedAt: now - 200_000, trigger: 'manual' },
      ])
      // 关键:不预置 snapshotsByFile。旧实现在这一步会因 latest=undefined 跳过合并
      expect(useVersionHistoryStore().snapshotsByFile.has('/p.md')).toBe(false)

      store.setContent('hello world')
      store.saveMode = 'auto'
      vi.mocked(writeTextFile).mockClear()
      await store.save('auto')

      // 旧 auto 被删(合并生效),且只写了一份新快照
      expect(vi.mocked(remove).mock.calls.some(([p]) => String(p).endsWith('auto-1.json'))).toBe(true)
      const snapshotWrites = vi.mocked(writeTextFile).mock.calls.filter(([p]) => String(p).endsWith('.json.tmp'))
      expect(snapshotWrites).toHaveLength(1)
      // 新快照是累积后的内容,而不是又一条碎片
      expect(String(snapshotWrites[0][1])).toContain('hello world')
    })
})
