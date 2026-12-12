<script setup lang="ts">
// 设置面板主组件（Antigravity 风格独立居中大圆角浮层）
//
// Teleport 到 body，z-[1250] 覆盖在 Island / Zen 壳层之上（pt-9.5 避让顶栏窗口控制按钮，
// 见 styles.md 全屏遮罩约定）；底层编辑器全程保留不卸载。
//
// 布局：左导右容双栏
//   - 左侧浅底导航栏：胶囊搜索框 + 分组列表（选中态柔和圆角灰底）+ 底部版本标识
//   - 右侧主画布区：固定右上角 × 关闭 + 居中限宽滚动内容（页头大标题+副标题 + 卡片分组）
//
// 所有分组同时挂载（v-show 切换可见性），让搜索索引能覆盖未激活分组的设置项。
// activeGroupId 状态提升到 App.vue，关闭再打开后记住上次停留的分组。

import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { X } from '@lucide/vue'
import { useI18n } from '@/i18n'
import { getSettingsGroups } from './registry'
import { registerBuiltinSettingsGroups } from './registerGroups'
import SettingsGroupWrapper from './SettingsGroupWrapper.vue'
import SettingsSearchBox from './SettingsSearchBox.vue'
import ScrollEdgeFade from '@/components/editor/ScrollEdgeFade.vue'
import { useScrollEdgeFade } from '@/composables/useScrollEdgeFade'
import { useSettingsSearchIndex, type SettingsSearchEntry } from '@/composables/useSettingsSearchIndex'

// 随 SettingsPage 懒加载 chunk 首次进入时注册内置分组(幂等),避免首屏主包拉入各分组组件。
registerBuiltinSettingsGroups()

const props = defineProps<{
  /** 设置浮层是否打开 */
  open: boolean
  /** 当前激活的设置分组 id */
  activeGroupId: string
}>()
const emit = defineEmits<{
  'close': []
  /** 左侧导航点击或搜索跳转切换分组时触发 */
  'update:activeGroupId': [id: string]
}>()

const { t } = useI18n()
const groups = computed(() => getSettingsGroups())

const activeGroup = computed(() =>
  groups.value.find(g => g.id === props.activeGroupId) ?? groups.value[0],
)

const contentScrollRef = ref<HTMLElement | null>(null)
const contentInnerRef = ref<HTMLElement | null>(null)
const { canScrollUp, canScrollDown } = useScrollEdgeFade(contentScrollRef, contentInnerRef)

// 抬升设置浮层内所有 VeloSelect / VeloMultiSelect 下拉面板的 z-index，高于浮层(1250)且低于 WindowControls(2000)。
provide('settingsSelectZIndex', 1350)

function onSelectGroup(id: string) {
  if (id !== props.activeGroupId) {
    emit('update:activeGroupId', id)
  }
  contentScrollRef.value?.scrollTo({ top: 0 })
}

// ========== 搜索索引 ==========
// groupTitleMap 供搜索结果展示分组标题；register/unregister 经 provide 注入
// 各 <SettingsItem>，SettingsItem 在 onMounted 时自动登记自身。
const groupTitleMap = computed(() => {
  const m = new Map<string, string>()
  for (const g of groups.value) m.set(g.id, t(g.titleKey))
  return m
})
const { register, unregister, search } = useSettingsSearchIndex(groupTitleMap)

provide('settingsSearchRegister', register)
provide('settingsSearchUnregister', unregister)

