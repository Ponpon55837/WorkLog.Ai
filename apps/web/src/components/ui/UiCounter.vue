<script setup lang="ts">
withDefaults(defineProps<{ count: number | string; tone?: "default" | "attention" }>(), { tone: "default" });
</script>

<template>
  <!-- Keyed by the value so a changed count re-runs the pop and draws the eye to it. -->
  <span :key="count" :class="['ui-counter', `ui-counter--${tone}`]">{{ count }}</span>
</template>

<style scoped>
.ui-counter {
  display: inline-grid;
  place-items: center;
  min-width: 22px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--fg) 12%, transparent);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  animation: wi-pop var(--duration-base) var(--ease-out);
}

.ui-counter--attention {
  background: var(--attention-counter);
  color: var(--fg);
}
</style>
