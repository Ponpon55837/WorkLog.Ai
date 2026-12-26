<script setup lang="ts">
import type { RecordFact } from "../../utils/record-facts";

/**
 * The facts of the record being read. A page renders them twice, under the title and in the column beside the record;
 * only the copy that fits the reader's width is shown.
 */
defineProps<{ facts: readonly RecordFact[]; placement: "under" | "beside" }>();
</script>

<template>
  <dl :class="['record-facts', `record-facts--${placement}`]">
    <div v-for="fact in facts" :key="fact.label">
      <dt>{{ fact.label }}</dt>
      <dd v-for="line in fact.code" :key="line">
        <code>{{ line }}</code>
      </dd>
      <dd v-if="!fact.code?.length">
        <time v-if="fact.datetime" :data-testid="fact.testid" :datetime="fact.datetime" :title="fact.title">{{
          fact.text
        }}</time>
        <template v-else>{{ fact.text }}</template>
      </dd>
    </div>
  </dl>
</template>

<style scoped>
.record-facts {
  display: grid;
  column-gap: var(--space-4);
  margin: 0;
  overflow-wrap: anywhere;
}

.record-facts--under {
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  margin-top: var(--space-8);
}

.record-facts dt {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.record-facts time {
  display: block;
}

.record-facts dd {
  margin: 0 0 var(--space-4);
}

.record-facts dd:not(:last-child) {
  margin-bottom: 0;
}

/* The width where Workbench puts the column beside the record. */
.record-facts--beside {
  display: none;
}

@container workbench-reader (min-width: 900px) {
  .record-facts--under {
    display: none;
  }

  .record-facts--beside {
    display: grid;
  }
}
</style>
