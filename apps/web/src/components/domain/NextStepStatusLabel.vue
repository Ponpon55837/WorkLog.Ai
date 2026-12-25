<script setup lang="ts">
import { computed } from "vue";
import type { NextStepStatus } from "@work-intelligence/core";
import { nextStepNote, nextStepStatusVisual } from "../../utils/status";
import StatusLabel from "./StatusLabel.vue";

/** The status now of one next step, worded as the Open items page words it. */
const props = defineProps<{ status: NextStepStatus }>();
const note = computed(() => nextStepNote(props.status));
</script>

<template>
  <span class="next-step-status">
    <StatusLabel :status="nextStepStatusVisual[status]" />
    <span v-if="note" class="next-step-status__note">{{ note }}</span>
  </span>
</template>

<style scoped>
.next-step-status {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  margin-left: var(--space-2);
}

.next-step-status__note {
  color: var(--fg-muted);
  font-size: var(--text-xs);
}
</style>
