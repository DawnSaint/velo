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
    titleKey: 'settings.groups.general.title',
    descriptionKey: 'settings.groups.general.description',
    icon: SlidersHorizontal,
    order: 10,
    component: GeneralGroup,
  })
  registerSettingsGroup({
    id: 'appearance',
    titleKey: 'settings.groups.appearance.title',
    descriptionKey: 'settings.groups.appearance.description',
    icon: Palette,
    order: 20,
    component: AppearanceGroup,
  })
  registerSettingsGroup({
    id: 'editor',
    titleKey: 'settings.groups.editor.title',
    descriptionKey: 'settings.groups.editor.description',
    icon: Type,
    order: 30,
    component: EditorGroup,
  })
  registerSettingsGroup({
    id: 'shortcuts',
    titleKey: 'settings.groups.shortcuts.title',
    descriptionKey: 'settings.groups.shortcuts.description',
    icon: Keyboard,
    order: 35,
    component: ShortcutsGroup,
  })

  // 「系统与关于」分组在桌面端注册（含版本更新与系统集成设置）。
  // 各平台渲染由 SystemGroup.vue 内部按 UA 分支控制。
  if (isTauri()) {
    registerSettingsGroup({
      id: 'system',
      titleKey: 'settings.groups.system.title',
      descriptionKey: 'settings.groups.system.description',
      icon: Info,
      order: 40,
      component: SystemGroup,
    })
  }
}
