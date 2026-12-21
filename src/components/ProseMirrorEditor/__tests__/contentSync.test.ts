// 编辑器内容回写 ↔ 大纲一致性回归测试。
//
// 大纲只读 documentStore.content,而 WYSIWYG 的回写走 150ms debounce。
// 一旦待回写的编辑被 modelValue watch 的 cancelPendingEmit 吞掉,就会出现
// "编辑器里内容已删、大纲仍挂旧 title、点击找不到 DOM" 的永久不一致。
// 这里覆盖三条路径:普通删除、echo 回环撞上后一笔编辑、debounce 窗口内切标签。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { EditorView } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { useDocumentStore } from '@/stores/document'
import EditorInner from '../EditorInner.vue'
import EditorOutline from '@/components/Sidebar/EditorOutline.vue'
import { t } from '@/i18n'

const INITIAL = '# A\n\ntext\n\n## B\n\ntext2\n\n## C\n\ntext3\n'

const Harness = defineComponent({
  setup() {
    const store = useDocumentStore()
    return () => h('div', [
      h(EditorInner, {
        modelValue: store.content,
        'onUpdate:modelValue': (v: string) => store.setContent(v),
      }),
      h(EditorOutline, { modelValue: store.content, filePath: null }),
    ])
  },
})

interface InnerExposed {
  getEditorView: () => EditorView | null
}

function editorView(wrapper: VueWrapper): EditorView {
  const vm = wrapper.findComponent(EditorInner).vm as unknown as InnerExposed
  const view = vm.getEditorView()
  if (!view) throw new Error('EditorView 未挂载')
  return view
}

function headingPos(doc: PMNode, text: string): number {
  let found = -1
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading' && node.textContent === text) found = pos
  })
  return found
}

/** 删掉 ## B 整段(从 B 标题起点到 C 标题起点)。 */
function deleteSectionB(view: EditorView) {
  const from = headingPos(view.state.doc, 'B')
  const to = headingPos(view.state.doc, 'C')
  if (from < 0 || to < 0) throw new Error('测试文档缺少标题 B / C')
  view.dispatch(view.state.tr.delete(from, to))
}

function outlineText(wrapper: VueWrapper): string {
  return wrapper.findComponent(EditorOutline).text()
}

