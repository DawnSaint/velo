<script setup lang="ts">
// Toast 通知容器 —— 右上角浮层，展示 useNotifyStore 中的通知队列。
//
// 与 ContextMenuShell / DraftRecoveryDialog 同款 Teleport-to-body 模式：
// fixed 定位、z-index 高于设置浮层（1250）、确认弹窗（1300）与导出/PDF 遮罩（1400），
// 不被它们遮挡；仍低于窗口按钮（2000）与命令菜单（9999）。不占文档流。
// 暗色走 Tailwind dark: variant（html.dark 祖先命中），图标走 @lucide/vue。
//
// 样式分工（见 docs/architecture/styles.md）：布局 / 间距 / 颜色用 Tailwind
// class，进入 / 退出 / 位移动画用 <style scoped>（TransitionGroup 的 name
// 挂在 scoped transition 类上）。

import { Check, Info, AlertTriangle, XCircle, X } from '@lucide/vue'
import { useI18n } from '@/i18n'
import { useNotifyStore, type Toast, type ToastAction, type ToastType } from '@/stores/notify'

const { t } = useI18n()
const notify = useNotifyStore()

/** 点击操作:执行动作并关闭该条(避免浮层挡住 lightbox / 设置页)。 */
function runAction(toast: Toast, action: ToastAction) {
  action.onClick()
  notify.dismiss(toast.id)
}

const iconFor: Record<ToastType, typeof Check> = {
  success: Check,
  info: Info,
  warning: AlertTriangle,
  error: XCircle,
}

const iconColorFor: Record<ToastType, string> = {
  success: 'text-green-600 dark:text-green-400',
  info: 'text-blue-600 dark:text-blue-400',
  warning: 'text-amber-600 dark:text-amber-400',
  error: 'text-red-600 dark:text-red-400',
}
</script>

<template>
  <Teleport to="body">
    <TransitionGroup
      tag="div"
      name="velo-toast"
      class="fixed top-12 right-4 z-[1500] flex w-80 flex-col gap-2"
    >
      <div
        v-for="toast in notify.toasts"
        :key="toast.id"
        class="flex items-start gap-2.5 rounded-lg bg-[var(--surface-3)] px-4 py-3 shadow-[var(--shadow-popover)] ring-1 ring-black/5 dark:ring-white/10"
        role="alert"
      >
        <component
          :is="iconFor[toast.type]"
          :size="18"
          class="mt-0.5 shrink-0"
          :class="iconColorFor[toast.type]"
          aria-hidden="true"
        />
        <div class="min-w-0 flex-1">
          <span class="block break-words text-sm text-gray-700 dark:text-gray-200">
            <template v-if="toast.segments">
              <template v-for="(seg, idx) in toast.segments" :key="idx">
                <template v-if="typeof seg === 'string'">{{ seg }}</template>
                <button
                  v-else
                  type="button"
                  class="inline cursor-pointer rounded align-baseline text-sm underline underline-offset-2 text-[var(--md-primary-color)] transition-opacity hover:opacity-80"
                  @click="runAction(toast, seg)"
                >{{ seg.label }}</button>
              </template>
            </template>
            <template v-else>
              {{ toast.message }}
            </template>
          </span>
          <div
            v-if="toast.actions?.length"
            class="mt-1 flex flex-wrap items-center gap-3"
          >
            <button
              v-for="(act, idx) in toast.actions"
              :key="idx"
              type="button"
              class="cursor-pointer rounded text-sm underline underline-offset-2 text-gray-500 transition-colors hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-100"
              @click="runAction(toast, act)"
            >
              {{ act.label }}
            </button>
          </div>
        </div>
        <button
          type="button"
          class="mt-0.5 shrink-0 rounded text-gray-400 transition-colors hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
          :aria-label="t('shell.toast.closeAria')"
          @click="notify.dismiss(toast.id)"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </div>
    </TransitionGroup>
  </Teleport>
</template>

<style scoped>
.velo-toast-enter-active,
.velo-toast-leave-active,
.velo-toast-move {
  transition: all 0.25s ease;
}
.velo-toast-enter-from,
.velo-toast-leave-to {
  opacity: 0;
  transform: translateX(100%);
}
.velo-toast-leave-active {
  position: absolute;
}
</style>
