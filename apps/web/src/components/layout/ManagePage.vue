<script setup lang="ts">
/**
 * The reader of a management page: a conclusion, one line about it, the usual actions, then the content.
 * Content groups are `<section class="manage-section">` with an `h2`.
 */
defineProps<{
  title: string;
  titleHint?: string;
  lead?: string;
  /** The title or the lead is still being read, and may grow above the actions. */
  pending?: boolean;
  /** Says what kind of thing the title names. */ kicker?: string;
}>();
</script>

<template>
  <article class="manage-page">
    <div class="reader-head">
      <p v-if="kicker" class="reader-kicker">{{ kicker }}</p>
      <h1 class="reader-title" :title="titleHint">{{ title }}</h1>
      <div v-if="$slots.tools" class="manage-page__tools"><slot name="tools" /></div>
    </div>
    <p v-if="lead" class="manage-page__lead">{{ lead }}</p>
    <div v-if="$slots.actions" class="manage-page__actions" :data-held="pending"><slot name="actions" /></div>
    <slot />
  </article>
</template>

<style scoped>
.manage-page {
  max-width: 40rem;
  overflow-wrap: anywhere;
}

/* The rarer actions on what the page is about stand at the end of its heading. */
.manage-page__tools {
  --control-height-sm: var(--control-height);

  position: absolute;
  top: 0;
  right: 0;
}

.manage-page .reader-head {
  position: relative;
}

.manage-page__lead {
  margin-top: var(--space-4);
  font-size: var(--text-lg);
  line-height: 1.8;
}

.manage-page__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-6);
}

.manage-page :deep(.manage-section) {
  margin-top: var(--space-8);
}

.manage-page :deep(.manage-section > h2) {
  margin-bottom: var(--space-2);
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.5;
}

.manage-page :deep(.manage-note) {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* Key and value pairs of the current state. */
.manage-page :deep(.manage-kv) {
  display: grid;
  grid-template-columns: 8rem minmax(0, 1fr);
  gap: var(--space-2) var(--space-4);
  margin: 0;
}

.manage-page :deep(.manage-kv dt) {
  color: var(--fg-muted);
}

.manage-page :deep(.manage-kv dd) {
  margin: 0;
}

/* The page is the frame: boxed groups drop their border and line up with the headings. */
.manage-page :deep(.ui-box:not(.manage-box)) {
  border: 0;
  border-radius: 0;
}

.manage-page :deep(.ui-box:not(.manage-box) > .ui-box__header),
.manage-page :deep(.ui-box:not(.manage-box) > .ui-box__body--padded),
.manage-page :deep(.ui-box:not(.manage-box) > .ui-box__footer) {
  padding-inline: 0;
}

/* Rows inside the column line up with the headings instead of sitting in a box. */
.manage-page :deep(.ui-box-row) {
  padding-inline: 0;
}

@media (max-width: 767px) {
  .manage-page :deep(.manage-kv) {
    grid-template-columns: 6.5rem minmax(0, 1fr);
  }
}
</style>
