<script setup lang="ts">
/**
 * The right end of a reader's toolbar: position, record buttons, previous and next, full page. With a side column it
 * stands above that column (`target`); without one it stays at the end of the toolbar.
 */
defineProps<{
  target?: HTMLElement | null;
  /** Names the tools once they stand apart from their toolbar. */
  label: string;
}>();
</script>

<template>
  <Teleport v-if="target" :to="target">
    <div
      class="reader-tools reader-tools--beside"
      data-reader-bar
      role="toolbar"
      :aria-label="label"
      data-testid="reader-tools"
    >
      <slot />
    </div>
  </Teleport>
  <div v-else class="reader-tools" data-testid="reader-tools"><slot /></div>
</template>

<style scoped>
.reader-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-1);
  margin-inline-start: auto;
}

/*
 * One line on the side column's narrowest width, so the buttons touch and the line reaches into the column's left
 * padding. The sticky offset counts from inside the column's top padding, hence below zero.
 */
.reader-tools--beside {
  position: sticky;
  top: calc(-1 * var(--space-4));
  z-index: 2;
  flex-wrap: nowrap;
  gap: 0;
  margin: calc(-1 * var(--space-4)) 0 var(--space-3) calc(-1 * var(--space-6));
  white-space: nowrap;
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

/* The slot takes no box of its own, so the tools stick to the whole column. */
:global(.reader-tools-target) {
  display: contents;
}
</style>
