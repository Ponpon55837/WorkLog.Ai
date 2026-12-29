<script setup lang="ts">
import UiCounter from "../ui/UiCounter.vue";

/** A headed part of a report chapter: the chapters read as one article, without cards. */
defineProps<{ title: string; count?: number; note?: string }>();
</script>

<template>
  <section class="report-section">
    <div class="report-section__head">
      <h3 class="report-section__title">{{ title }} <UiCounter v-if="count !== undefined" :count="count" /></h3>
      <slot name="actions" />
    </div>
    <p v-if="note" class="report-section__note">{{ note }}</p>
    <slot />
  </section>
</template>

<style scoped>
.report-section {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}

.report-section__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.report-section__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.5;
}

.report-section__note {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* Rows start where the text does; the hover background reaches a little past it. */
.report-section :deep(.ui-box-row) {
  margin-inline: calc(-1 * var(--space-2));
  padding-inline: var(--space-2);
  border-radius: var(--radius);
}
</style>
