<script setup lang="ts">
import type { NextStepStatus } from "@work-intelligence/core";
import { nextStepStatusVisual } from "../../utils/status";
import ItemClosingNote from "./ItemClosingNote.vue";
import StatusLabel from "./StatusLabel.vue";

/** The status now of one next step and who gave it, worded as the Open items page words it. */
defineProps<{ status: NextStepStatus }>();
</script>

<template>
  <span class="next-step-status">
    <StatusLabel :status="nextStepStatusVisual[status.status]" /><ItemClosingNote
      v-if="status.closedBy"
      :status="status"
    />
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
</style>