describe('内容回写与大纲同步', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('删除标题后 debounce 到期回写,大纲移除旧 title', async () => {
    const store = useDocumentStore()
    store.init(INITIAL)
    const wrapper = mount(Harness, { attachTo: document.body })
    await nextTick()
    const view = editorView(wrapper)

    deleteSectionB(view)
    await nextTick()
    vi.advanceTimersByTime(200)
    await nextTick()

    expect(store.content).not.toContain('## B')
    expect(outlineText(wrapper)).not.toContain('B')
  })

  it('echo 回环撞上后一笔编辑时不吞编辑(DOM 新 / content 旧 / 大纲旧)', async () => {
    const store = useDocumentStore()
    store.init(INITIAL)
    const wrapper = mount(Harness, { attachTo: document.body })
    await nextTick()
    const view = editorView(wrapper)

    // 第一笔编辑 emit 后,echo 的 modelValue watch 还没 flush(未 await nextTick),
    // 此刻立刻删掉 ## B —— 旧实现会在 echo 分支前 cancelPendingEmit 把它丢掉。
    view.dispatch(view.state.tr.insertText('x', 2))
    vi.advanceTimersByTime(200)
    deleteSectionB(view)
    await nextTick()
    vi.advanceTimersByTime(200)
    await nextTick()

    expect(view.dom.textContent).not.toContain('text2')
    expect(store.content).not.toContain('## B')
    expect(outlineText(wrapper)).not.toContain('B')
  })

  it('debounce 窗口内切标签再切回:编辑不丢失,大纲不残留旧 title', async () => {
    const store = useDocumentStore()
    store.init(INITIAL)
    const firstId = store.activeId
    const tab2 = store.createTab()
    const wrapper = mount(Harness, { attachTo: document.body })
    await nextTick()

    deleteSectionB(editorView(wrapper))
    await nextTick()
    store.switchTab(tab2)
    await nextTick()
    store.switchTab(firstId)
    await nextTick()
    vi.advanceTimersByTime(200)
    await nextTick()

    expect(store.content).not.toContain('## B')
    expect(editorView(wrapper).dom.textContent).not.toContain('text2')
    expect(outlineText(wrapper)).not.toContain('B')
  })

  it('点击已不存在的旧标题时按 DOM 真实标题重建大纲', async () => {
    const editor = document.createElement('div')
    editor.className = 'velo-editor'
    editor.innerHTML = '<div class="ProseMirror"><h1>A</h1><h2>C</h2></div>'
    document.body.appendChild(editor)

    const wrapper = mount(EditorOutline, {
      props: { modelValue: '# A\n\n## B\n\n## C\n', filePath: null },
      attachTo: document.body,
    })
    await nextTick()
    expect(wrapper.text()).toContain('B')

    await wrapper.find('[title="B"]').trigger('click')
    await nextTick()

    expect(wrapper.text()).not.toContain('B')
    expect(wrapper.text()).toContain('C')
  })

  it('含下划线的标题在大纲中保留下划线且点击可正常跳转高亮', async () => {
    const title = '3.6 flow_data_jkgx_issue_log 问题流转过程记录表'
    const editor = document.createElement('div')
    editor.className = 'velo-editor'
    editor.innerHTML = `<div class="ProseMirror"><h3>${title}</h3></div>`
    document.body.appendChild(editor)

    const h3 = editor.querySelector('h3')!
    const scrollIntoView = vi.fn()
    h3.scrollIntoView = scrollIntoView

    const wrapper = mount(EditorOutline, {
      props: { modelValue: `### ${title}\n`, filePath: null },
      attachTo: document.body,
    })
    await nextTick()

    const row = wrapper.find(`[title="${title}"]`)
    expect(row.exists()).toBe(true)
    expect(row.text()).toBe(title)

    await row.trigger('click')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(h3.classList.contains('outline-highlight')).toBe(true)
  })

  it('文末标题内容较短无法到达顶线时：点击可选中且滚到底部自动高亮末项，短文档首屏仍高亮首项', async () => {
    const scroller = document.createElement('div')
    const editor = document.createElement('div')
    editor.className = 'velo-editor'
    editor.innerHTML = [
      '<div class="ProseMirror">',
      '<h2>问题分析</h2>',
      '<h3>3. GRPO的理论上限是多少?</h3>',
      '<h2>优化方向</h2>',
      '</div>',
    ].join('')
    scroller.appendChild(editor)
    document.body.appendChild(scroller)

    const [hAnalysis, hGrpo, hOpt] = Array.from(editor.querySelectorAll<HTMLElement>('h2, h3'))
    hAnalysis.scrollIntoView = vi.fn()
    hGrpo.scrollIntoView = vi.fn()
    hOpt.scrollIntoView = vi.fn()

    scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect)
    hAnalysis.getBoundingClientRect = () => ({ top: 10 } as DOMRect)
    hGrpo.getBoundingClientRect = () => ({ top: 120 } as DOMRect)
    hOpt.getBoundingClientRect = () => ({ top: 240 } as DOMRect)

    // 1. 短文档（scrollTop=0 且 scrollHeight===clientHeight）首屏应高亮第一项，不误高亮末项
    let scrollTop = 0
    const clientHeight = 600
    let scrollHeight = 600
    Object.defineProperties(scroller, {
      scrollTop: { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } },
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollHeight: { configurable: true, get: () => scrollHeight },
    })

    const wrapper = mount(EditorOutline, {
      props: {
        modelValue: '## 问题分析\n\n### 3. GRPO的理论上限是多少?\n\n## 优化方向\n',
        filePath: null,
      },
      attachTo: document.body,
    })
    await nextTick()
    expect(wrapper.find('[title="问题分析"]').classes()).toContain('outline-current-row')

    // 2. 长文档中段：点击底部短标题「优化方向」立即选中，且平滑滚动期间不被 scroll-spy 冲掉
    scrollHeight = 1100
    scrollTop = 300
    hAnalysis.getBoundingClientRect = () => ({ top: -300 } as DOMRect)
    hGrpo.getBoundingClientRect = () => ({ top: 10 } as DOMRect)
    hOpt.getBoundingClientRect = () => ({ top: 180 } as DOMRect)

    await wrapper.find('[title="优化方向"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[title="优化方向"]').classes()).toContain('outline-current-row')

    scroller.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(50)
    await nextTick()
    expect(wrapper.find('[title="优化方向"]').classes()).toContain('outline-current-row')

    // 3. 用户滚回中段并手动滚到底部：wheel 解锁后，到达底部自动高亮最后一个标题「优化方向」
    scroller.dispatchEvent(new Event('wheel'))
    scroller.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(30)
    await nextTick()
    expect(wrapper.find('[title="3. GRPO的理论上限是多少?"]').classes()).toContain('outline-current-row')

    scrollTop = 500 // scrollTop + clientHeight === scrollHeight (1100)
    scroller.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(30)
    await nextTick()
    expect(wrapper.find('[title="优化方向"]').classes()).toContain('outline-current-row')
  })

  it('大纲全折叠态时「全部折叠」图标与提示切换为「全部展开」', async () => {
    const md = '# A\n## A1\n### A1a\n# B\n## B1\n# C\n'
    const wrapper = mount(EditorOutline, {
      props: { modelValue: md, filePath: '/doc.md' },
      attachTo: document.body,
    })
    await nextTick()

    const headerBtn = () => wrapper.find('button')
    expect(headerBtn().attributes('title')).toBe(t('sidebar.outline.collapseAll'))
    expect(wrapper.text()).toContain('A1')
    expect(wrapper.text()).toContain('B1')

    // 一键全部折叠 → 切换为全部展开
    await headerBtn().trigger('click')
    await nextTick()
    expect(wrapper.text()).not.toContain('A1')
    expect(wrapper.text()).not.toContain('B1')
    expect(headerBtn().attributes('title')).toBe(t('sidebar.outline.expandAll'))

    // 再次点击 → 全部展开，图标切回全部折叠
    await headerBtn().trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('A1')
    expect(wrapper.text()).toContain('A1a')
    expect(wrapper.text()).toContain('B1')
    expect(headerBtn().attributes('title')).toBe(t('sidebar.outline.collapseAll'))

    // 手动逐一折叠全部顶层可折叠项 → 同样进入全折叠态并切换为全部展开
    await wrapper.find('[title="A"] span').trigger('click')
    await nextTick()
    expect(headerBtn().attributes('title')).toBe(t('sidebar.outline.collapseAll'))

    await wrapper.find('[title="B"] span').trigger('click')
    await nextTick()
    expect(headerBtn().attributes('title')).toBe(t('sidebar.outline.expandAll'))
  })
})
