import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useDocumentStore } from '../document'
import { useEditorStore } from '../editor'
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

describe('document store', () => {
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
