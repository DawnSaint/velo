import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import StatusCapsule from '../StatusCapsule.vue'

function mountCapsule(overrides: Record<string, unknown> = {}) {
  return mount(StatusCapsule, {
    props: {
      content: '你好 Velo\n\nsecond paragraph',
      dirty: false,
      autoSaveEnabled: false,
      sourceMode: false,
      readOnly: false,
      readOnlyLocked: false,
      cursor: { line: 2, column: 3 },
      ...overrides,
    },
  })
}

describe('StatusCapsule', () => {
  it('shows dirty indicator only when dirty and autoSave is disabled', () => {
    expect(mountCapsule({ dirty: false }).text()).not.toContain('未保存')
    expect(mountCapsule({ dirty: true }).text()).toContain('未保存')
    expect(mountCapsule({ dirty: true, autoSaveEnabled: true }).text()).not.toContain('未保存')
  })

  it('emits open-unsaved-diff when dirty indicator is clicked', async () => {
    const wrapper = mountCapsule({ dirty: true })
    await wrapper.get('[aria-label="查看未保存修改的 diff"]').trigger('click')
    expect(wrapper.emitted('open-unsaved-diff')).toHaveLength(1)
  })

  it('emits toggle-source-mode and toggle-read-only', async () => {
    const wrapper = mountCapsule({ sourceMode: true, readOnly: false })

    await wrapper.get('[aria-label="切换到所见即所得"]').trigger('click')
    expect(wrapper.emitted('toggle-source-mode')).toHaveLength(1)

    await wrapper.get('[aria-label="切换到阅读模式"]').trigger('click')
    expect(wrapper.emitted('toggle-read-only')).toHaveLength(1)
  })

  it('disables read-only toggle when readOnlyLocked', async () => {
    const wrapper = mountCapsule({ readOnly: true, readOnlyLocked: true })
    const button = wrapper.get('[aria-label="切换到可编辑"]')
    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')
    expect(wrapper.emitted('toggle-read-only')).toBeUndefined()
  })

  it('opens detailed stats popover from word count', async () => {
    const wrapper = mountCapsule()
    await wrapper.get('[aria-haspopup="dialog"]').trigger('click')

    expect(wrapper.text()).toContain('文档统计')
    expect(wrapper.text()).toContain('字符数')
    expect(wrapper.text()).toContain('段落数')
    expect(wrapper.text()).toContain('预计阅读')
  })

  it('hides completely when settingsActive', () => {
    const wrapper = mountCapsule({ settingsActive: true, dirty: true })
    expect(wrapper.find('[data-status-capsule]').exists()).toBe(false)
  })

  it('renders condensed zen-header variant with command palette icon, source toggle, and word count', async () => {
    const wrapper = mountCapsule({ variant: 'zen-header', dirty: true })
    expect(wrapper.find('[data-testid="zen-status-bar"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Ctrl+P')
    expect(wrapper.text()).toContain('字')
    // Zen 精简态不展示光标行列与右下角未保存文本，且正常可编辑态不展示只读锁
    expect(wrapper.text()).not.toContain('2:3')
    expect(wrapper.text()).not.toContain('未保存')
    expect(wrapper.find('[aria-label="切换到阅读模式"]').exists()).toBe(false)

    await wrapper.get('[aria-label="命令面板"]').trigger('click')
    expect(wrapper.emitted('open-quick-open')).toHaveLength(1)

    await wrapper.get('[aria-haspopup="dialog"]').trigger('click')
    expect(wrapper.text()).toContain('文档统计')
  })

  it('shows read-only exit indicator in zen-header only when readOnly is active', async () => {
    const wrapper = mountCapsule({ variant: 'zen-header', readOnly: true })
    const btn = wrapper.get('[aria-label="切换到可编辑"]')
    await btn.trigger('click')
    expect(wrapper.emitted('toggle-read-only')).toHaveLength(1)
  })
})