// 搜索选中：切分组 + 滚动到目标设置项 + 短暂高亮
function onSearchSelect(entry: SettingsSearchEntry) {
  if (entry.groupId !== props.activeGroupId) {
    emit('update:activeGroupId', entry.groupId)
  }
  nextTick(() => {
    const el = document.querySelector<HTMLElement>(`[data-settings-item="${entry.id}"]`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.add('velo-settings-hit')
    setTimeout(() => el.classList.remove('velo-settings-hit'), 1500)
  })
}

// 打开时重置右侧滚动条到顶部（保留上次所在分组）
watch(() => props.open, (isOpen) => {
  if (isOpen) {
    nextTick(() => contentScrollRef.value?.scrollTo({ top: 0 }))
  }
})

// ========== Escape 关闭设置浮层 ==========
function onKeydown(e: KeyboardEvent) {
  if (!props.open) return
  if (e.key === 'Escape' && !e.defaultPrevented) {
    e.preventDefault()
    emit('close')
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="velo-settings-modal">
      <div
        v-if="open"
        class="fixed inset-0 z-[1250] flex items-center justify-center bg-black/15 px-4 pt-9.5 pb-4 dark:bg-black/55"
        data-testid="settings-modal-backdrop"
        @click.self="emit('close')"
      >
        <div
          class="velo-settings-dialog flex h-[min(680px,calc(100vh-72px))] w-[min(920px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-2)] shadow-[var(--shadow-popover)]"
          role="dialog"
          aria-modal="true"
          :aria-label="t('settings.title')"
          data-testid="settings-modal-dialog"
        >
          <!-- 左侧浅底导航栏（外层不设 overflow-hidden，让搜索结果下拉可自然延展不被裁切） -->
          <aside class="flex w-56 shrink-0 flex-col border-r border-[var(--surface-border)] bg-[var(--surface-1)] select-none">
            <!-- 顶部胶囊搜索框 -->
            <div class="p-3 pb-2">
              <SettingsSearchBox :search="search" @select="onSearchSelect" />
            </div>

            <!-- 导航分组列表 -->
            <div class="px-4 pt-2 pb-1 text-[11px] font-medium text-[var(--chrome-text-secondary)]">
              {{ t('settings.title') }}
            </div>
            <nav
              v-velo-scroll
              class="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-3"
              :aria-label="t('settings.categoriesAria')"
            >
              <button
                v-for="group in groups"
                :key="group.id"
                type="button"
                class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors"
                :class="group.id === activeGroup?.id
                  ? 'bg-[var(--surface-pressed)] font-medium text-[var(--chrome-text-active)]'
                  : 'text-[var(--chrome-text-primary)] hover:bg-[var(--surface-hover)]'"
                :aria-current="group.id === activeGroup?.id ? 'page' : undefined"
                @click="onSelectGroup(group.id)"
              >
                <component
                  :is="group.icon"
                  :size="15"
                  :stroke-width="1.75"
                  class="shrink-0"
                  :class="group.id === activeGroup?.id ? 'opacity-90' : 'opacity-65'"
                  aria-hidden="true"
                />
                <span class="truncate">{{ t(group.titleKey) }}</span>
              </button>
            </nav>

          </aside>

          <!-- 右侧主内容区：固定右上角关闭按钮 + 居中限宽卡片列表 -->
          <div class="relative flex min-w-0 flex-1 flex-col bg-[var(--surface-2)]">
            <button
              type="button"
              class="absolute top-4 right-4 z-10 flex size-8 items-center justify-center rounded-lg text-[var(--chrome-text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--chrome-text-active)]"
              :title="t('settings.closeTitle')"
              :aria-label="t('settings.closeAria')"
              @click="emit('close')"
            >
              <X :size="16" :stroke-width="1.75" aria-hidden="true" />
            </button>

            <ScrollEdgeFade :top="canScrollUp" :bottom="canScrollDown" />

            <!-- rounded-r-2xl 与外框圆角一致，让 v-velo-scroll 的 getTrackInsets 自动做上下退让，避免滑块顶出圆角 -->
            <div
              ref="contentScrollRef"
              v-velo-scroll
              class="min-h-0 flex-1 overflow-y-auto rounded-r-2xl"
            >
              <div ref="contentInnerRef" class="mx-auto w-full max-w-[640px] px-10 pt-8 pb-12">
                <!-- 页头：大标题 + 一行灰色描述 -->
                <header v-if="activeGroup" class="mb-7 pr-8">
                  <h1 class="text-[22px] leading-tight font-semibold tracking-tight text-[var(--chrome-text-active)]">
                    {{ t(activeGroup.titleKey) }}
                  </h1>
                  <p v-if="activeGroup.descriptionKey" class="mt-1.5 text-[13px] leading-relaxed text-[var(--chrome-text-secondary)]">
                    {{ t(activeGroup.descriptionKey) }}
                  </p>
                </header>

                <!-- 所有分组同时挂载（v-show 切换），让搜索索引覆盖未激活分组 -->
                <SettingsGroupWrapper
                  v-for="group in groups"
                  v-show="group.id === activeGroup?.id"
                  :key="group.id"
                  :group-id="group.id"
                >
                  <component :is="group.component" />
                </SettingsGroupWrapper>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* 浮层入场/退场过渡：静态状态不保留 transform / backdrop-filter，
   确保内部 v-velo-scroll 的 position:fixed 滑块包含块始终为视口（见 styles.md）。 */
.velo-settings-modal-enter-active,
.velo-settings-modal-leave-active {
  transition: opacity 0.16s ease;
}
.velo-settings-modal-enter-from,
.velo-settings-modal-leave-to {
  opacity: 0;
}
.velo-settings-modal-enter-active .velo-settings-dialog {
  transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.14s ease;
}
.velo-settings-modal-enter-from .velo-settings-dialog {
  transform: translateY(8px) scale(0.985);
  opacity: 0;
}
.velo-settings-modal-leave-active .velo-settings-dialog {
  transition: transform 0.14s ease, opacity 0.12s ease;
}
.velo-settings-modal-leave-to .velo-settings-dialog {
  transform: translateY(4px) scale(0.99);
  opacity: 0;
}
</style>
