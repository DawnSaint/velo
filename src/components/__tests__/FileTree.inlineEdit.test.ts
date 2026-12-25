import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { nextTick } from 'vue'

import { mount } from '@vue/test-utils'

import { createPinia, setActivePinia } from 'pinia'

import { useWorkspaceStore } from '@/stores/workspace'

import { useDocumentStore } from '@/stores/document'

import { useRecentFilesStore } from '@/stores/recentFiles'

import FileTree from '../Sidebar/FileTree.vue'

import { readDir, readTextFile, rename as fsRename, writeTextFile, mkdir as fsMkdir } from '@tauri-apps/plugin-fs'

import type { DirEntry } from '@tauri-apps/plugin-fs'

// 自绘确认框在单测里没有 VeloConfirmDialog 挂载,用 ask 桩结算;默认「取消」。
const { confirmAsk } = vi.hoisted(() => ({ confirmAsk: vi.fn() }))

vi.mock('@/stores/confirm', () => ({
  useConfirmStore: () => ({ ask: confirmAsk }),
}))

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/** 生成 DirEntry 的快捷工厂。 */
function entry(name: string, isDir: boolean): DirEntry {
  return {
    name,
    isDirectory: isDir,
    isFile: !isDir,
    isSymlink: false,
  } as DirEntry
}

/** 在挂载好的 FileTree wrapper 里找到名字对应的 .group 行(原生点击 / 右键场景)。
 *  v0.5.1 起根节点 row 也是 .group;按 name 精确匹配过滤,避免误中根。 */
function findRowByName(wrapper: ReturnType<typeof mount>, name: string) {
  const items = wrapper.findAll('.group')
  return items.find(i => i.text().includes(name))
}

