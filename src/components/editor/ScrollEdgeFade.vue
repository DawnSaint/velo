<script setup lang="ts">
defineProps<{
  top: boolean
  bottom: boolean
}>()
</script>

<template>
  <div
    class="scroll-edge-fade-top pointer-events-none absolute inset-x-0 top-0 z-[5] h-8 transition-opacity duration-200"
    :class="top ? 'opacity-100' : 'opacity-0'"
    aria-hidden="true"
  />
  <div
    class="scroll-edge-fade-bottom pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-10 transition-opacity duration-200"
    :class="bottom ? 'opacity-100' : 'opacity-0'"
    aria-hidden="true"
  />
</template>

<style scoped>
.scroll-edge-fade-top {
  background: linear-gradient(
    to bottom,
    var(--surface-2) 0%,
    color-mix(in srgb, var(--surface-2) 72%, transparent) 38%,
    color-mix(in srgb, var(--surface-2) 28%, transparent) 72%,
    transparent 100%
  );
}

.scroll-edge-fade-bottom {
  background: linear-gradient(
    to top,
    var(--surface-2) 0%,
    color-mix(in srgb, var(--surface-2) 72%, transparent) 38%,
    color-mix(in srgb, var(--surface-2) 28%, transparent) 72%,
    transparent 100%
  );
}
</style>
