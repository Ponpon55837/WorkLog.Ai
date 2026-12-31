<script setup lang="ts">
import type { DecisionStanding } from "../../utils/decision-follow-up";
import StatusLabel from "./StatusLabel.vue";

/** What became of a decision the user made, in one line. */
defineProps<{ standing: DecisionStanding }>();
</script>

<template>
  <span class="decision-follow-up" data-testid="decision-follow-up">
    <StatusLabel :status="standing.visual" />
    <span v-if="standing.note" class="decision-follow-up__note">{{ standing.note }}</span>
  </span>
</template>

<style scoped>
.decision-follow-up {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-2);
  min-width: 0;
}

.decision-follow-up__note {
  color: var(--fg-muted);
  overflow-wrap: anywhere;
}
</style>
