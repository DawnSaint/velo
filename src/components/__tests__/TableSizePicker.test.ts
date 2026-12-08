import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import TableSizePicker from '@/components/editor/TableSizePicker.vue'

function mountPicker(props: { x?: number; y?: number; autoFocus?: boolean } = {}) {
  return mount(TableSizePicker, {
    props: { x: 100, y: 100, ...props },
    global: {
      stubs: { Teleport: true },
    },
  })
}

describe('TableSizePicker', () => {
  it('默认高亮 2×2，直接按 Enter 提交 (2, 2)', async () => {
    const wrapper = mountPicker()
    await nextTick()
    const root = wrapper.get('[data-testid="table-size-picker"]')
    await root.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('select')).toEqual([[2, 2]])
  })

  it('方向键调整尺寸后 Enter 提交目标行列', async () => {
    const wrapper = mountPicker()
    await nextTick()
    const root = wrapper.get('[data-testid="table-size-picker"]')
    await root.trigger('keydown', { key: 'ArrowDown' })
    await root.trigger('keydown', { key: 'ArrowRight' })
    await root.trigger('keydown', { key: 'ArrowRight' })
    await root.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('select')).toEqual([[3, 4]])
  })

  it('点击网格单元 (4, 5) 直接提交 (4, 5)', async () => {
    const wrapper = mountPicker()
    await nextTick()
    const cell = wrapper.get('[data-testid="table-cell-4-5"]')
    await cell.trigger('mouseenter')
    await cell.trigger('click')
    expect(wrapper.emitted('select')).toEqual([[4, 5]])
  })

  it('底部数字输入支持自定义大尺寸并做上下限钳制', async () => {
    const wrapper = mountPicker()
    await nextTick()
    const rowsInput = wrapper.get('[data-testid="table-rows-input"]')
    const colsInput = wrapper.get('[data-testid="table-cols-input"]')

    await rowsInput.setValue('12')
    await colsInput.setValue('6')
    await wrapper.get('[data-testid="table-size-confirm"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual([12, 6])

    await rowsInput.setValue('999')
    await colsInput.setValue('99')
    await wrapper.get('[data-testid="table-size-confirm"]').trigger('click')
    expect(wrapper.emitted('select')?.[1]).toEqual([50, 20])
  })

  it('按 Escape 触发 close 事件', async () => {
    const wrapper = mountPicker()
    await nextTick()
    await wrapper.get('[data-testid="table-size-picker"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
