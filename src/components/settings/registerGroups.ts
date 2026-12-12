// 内置设置分组注册
//
// SettingsPage 首次挂载时调一次 registerBuiltinSettingsGroups() 把内置 4 组挂进 registry。
// 新增分组 = 建一个 groups/XxxGroup.vue + 在此加一行 registerSettingsGroup。
// registerSettingsGroup 幂等,重复调用安全(HMR / 多次初始化不会重复压入)。

import { isTauri } from '@tauri-apps/api/core'
import { SlidersHorizontal, Palette, Type, Keyboard, Info } from '@lucide/vue'
import { registerSettingsGroup } from './registry'
import GeneralGroup from './groups/GeneralGroup.vue'
import AppearanceGroup from './groups/AppearanceGroup.vue'
import EditorGroup from './groups/EditorGroup.vue'
import ShortcutsGroup from './groups/ShortcutsGroup.vue'
import SystemGroup from './groups/SystemGroup.vue'

let registered = false

export function registerBuiltinSettingsGroups(): void {
  if (registered) return
  registered = true

  registerSettingsGroup({
    id: 'general',
    title: '常规',
    description: '管理应用启动、文件保存与导航栏显示行为。',
    icon: SlidersHorizontal,
    order: 10,
    component: GeneralGroup,
  })
  registerSettingsGroup({
    id: 'appearance',
    title: '外观',
    description: '自定义界面布局、色彩主题、字体组合与代码高亮风格。',
    icon: Palette,
    order: 20,
    component: AppearanceGroup,
  })
  registerSettingsGroup({
    id: 'editor',
    title: '编辑器',
    description: '调整正文阅读尺度、排版细节与智能输入辅助规则。',
    icon: Type,
    order: 30,
    component: EditorGroup,
  })
  registerSettingsGroup({
    id: 'shortcuts',
    title: '快捷键',
    description: '查看与自定义全局和编辑器快捷键。',
    icon: Keyboard,
    order: 35,
    component: ShortcutsGroup,
  })

  // 「系统与关于」分组在桌面端注册（含版本更新与系统集成设置）。
  // 各平台渲染由 SystemGroup.vue 内部按 UA 分支控制。
  if (isTauri()) {
    registerSettingsGroup({
      id: 'system',
      title: '系统与关于',
      description: '查看当前版本、管理自动更新与操作系统集成选项。',
      icon: Info,
      order: 40,
      component: SystemGroup,
    })
  }
}
