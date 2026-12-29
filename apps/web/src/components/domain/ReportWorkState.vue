<script setup lang="ts">
import { computed } from "vue";
import type { ReportWork } from "@work-intelligence/core";
import { reportWorkVisual } from "../../utils/status";

/** Where one work stands: the mark of its state, and the sentence the copied report says it with. */
const props = defineProps<{ work: ReportWork; text: string }>();
const visual = computed(() => reportWorkVisual(props.work));
</script>

<template>
  <span class="report-work-state" :data-state="work.state">
    <component :is="visual.icon" :size="16" :class="`tone-${visual.tone}`" aria-hidden="true" />
    <span>{{ text }}</span>
  </span>
</template>

<style scoped>
.report-work-state {
  display: flex;
  gap: var(--space-2);
  min-width: 0;
  font-size: var(--text-sm);
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.report-work-state svg {
  flex: none;
  margin-top: 3px;
}

.tone-success {
  color: var(--success);
}
.tone-danger {
  color: var(--danger);
}
.tone-attention {
  color: var(--attention);
}
.tone-accent {
  color: var(--accent);
}
.tone-neutral {
  color: var(--fg-muted);
}
</style>
