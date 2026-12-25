import { describe, it, expect, beforeEach, vi } from 'vitest'

import { setActivePinia, createPinia } from 'pinia'

import { useDocumentStore } from '../document'

import { useEditorStore } from '../editor'

import { useRecentFilesStore } from '../recentFiles'

import { useNotifyStore } from '../notify'

import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'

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

describe("document store: 多标签管理", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 用 resetAllMocks 而不是 clearAllMocks:
    // 还会清掉 mockResolvedValueOnce 的队列,避免上一个测试的 queued value
    // 漏到下一个测试里(这是导致 4d 第二段、6b/6c 失败的根因)
    vi.resetAllMocks()
  })

  // 6.5 focusRequestToken:newDoc 的显式切换意图 hint
  // 让 EditorInner 第二条 watch 能在"content 已是 ''"的二次新建路径上
  // 强制 focus 进编辑器(否则 Vue modelValue watch 因 reference-equal 不触发)。
  describe('newDoc() 显式 focus hint(focusRequestToken)', () => {
    it('首次 newDoc:token 从 0 → 1,且 content 跟初始不同(loadContent 真跑了)', async () => {
      // 注:content 的精确值由 markdownIO canonical 决定(loadContent 走
      // toMarkdown(fromMarkdown(c,...)),空文档的 canonical 是 ''),
      // 不是 newDoc 的契约。这里用 "不等于 init 的内容" 更稳。
      const store = useDocumentStore()
      store.init('hello world')
      expect(store.focusRequestToken).toBe(0)
      expect(store.content).toBe('hello world')

      await store.newDoc()

      expect(store.focusRequestToken).toBe(1)
      expect(store.content).not.toBe('hello world')
    })

    it('连续 newDoc(content 已是空 canonical 不变):token 仍递增,这是 fix 的核心', async () => {
      // 复现"功能栏新建后再点一次新建不 focus"的根因:
      // init('') 后 content 已是空 canonical '',Vue modelValue watch 因 reference-equal
      // 不触发;focusRequestToken 必须独立提供"用户明确切换"的信号让 EditorInner 第二条
      // watch 能跑。空文档 canonical 形式在 content.value 已经存在正是前提。
      const store = useDocumentStore()
      store.init('')
      store.loadContent('', null)
      const baseline = store.content
      expect(baseline).toBe('') // 空文档 canonical 是 ''
      expect(store.focusRequestToken).toBe(0)

      await store.newDoc()
      expect(store.focusRequestToken).toBe(1)
      expect(store.content).toBe(baseline)

      // 关键:第二次 newDoc 时 content 没变,token 必须递增
      await store.newDoc()
      expect(store.focusRequestToken).toBe(2)
      expect(store.content).toBe(baseline)
    })

    it('多标签:newDoc 不弹脏盘确认(新标签不打扰活动标签),活动脏盘标签保留', async () => {
      const store = await setupOpenedFile('hello', '/p.md')
      store.setContent('hello edited') // /p.md 标签 dirty
      confirmAsk.mockClear()

      const before = store.focusRequestToken

      await store.newDoc()

      // 新标签创建 → token 递增(不再因脏盘确认而早退)
      expect(store.focusRequestToken).toBe(before + 1)
      // 多标签:newDoc 开新标签,不弹当前标签的脏盘确认
      expect(confirmAsk).not.toHaveBeenCalled()
      // /p.md 标签仍在且仍 dirty(未被新标签覆盖)
      const pId = store.findTabByPath('/p.md')
      expect(pId).toBeTruthy()
      const pTab = store.tabs.find(t => t.id === pId)
      expect(pTab?.dirty).toBe(true)
    })

    it('init / loadContent 不动 token —— 只有 newDoc 是"显式意图切换"信号', async () => {
      const store = useDocumentStore()
      store.init('') // 启动期 init
      expect(store.focusRequestToken).toBe(0)

      // 打开文件不该 bump token(沿用 openFocus 默认规则,不抢焦点)
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPath('/a.md')
      expect(store.focusRequestToken).toBe(0)
    })
  })

  // 6.7 文件树↔标签联动:v0.6.0,click 复用 / middle-click 强制新开
  //  - openPathInTab:已开 → 切到该标签;未开 → 新开(走现有逻辑)
  //  - openPathInNewTab:**始终**新开,即便 path 已被打开过(中键点击)
  describe('文件树↔标签联动(openPathInTab / openPathInNewTab)', () => {
    it('openPathInTab:未开 path → 新开标签并激活', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValueOnce('hello\n')

      await store.openPathInTab('/a.md')

      expect(store.tabs.length).toBe(1)
      expect(store.activeId).toBe(store.tabs[0].id)
      expect(store.currentFilePath).toBe('/a.md')
      expect(store.content).toBe('hello\n')
    })

    it('openPathInTab:已开 path → 切到该标签,不复用(只有一个标签承载该 path)', async () => {
      const store = useDocumentStore()
      store.init('')
      // 打开两次 /a.md
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPathInTab('/a.md')
      const firstId = store.activeId

      // 第二次 openPathInTab 同 path → 切回,不开新标签
      await store.openPathInTab('/a.md')

      expect(store.tabs.length).toBe(1)
      expect(store.activeId).toBe(firstId)
    })

    // 核心:中键点击的差异化语义
    it('openPathInNewTab:已开 path → 仍新开一个独立标签(两个标签同 path)', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPathInNewTab('/a.md')
      const firstId = store.activeId

      // 第二次 openPathInNewTab 同 path → 再开一个
      await store.openPathInNewTab('/a.md')
      const secondId = store.activeId

      expect(store.tabs.length).toBe(2)
      expect(secondId).not.toBe(firstId) // 不同标签
      expect(store.activeId).toBe(secondId) // 新标签激活
      // 两个标签都装载 /a.md
      expect(store.tabs.map(t => t.fileName)).toEqual(['a.md', 'a.md'])
    })

    it('openPathInNewTab:连续两次 → 两个独立标签,各自 baseline 独立', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPathInNewTab('/a.md')
      const firstId = store.activeId
      // 第一个标签编辑 → dirty
      store.setContent('hello world\n')

      // 第二次开 /a.md → 新标签,clean(独立 baseline)
      await store.openPathInNewTab('/a.md')
      const secondId = store.activeId

      expect(firstId).not.toBe(secondId)
      // 第一个标签应仍是 dirty(它的 baseline 没变)
      const firstTab = store.tabs.find(t => t.id === firstId)
      expect(firstTab?.dirty).toBe(true)
      // 当前活动的新标签 clean(刚装载)
      expect(store.dirty).toBe(false)
    })

    it('openPathInNewTab:活动标签是干净空白 → 复用该标签,不再叠新空白标签', async () => {
      const store = useDocumentStore()
      store.init('') // 启动期空白标签 = 干净空白
      vi.mocked(readTextFile).mockResolvedValueOnce('hello\n')

      await store.openPathInNewTab('/a.md')

      // init 时已有一个空白标签;openPathInNewTab 应复用,不再 createTab
      expect(store.tabs.length).toBe(1)
      expect(store.currentFilePath).toBe('/a.md')
    })

    it('openPathInNewTab:读盘失败 → 弹 Toast,不创建空标签', async () => {
      const store = useDocumentStore()
      store.init('') // 干净空白标签
      const tabsBefore = store.tabs.length

      const notify = useNotifyStore()
      const errorSpy = vi.spyOn(notify, 'error')
      vi.mocked(readTextFile).mockRejectedValueOnce(new Error('No such file'))

      const ok = await store.openPathInNewTab('/missing.md')

      expect(ok).toBe(false)
      expect(errorSpy).toHaveBeenCalledTimes(1)
      // 不污染状态:没创建新空白标签,干净空白还在
      expect(store.tabs.length).toBe(tabsBefore)
      expect(store.currentFilePath).toBeNull()
    })

    it('openPathInNewTab:成功 → 推到全局最近文件', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValueOnce('hello\n')

      await store.openPathInNewTab('/a.md')

      expect(useRecentFilesStore().entries.map(e => e.path)).toEqual(['/a.md'])
    })

    it('openPathInNewTab:活动标签 dirty 时不弹脏盘确认(新开标签不打扰原活动标签)', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPathInNewTab('/a.md')
      // 编辑 /a.md 标签
      store.setContent('hello world\n')
      expect(store.dirty).toBe(true)

      confirmAsk.mockClear()
      vi.mocked(readTextFile).mockResolvedValueOnce('other\n')

      // 中键点击 /other.md → 新开标签,不弹脏盘确认
      await store.openPathInNewTab('/other.md')

      expect(confirmAsk).not.toHaveBeenCalled()
      // /a.md 标签仍在且 dirty
      const aId = store.findTabByPath('/a.md')
      const aTab = store.tabs.find(t => t.id === aId)
      expect(aTab?.dirty).toBe(true)
    })
  })

  // 7. reorderTabs 拖拽重排(v0.6.x)
  // 纯 in-memory 保插入序;DocState 引用不动 → 编辑器缓存(pmState/cmState/scrollTop)
  // 不会随重排失效;activeId 也不动。
  describe('reorderTabs 拖拽重排', () => {
    /** 起三个标签 a / b / c(全 mock readTextFile 让 openPathInTab 走装载路径) */
    async function setupThreeTabs() {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPathInTab('/a.md')
      const a = store.activeId
      await store.openPathInTab('/b.md')
      const b = store.activeId
      await store.openPathInTab('/c.md')
      const c = store.activeId
      return { store, ids: { a, b, c } }
    }

    it('把 fromId 标签移到 toId 标签 before 位置', async () => {
      const { store, ids } = await setupThreeTabs()
      store.reorderTabs(ids.c, ids.a, 'before')
      expect(store.tabs.map(t => t.id)).toEqual([ids.c, ids.a, ids.b])
    })

    it('把 fromId 标签移到 toId 标签 after 位置', async () => {
      const { store, ids } = await setupThreeTabs()
      store.reorderTabs(ids.a, ids.c, 'after')
      expect(store.tabs.map(t => t.id)).toEqual([ids.b, ids.c, ids.a])
    })

    it('fromId === toId → no-op,顺序不变', async () => {
      const { store, ids } = await setupThreeTabs()
      const before = store.tabs.map(t => t.id)
      store.reorderTabs(ids.b, ids.b, 'before')
      expect(store.tabs.map(t => t.id)).toEqual(before)
    })

    it('重排后 activeId 切到被拖的 fromId(用户期望拖完继续编辑刚拖的文档)', async () => {
      const { store, ids } = await setupThreeTabs()
      store.switchTab(ids.b)
      expect(store.activeId).toBe(ids.b)
      store.reorderTabs(ids.b, ids.a, 'before')
      // 拖完 → 激活变成 fromId
      expect(store.activeId).toBe(ids.b)
      // tabs 顺序反映重排
      expect(store.tabs.map(t => t.id)).toEqual([ids.b, ids.a, ids.c])
    })

    it('拖动一个非活动 tab 后,该 tab 变成活动', async () => {
      const { store, ids } = await setupThreeTabs()
      // 当前 active = c(最后一次 openPathInTab 激活的)
      expect(store.activeId).toBe(ids.c)
      store.reorderTabs(ids.a, ids.c, 'before')
      // a 被拖动 → 变成活动
      expect(store.activeId).toBe(ids.a)
      // a 从 0 移到 c(原本 idx=2)之前 → 顺序 [b, a, c]
      expect(store.tabs.map(t => t.id)).toEqual([ids.b, ids.a, ids.c])
    })

    it('保 DocState 引用(同一个 Map value 不被替换,编辑器缓存不丢)', async () => {
      const { store, ids } = await setupThreeTabs()
      const aDocBefore = store.documents.get(ids.a)
      store.reorderTabs(ids.c, ids.a, 'before')
      const aDocAfter = store.documents.get(ids.a)
      expect(aDocAfter).toBe(aDocBefore) // 同一引用
    })

    it('未知 id → no-op,不抛错', async () => {
      const { store, ids } = await setupThreeTabs()
      const before = store.tabs.map(t => t.id)
      // 任一 id 不存在
      store.reorderTabs('nope', ids.a, 'before')
      store.reorderTabs(ids.a, 'nope', 'after')
      store.reorderTabs('nope', 'also-nope', 'before')
      expect(store.tabs.map(t => t.id)).toEqual(before)
    })
  })

  // 8. 批量关闭(标签右键菜单 v0.6.x):
  //  - closeOtherTabs / closeTabsToRight / closeSavedTabs / closeAllTabs / saveTabById
  //  - dirty 标签逐个 confirm;任一取消 → return false,后续标签原样保留
  //  - 活动标签切换语义对齐 closeTab(关掉自身才切相邻,否则不动 activeId)
  describe('批量关闭(标签右键菜单)', () => {
    /** 起三个标签 a / b / c;把 a 和 b 设成 dirty(模拟编辑未保存) */
    async function setupThreeTabsWithDirty() {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPathInTab('/a.md')
      const a = store.activeId
      store.setContent('hello edited') // a dirty
      await store.openPathInTab('/b.md')
      const b = store.activeId
      store.setContent('hello edited b') // b dirty
      await store.openPathInTab('/c.md')
      const c = store.activeId
      return { store, ids: { a, b, c } }
    }

    it('closeOtherTabs:关掉除指定外的全部,dirty 逐个 confirm', async () => {
      const { store, ids } = await setupThreeTabsWithDirty()
      confirmAsk.mockResolvedValue(true) // 用户同意丢脏

      await store.closeOtherTabs(ids.b)

      expect(store.tabs.length).toBe(1)
      expect(store.activeId).toBe(ids.b)
    })

    it('closeOtherTabs:用户中途取消 dirty → 停在该 dirty 标签,后续不再弹', async () => {
      const { store, ids } = await setupThreeTabsWithDirty()
      // a 是第一个被 closeOtherTabs 关的 dirty 标签(顺序按 Map 插入序 a / b / c)
      confirmAsk.mockResolvedValueOnce(false)

      const ok = await store.closeOtherTabs(ids.b)
      expect(ok).toBe(false)
      // a 还留着(用户没同意关),b / c 未弹 confirm(因为循环停在 a)
      expect(store.tabs.length).toBe(3)
      // closeOtherTabs 在 abort 后没机会把 active 切到 b → 活动仍是 a 或 c(openPathInTab 最后激活的)
      expect([ids.a, ids.c]).toContain(store.activeId)
    })

    it('closeTabsToRight:关掉指定 tab 右侧的全部(不含自身)', async () => {
      const { store, ids } = await setupThreeTabsWithDirty()
      confirmAsk.mockResolvedValue(true)

      await store.closeTabsToRight(ids.a)

      expect(store.tabs.map(t => t.id)).toEqual([ids.a])
      expect(store.activeId).toBe(ids.a)
    })

    it('closeTabsToRight:指定 tab 是最右 → no-op', async () => {
      const { store, ids } = await setupThreeTabsWithDirty()
      confirmAsk.mockClear()

      const ok = await store.closeTabsToRight(ids.c)
      expect(ok).toBe(true)
      expect(confirmAsk).not.toHaveBeenCalled()
      expect(store.tabs.length).toBe(3)
    })

    it('closeSavedTabs:同步关掉所有非 dirty,保留 dirty', async () => {
      const { store, ids } = await setupThreeTabsWithDirty()
      store.closeSavedTabs()
      // a / b dirty → 保留;c clean → 关掉
      expect(store.tabs.map(t => t.id).sort()).toEqual([ids.a, ids.b].sort())
      // c 是 active 且被关 → 切到剩余首个(a,Map 保插入序)
      expect(store.activeId).toBe(ids.a)
    })

    it('closeAllTabs:逐个 confirm;用户同意 → 全关,activeId 变空', async () => {
      const { store } = await setupThreeTabsWithDirty()
      confirmAsk.mockResolvedValue(true)

      const ok = await store.closeAllTabs()
      expect(ok).toBe(true)
      expect(store.tabs.length).toBe(0)
      expect(store.activeId).toBe('')
    })

    it('closeAllTabs:用户中途取消 → 保留后续未弹 confirm 的', async () => {
      const { store, ids } = await setupThreeTabsWithDirty()
      confirmAsk.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      // a dirty 确认关,b dirty 确认弹但取消,c 不再弹(循环停在 b)
      const ok = await store.closeAllTabs()
      expect(ok).toBe(false)
      // a 已关,b / c 留下
      expect(store.tabs.length).toBe(2)
      expect(store.tabs.map(t => t.id).sort()).toEqual([ids.b, ids.c].sort())
    })

    it('saveTabById:有 path → 走 saveDoc;dirty 时写盘并清基线', async () => {
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile).mockResolvedValue('hello\n')
      await store.openPathInTab('/a.md')
      store.setContent('hello world')
      expect(store.dirty).toBe(true)
      vi.mocked(writeTextFile).mockResolvedValueOnce()

      const ok = await store.saveTabById(store.activeId)
      expect(ok).toBe(true)
      expect(store.dirty).toBe(false)
      expect(vi.mocked(writeTextFile)).toHaveBeenCalledWith('/a.md', 'hello world')
    })

    it('saveTabById:无 path → 走 saveAsDoc(saveDialog)', async () => {
      const store = useDocumentStore()
      store.init('untitled content') // 未命名,无 path
      vi.mocked(saveDialog).mockResolvedValueOnce('/saved.md')
      vi.mocked(writeTextFile).mockResolvedValueOnce()

      const ok = await store.saveTabById(store.activeId)
      expect(ok).toBe(true)
      expect(store.currentFilePath).toBe('/saved.md')
    })

    it('saveTabById:只读标签 → false,不写盘', async () => {
      const store = useDocumentStore()
      store.init('')
      store.loadContent('readonly content', null, true)
      vi.mocked(writeTextFile).mockClear()

      const ok = await store.saveTabById(store.activeId)
      expect(ok).toBe(false)
      expect(vi.mocked(writeTextFile)).not.toHaveBeenCalled()
    })
  })

  describe('Zen 模式单文档切换', () => {
    beforeEach(() => {
      localStorage.clear()
      useEditorStore().shellLayout = 'zen'
    })

    it('干净文档下 openPathInTab / openPathInNewTab 均原地替换为单文档，不叠加多标签', async () => {
      const store = await setupOpenedFile('# Doc A', '/a.md')
      expect(store.tabs.length).toBe(1)

      vi.mocked(readTextFile).mockResolvedValueOnce('# Doc B')
      const ok1 = await store.openPathInTab('/b.md')
      expect(ok1).toBe(true)
      expect(store.tabs.length).toBe(1)
      expect(store.currentFilePath).toBe('/b.md')
      expect(store.content).toBe('# Doc B')

      vi.mocked(readTextFile).mockResolvedValueOnce('# Doc C')
      const ok2 = await store.openPathInNewTab('/c.md')
      expect(ok2).toBe(true)
      expect(store.tabs.length).toBe(1)
      expect(store.currentFilePath).toBe('/c.md')
      expect(store.content).toBe('# Doc C')
    })

    it('未保存修改切换文件时弹确认：取消保留原文档，确认后替换为新文档', async () => {
      const store = await setupOpenedFile('# Doc A', '/a.md')
      store.saveMode = 'manual'
      store.setContent('# Doc A edited')
      expect(store.dirty).toBe(true)

      confirmAsk.mockResolvedValueOnce(false)
      const cancelled = await store.openPathInTab('/b.md')
      expect(cancelled).toBe(false)
      expect(store.currentFilePath).toBe('/a.md')
      expect(store.content).toBe('# Doc A edited')
      expect(vi.mocked(readTextFile)).not.toHaveBeenCalledWith('/b.md')

      confirmAsk.mockResolvedValueOnce(true)
      vi.mocked(readTextFile).mockResolvedValueOnce('# Doc B')
      const confirmed = await store.openPathInTab('/b.md')
      expect(confirmed).toBe(true)
      expect(store.tabs.length).toBe(1)
      expect(store.currentFilePath).toBe('/b.md')
      expect(store.content).toBe('# Doc B')
      expect(store.dirty).toBe(false)
    })

    it('开启自动保存时切换文件先静默写盘，不弹确认框', async () => {
      const store = await setupOpenedFile('# Doc A', '/a.md')
      store.saveMode = 'auto'
      store.setContent('# Doc A auto')
      vi.mocked(writeTextFile).mockResolvedValueOnce()
      vi.mocked(readTextFile).mockResolvedValueOnce('# Doc B')

      const ok = await store.openPathInTab('/b.md')
      expect(ok).toBe(true)
      expect(confirmAsk).not.toHaveBeenCalled()
      expect(vi.mocked(writeTextFile)).toHaveBeenCalledWith('/a.md', '# Doc A auto')
      expect(store.tabs.length).toBe(1)
      expect(store.currentFilePath).toBe('/b.md')
    })

    it('newDoc 在 Zen 模式下经确认替换当前文档而非新增标签', async () => {
      const store = await setupOpenedFile('# Doc A', '/a.md')
      await store.newDoc()
      expect(store.tabs.length).toBe(1)
      expect(store.currentFilePath).toBeNull()
      expect(store.content).toBe('')
    })

    it('pruneCleanInactiveTabs 清理干净后台标签但保留未保存后台标签', async () => {
      const editorStore = useEditorStore()
      editorStore.shellLayout = 'island'
      const store = useDocumentStore()
      store.init('')
      vi.mocked(readTextFile)
        .mockResolvedValueOnce('A')
        .mockResolvedValueOnce('B')
        .mockResolvedValueOnce('C')
      await store.openPathsInTabs(['/a.md', '/b.md', '/c.md'])
      // 令 /b.md 变脏，最后激活 /c.md
      const bTab = store.tabs.find(t => t.fileName === 'b.md')!
      store.setContentForDoc(bTab.id, 'B dirty')
      expect(store.tabs.length).toBe(3)

      editorStore.shellLayout = 'zen'
      store.pruneCleanInactiveTabs()

      expect(store.tabs.map(t => t.fileName)).toEqual(['b.md', 'c.md'])
    })
  })
})
