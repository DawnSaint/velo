import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { PersistedSettings } from './persistence'
import {
  SHORTCUT_DEFS,
  SHORTCUT_DEF_MAP,
  formatShortcutLabel,
  normalizeKeySpec,
  parseKeySpec,
  type ShortcutDef,
} from '@/utils/shortcuts'

// 模块级响应式镜像：供非 Pinia 上下文（ProseMirror keymap 插件、独立挂载的菜单组件及脱离 Pinia 的单测）
// 以 O(1) 读取最新自定义快捷键，不强制要求 activePinia。
const _activeOverrides = ref<Record<string, string[]>>({})
const _activeVersion = ref(0)

export function getActiveShortcutVersion(): number {
  return _activeVersion.value
}

export function getActiveShortcutOverrides(): Readonly<Record<string, string[]>> {
  return _activeOverrides.value
}

export function formatActivePrimaryShortcut(id: string): string | undefined {
  const ov = _activeOverrides.value
  const keys = Object.prototype.hasOwnProperty.call(ov, id)
    ? ov[id]
    : (SHORTCUT_DEF_MAP.get(id)?.defaultKeys ?? [])
  if (keys.length === 0) return undefined
  return formatShortcutLabel(keys[0])
}

function sameKeyList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (normalizeKeySpec(a[i]) !== normalizeKeySpec(b[i])) return false
  }
  return true
}

function dedupeKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of keys) {
    const norm = normalizeKeySpec(raw)
    if (!parseKeySpec(norm) || seen.has(norm)) continue
    seen.add(norm)
    out.push(norm)
  }
  return out
}

export const useShortcutsStore = defineStore('shortcuts', () => {
  /** 仅存与默认键位不同的覆盖项：actionId → keySpec[]（空数组表示显式解绑）。 */
  const overrides = ref<Record<string, string[]>>({})
  /** 快捷键录制态（UI-only，不持久化）；为 true 时全局快捷键暂停分发。 */
  const isRecording = ref(false)
  /** 单调递增版本号，供 ProseMirror / CM6 keymap 缓存失效检测。 */
  const version = ref(0)

  function syncMirror() {
    _activeOverrides.value = overrides.value
    version.value += 1
    _activeVersion.value = version.value
  }

  function setBindings(id: string, nextKeys: readonly string[]): void {
    const def = SHORTCUT_DEF_MAP.get(id)
    if (!def) return
    const cleaned = dedupeKeys(nextKeys)
    const next = { ...overrides.value }
    if (sameKeyList(cleaned, def.defaultKeys)) {
      delete next[id]
    }
    else {
      next[id] = cleaned
    }
    overrides.value = next
    syncMirror()
  }

  /** 获取某动作当前生效的快捷键列表。 */
  function getBindings(id: string): readonly string[] {
    if (Object.prototype.hasOwnProperty.call(overrides.value, id)) {
      return overrides.value[id]
    }
    return SHORTCUT_DEF_MAP.get(id)?.defaultKeys ?? []
  }

  /** 返回主快捷键的紧凑展示文案（用于菜单 / 命令面板），未绑定返回 undefined。 */
  function formatPrimaryShortcut(id: string): string | undefined {
    const keys = getBindings(id)
    if (keys.length === 0) return undefined
    return formatShortcutLabel(keys[0])
  }

  function isModified(id: string): boolean {
    return Object.prototype.hasOwnProperty.call(overrides.value, id)
  }

  const hasCustomizations = computed(() => Object.keys(overrides.value).length > 0)

  /** 检查某个 keySpec 是否与其它动作冲突；无冲突返回 null。 */
  function findConflict(keySpec: string, excludeId?: string): ShortcutDef | null {
    const norm = normalizeKeySpec(keySpec)
    for (const def of SHORTCUT_DEFS) {
      if (def.id === excludeId) continue
      const keys = getBindings(def.id)
      if (keys.some(k => normalizeKeySpec(k) === norm)) {
        return def
      }
    }
    return null
  }

  /** 替换指定下标的绑定（用于点击已有胶囊重新录制）。 */
  function replaceBinding(id: string, index: number, newKeySpec: string): void {
    const current = [...getBindings(id)]
    const norm = normalizeKeySpec(newKeySpec)
    if (index >= 0 && index < current.length) {
      current[index] = norm
    }
    else {
      current.push(norm)
    }
    setBindings(id, current)
  }

  /** 为动作追加一个快捷键绑定。 */
  function addBinding(id: string, newKeySpec: string): void {
    const current = [...getBindings(id), normalizeKeySpec(newKeySpec)]
    setBindings(id, current)
  }

  /** 删除指定下标的绑定；清空全部后保留空数组（显式解绑）。 */
  function removeBinding(id: string, index: number): void {
    const current = [...getBindings(id)]
    if (index < 0 || index >= current.length) return
    current.splice(index, 1)
    setBindings(id, current)
  }

  /** 按 keySpec 从动作中移除匹配绑定（解决冲突替换时用）。 */
  function unbindKey(id: string, keySpec: string): void {
    const norm = normalizeKeySpec(keySpec)
    const current = getBindings(id).filter(k => normalizeKeySpec(k) !== norm)
    setBindings(id, current)
  }

  /** 恢复单个动作到默认快捷键。 */
  function resetAction(id: string): void {
    if (!Object.prototype.hasOwnProperty.call(overrides.value, id)) return
    const next = { ...overrides.value }
    delete next[id]
    overrides.value = next
    syncMirror()
  }

  /** 恢复全部快捷键到默认。 */
  function resetAll(): void {
    if (Object.keys(overrides.value).length === 0) return
    overrides.value = {}
    syncMirror()
  }

  /** 从 velo-settings.json 灌入自定义快捷键覆盖；未知 id 或非法键位静默跳过。 */
  function hydrateSettings(s?: PersistedSettings['shortcuts']): void {
    const next: Record<string, string[]> = {}
    if (s && typeof s === 'object') {
      for (const [id, rawKeys] of Object.entries(s)) {
        const def = SHORTCUT_DEF_MAP.get(id)
        if (!def || !Array.isArray(rawKeys)) continue
        const valid = dedupeKeys(rawKeys.filter((k): k is string => typeof k === 'string'))
        if (!sameKeyList(valid, def.defaultKeys)) {
          next[id] = valid
        }
      }
    }
    overrides.value = next
    syncMirror()
  }

  /** 快照当前快捷键覆盖供落盘；无覆盖时返回 undefined 避免污染配置文件。 */
  function snapshotSettings(): PersistedSettings['shortcuts'] {
    const entries = Object.entries(overrides.value)
    if (entries.length === 0) return undefined
    const out: Record<string, string[]> = {}
    for (const [id, keys] of entries) {
      out[id] = [...keys]
    }
    return out
  }

  return {
    overrides,
    isRecording,
    version,
    hasCustomizations,
    getBindings,
    formatPrimaryShortcut,
    isModified,
    findConflict,
    replaceBinding,
    addBinding,
    removeBinding,
    unbindKey,
    resetAction,
    resetAll,
    hydrateSettings,
    snapshotSettings,
  }
})
