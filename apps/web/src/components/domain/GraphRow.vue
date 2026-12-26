<script setup lang="ts">
/** A list row of the Connections page: a fixed-width icon, the title with a line under it, and a short value. */
defineProps<{ selected?: boolean; buttonTestid?: string }>();
const emit = defineEmits<{ select: [event: MouseEvent] }>();
</script>

<template>
  <div class="graph-row">
    <button
      type="button"
      class="graph-row__button"
      :aria-current="selected || undefined"
      :data-testid="buttonTestid"
      @click="emit('select', $event)"
    >
      <span class="graph-row__icon"><slot name="icon" /></span>
      <span class="graph-row__body">
        <span class="graph-row__title"><slot name="title" /></span>
        <span class="graph-row__meta"><slot name="meta" /></span>
        <slot />
      </span>
      <span class="graph-row__side"><slot name="side" /></span>
    </button>
  </div>
</template>

<style scoped>
.graph-row__button {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  column-gap: var(--space-3);
  align-items: center;
  width: 100%;
  min-height: 64px;
  padding: var(--space-2);
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  text-align: left;
}

.graph-row__button:hover {
  background: var(--bg-muted);
}

.graph-row__button[aria-current="true"] {
  background: var(--accent-soft);
}

.graph-row__icon {
  display: flex;
  justify-content: center;
  color: var(--fg-muted);
}

.graph-row__button[aria-current="true"] .graph-row__icon {
  color: var(--fg);
}

.graph-row__side {
  align-self: start;
  padding-top: 2px;
}

.graph-row__body,
.graph-row__title,
.graph-row__meta {
  display: block;
  min-width: 0;
  overflow-wrap: anywhere;
}

.graph-row__title {
  font-weight: 500;
}

.graph-row__button[aria-current="true"] .graph-row__title {
  font-weight: 600;
}

.graph-row__meta,
.graph-row__side {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