describe("FileTree: 行内新建与重命名", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.resetAllMocks()
    // 新建文件后会自动打开,openPathInTab 读到空文件
    vi.mocked(readTextFile).mockResolvedValue('')
  })

  afterEach(() => {
    // 全局 mount 留在 body 的 DOM 清理
    document.body.innerHTML = ''
  })

  // ════════════════════════════════════════════
  // ── v0.5.1 右键菜单 CRUD(行内 input 模型) ──
  // ════════════════════════════════════════════
  //
  // v0.5.1 调整:新建 / 重命名走行内 input,不再用 modal。
  //   - 新建:目标目录末尾追加一行 input(.md 文件带 ".md" 静态后缀)
  //   - 重命名:把原行换成 input
  //   - Enter 提交、Esc 取消、点外部提交
  //
  // Teleport 把菜单挂到 body,行内 input 在树内。find 用 `document.body` +
  // querySelector;行内 input 用 [data-inline-row] selector。

  /** 在 jsdom 里触发 DOM 节点上的 contextmenu 事件;return 默认是否被 preventDefault。
   *  入参兼容 Element(原生)和 @vue/test-utils 的 DOMWrapper / VueWrapper(走 .element)。 */
  function triggerContextMenu(target: unknown, clientX = 10, clientY = 20): boolean {
    const el = (target as { element?: Element }).element ?? (target as Element)
    const ev = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
    })
    el.dispatchEvent(ev)
    return ev.defaultPrevented
  }

  /** 准备一个挂好的 FileTree,工作区根 = '/test/root',给定 entries,挂载后等待 readDir 完成。 */
  async function mountWithEntries(entries: DirEntry[]): Promise<ReturnType<typeof mount>> {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'
    vi.mocked(readDir).mockResolvedValue(entries)
    const w = mount(FileTree, { attachTo: document.body })
    await flushPromises()
    await nextTick()
    return w
  }

  /** 在指定 row 上右键,触发菜单;return 菜单 div(已 querySelector 出来)。
   *  rowName = 行名字符串,按 text 包含匹配(单层场景够用)。 */
  async function openContextMenuOnRow(wrapper: ReturnType<typeof mount>, rowName: string) {
    const row = findRowByName(wrapper, rowName)
    expect(row).toBeTruthy()
    triggerContextMenu(row!)
    await nextTick()
    return document.body.querySelector('[data-tree-context-menu]') as HTMLDivElement
  }

  /** 拿 [data-inline-row] 当前活动的那一行(同时只会有一个行内编辑)。 */
  function activeInlineRow(): HTMLDivElement | null {
    return document.querySelector('[data-inline-row]') as HTMLDivElement | null
  }

  /** 拿行内 input(input 元素;新行和重命名行都用同一个 selector)。 */
  function activeInlineInput(): HTMLInputElement | null {
    const row = activeInlineRow()
    return row ? row.querySelector('input') as HTMLInputElement : null
  }

  // ── 「新建文件」行内 input ──

  it('点击「新建文件」→ 行内 input 出现 + 默认空值 + 不显示 .md 后缀', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    const row = activeInlineRow()
    expect(row).toBeTruthy()
    const input = activeInlineInput()
    expect(input).toBeTruthy()
    // 默认空值(不再预填占位文字)
    expect(input!.value).toBe('')
    expect(document.activeElement).toBe(input)
    // .md 后缀不显示,提交时自动补上
    expect(row!.querySelector('span.opacity-70')).toBeNull()
    // 菜单关闭
    expect(document.body.querySelector('[data-tree-context-menu]')).toBeFalsy()
    wrapper.unmount()
  })

  it('新建文件:改名 + Enter → writeTextFile 调用 + 行内 row 消失', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'new'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    // 触发 Enter
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(writeTextFile).toHaveBeenCalledWith('/test/root/new.md', '')
    // 行内 row 关闭
    expect(activeInlineRow()).toBeFalsy()
    // 新建文件后自动打开
    expect(useDocumentStore().currentFilePath).toBe('/test/root/new.md')
    wrapper.unmount()
  })

  it('新建文件:已存在同名 → 错误显示在 input.title,row 保留', async () => {
    const wrapper = await mountWithEntries([entry('a.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'a' // → "a.md" 跟现有 a.md 同名
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    // submit 失败:writeTextFile 未调,row 仍存在,title 含错误
    expect(writeTextFile).not.toHaveBeenCalled()
    expect(activeInlineRow()).toBeTruthy()
    expect(input.title).toContain('已存在同名项')
    wrapper.unmount()
  })

  it('新建文件:默认空值 + blur → 静默取消,不建文件', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    // 默认空值,点外部(blur)→ 空名 = 放弃新建(静默 cancelInline,不建文件)
    expect(activeInlineInput()!.value).toBe('')
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await flushPromises()

    expect(writeTextFile).not.toHaveBeenCalled()
    expect(activeInlineRow()).toBeFalsy()
    wrapper.unmount()
  })

  it('新建文件:默认空值 + Enter → 显示空错误,row 保留', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    // Enter 空值 → submitInline 报"名称不能为空",row 保留
    const input = activeInlineInput()!
    expect(input.value).toBe('')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(writeTextFile).not.toHaveBeenCalled()
    expect(activeInlineInput()!.title).toContain('名称不能为空')
    expect(activeInlineRow()).toBeTruthy()
    wrapper.unmount()
  })

  // ── 「新建目录」行内 input ──

  it('点击「新建文件夹」→ 行内 input 出现 + 默认空值 + 无 .md 后缀', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newDirBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件夹')) as HTMLButtonElement
    await newDirBtn.click()
    await nextTick()

    const row = activeInlineRow()
    const input = activeInlineInput()!
    // 默认空值(不再预填占位文字)
    expect(input.value).toBe('')
    // 目录无 .md 后缀
    expect(row!.querySelector('span.text-gray-500')).toBeFalsy()
    expect(document.activeElement).toBe(input)
    wrapper.unmount()
  })

  it('新建目录:改名 + Enter → mkdir 调用', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newDirBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件夹')) as HTMLButtonElement
    await newDirBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'subfolder'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(fsMkdir).toHaveBeenCalledWith('/test/root/subfolder')
    wrapper.unmount()
  })

  // ── 目录右键"新建"目标 = 目录自身(不是父目录) ──
  //
  // 回归:之前用 parentDirOfSync(dir) 算 parent 目录,导致右键 B(/A/B) → 建在 /A,
  // 与"目录右键 = 进目录"的 Finder / VSCode 约定不符。改为 targetDirForNew
  // 后:目录节点 → 自身;文件节点 → 父目录(行为不变)。
  //
  // 这里用 mockImplementation 让根目录返回 [sub]、sub 目录返回 []——sub 自身
  // 在 dirIndex 里但 children 懒加载,openInlineNew 会触发 setDirExpanded(true)
  // + loadDirChildren,顺手把 readDir('/test/root/sub') 也覆盖。

  it('右键目录行 → "新建文件" 创建在该目录内(不是父目录)', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'
    vi.mocked(readDir).mockImplementation(async (p) => {
      const path = typeof p === 'string' ? p : p.toString()
      if (path === '/test/root') return [entry('sub', true)]
      if (path === '/test/root/sub') return []
      return []
    })

    const wrapper = mount(FileTree, { attachTo: document.body })
    await flushPromises()
    await nextTick()

    const subRow = findRowByName(wrapper, 'sub')!
    expect(subRow).toBeTruthy()
    triggerContextMenu(subRow)
    await nextTick()

    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    // 目录右键触发 loadDirChildren 懒展开(子目录 children 之前 undefined),
    // openInlineNew 里 await 了它,click() 不会等 async handler resolve → flushPromises 补一个
    await flushPromises()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'inside'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(writeTextFile).toHaveBeenCalledWith('/test/root/sub/inside.md', '')
    expect(writeTextFile).not.toHaveBeenCalledWith('/test/root/inside.md', '')
    wrapper.unmount()
  })

  it('右键目录行 → "新建文件夹" 创建在该目录内(不是父目录)', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeRoot = '/test/root'
    vi.mocked(readDir).mockImplementation(async (p) => {
      const path = typeof p === 'string' ? p : p.toString()
      if (path === '/test/root') return [entry('sub', true)]
      if (path === '/test/root/sub') return []
      return []
    })

    const wrapper = mount(FileTree, { attachTo: document.body })
    await flushPromises()
    await nextTick()

    const subRow = findRowByName(wrapper, 'sub')!
    triggerContextMenu(subRow)
    await nextTick()

    const newDirBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件夹')) as HTMLButtonElement
    await newDirBtn.click()
    // 同上:目录右键触发 loadDirChildren 懒展开,需要 flushPromises 等异步
    await flushPromises()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'nested'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(fsMkdir).toHaveBeenCalledWith('/test/root/sub/nested')
    expect(fsMkdir).not.toHaveBeenCalledWith('/test/root/nested')
    wrapper.unmount()
  })

  // ── 「重命名」行内 input ──

  it('点击「重命名」(.md)→ 行内 input 出现,value 是 baseName(无 .md),.md 后缀不显示', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')
    const renameBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('重命名')) as HTMLButtonElement
    await renameBtn.click()
    await nextTick()

    const row = activeInlineRow()
    const input = activeInlineInput()!
    expect(input).toBeTruthy()
    expect(input.value).toBe('note') // 没有 .md
    expect(document.activeElement).toBe(input)
    // 文本被 select
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(input.value.length)
    // .md 后缀视觉隐藏:输入框外没有可见后缀 span
    expect(row!.querySelector('span.opacity-70')).toBeNull()
    wrapper.unmount()
  })

  it('重命名图片:input 只含主名,后缀 .png 以浅灰固定显示,提交后补回原后缀', async () => {
    const wrapper = await mountWithEntries([entry('pic.png', false)])
    await openContextMenuOnRow(wrapper, 'pic')
    const renameBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('重命名')) as HTMLButtonElement
    await renameBtn.click()
    await nextTick()

    const row = activeInlineRow()
    const input = activeInlineInput()!
    expect(input.value).toBe('pic')
    expect(row!.querySelector('span.opacity-70')?.textContent).toBe('PNG')

    input.value = 'pic2.txt'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(fsRename).toHaveBeenCalledWith('/test/root/pic.png', '/test/root/pic2.txt.png')
    wrapper.unmount()
  })

  it('重命名:改名 + Enter → fsRename 调用 + 联动当前打开文件和全局最近文件路径', async () => {
    const docStore = useDocumentStore()
    const recent = useRecentFilesStore()
    docStore.loadContent('# old', '/test/root/note.md')
    recent.loadFrom({ version: 1, entries: [{ path: '/test/root/note.md', openedAt: 1 }] })

    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')
    const renameBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('重命名')) as HTMLButtonElement
    await renameBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'note2'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(fsRename).toHaveBeenCalledWith('/test/root/note.md', '/test/root/note2.md')
    // 当前打开文件被重命名 → currentFilePath 更新,content 保留
    expect(docStore.currentFilePath).toBe('/test/root/note2.md')
    // content 保持 loadContent 载入的磁盘原文基线，不做静默规范化
    expect(docStore.content).toBe('# old')
    expect(recent.entries.map(e => e.path)).toEqual(['/test/root/note2.md'])
    wrapper.unmount()
  })

  it('重命名目录:input 含完整名(无 .md 后缀)', async () => {
    const wrapper = await mountWithEntries([entry('sub', true)])
    await openContextMenuOnRow(wrapper, 'sub')
    const renameBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('重命名')) as HTMLButtonElement
    await renameBtn.click()
    await nextTick()

    const row = activeInlineRow()
    const input = activeInlineInput()!
    expect(input.value).toBe('sub') // 完整名
    // 目录不显示 .md 后缀 span
    expect(row!.querySelector('span.text-gray-500')).toBeFalsy()
    wrapper.unmount()
  })

  it('重命名:与原名同名 → Enter 后 row 关闭(空操作),fsRename 未调', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')
    const renameBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('重命名')) as HTMLButtonElement
    await renameBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    // input.value === 'note',不变,Enter
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(fsRename).not.toHaveBeenCalled()
    expect(activeInlineRow()).toBeFalsy()
    wrapper.unmount()
  })

  it('重命名:输入非法字符 / → 错误提示,row 保留', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'note.md')
    const renameBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('重命名')) as HTMLButtonElement
    await renameBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'bad/name' // 含 /
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(fsRename).not.toHaveBeenCalled()
    expect(input.title).toContain('非法字符')
    expect(activeInlineRow()).toBeTruthy()
    wrapper.unmount()
  })

  // ── 关闭交互 ──

  it('行内编辑:Escape → 取消,row 消失,fs 未调', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()
    expect(activeInlineRow()).toBeTruthy()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()

    expect(activeInlineRow()).toBeFalsy()
    expect(writeTextFile).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('行内编辑:点外部 → 提交(对齐全平台编辑约定)', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    input.value = 'autosubmit'
    input.dispatchEvent(new Event('input'))
    await nextTick()

    // 在行外(例如 body 空白处)派发 pointerdown —— 模拟点外部
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await flushPromises()

    expect(writeTextFile).toHaveBeenCalledWith('/test/root/autosubmit.md', '')
    expect(activeInlineRow()).toBeFalsy()
    wrapper.unmount()
  })

  it('行内编辑:点 row 内(input 自己)不提交,row 保留', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()

    const input = activeInlineInput()!
    // 模拟在 input 上点(mousedown / pointerdown,目标就是 input)
    input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await flushPromises()

    expect(writeTextFile).not.toHaveBeenCalled()
    expect(activeInlineRow()).toBeTruthy()
    wrapper.unmount()
  })

  it('行内编辑:右键菜单打开 → 自动取消行内编辑', async () => {
    const wrapper = await mountWithEntries([entry('note.md', false)])
    await openContextMenuOnRow(wrapper, 'root')
    const newFileBtn = Array.from(document.body.querySelectorAll('[data-tree-context-menu] button'))
      .find(b => b.textContent?.includes('新建文件')) as HTMLButtonElement
    await newFileBtn.click()
    await nextTick()
    expect(activeInlineRow()).toBeTruthy()

    // 再右键文件行 → 应当取消行内编辑 + 打开菜单
    const row = findRowByName(wrapper, 'note.md')!
    triggerContextMenu(row)
    await nextTick()
    expect(activeInlineRow()).toBeFalsy()
    expect(document.body.querySelector('[data-tree-context-menu]')).toBeTruthy()
    wrapper.unmount()
  })
})
