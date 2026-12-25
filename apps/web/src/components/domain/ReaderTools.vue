<script setup lang="ts">
/** The right end of a reader's toolbar: position, record buttons, previous and next, full page. */
</script>

<template>
  <div class="reader-tools" data-testid="reader-tools"><slot /></div>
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
</style>
