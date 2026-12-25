<script setup lang="ts">
import type { SessionDetail, WorkSessionRecord } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import SessionAgentReads from "./SessionAgentReads.vue";
import SessionPanelActivity from "./SessionPanelActivity.vue";
import SessionPanelFacts from "./SessionPanelFacts.vue";
import SessionPanelHistory from "./SessionPanelHistory.vue";
import SessionPanelLinks from "./SessionPanelLinks.vue";
import SessionPanelTiming from "./SessionPanelTiming.vue";

/** Everything behind a record, folded; the facts head it when it stands beside the text. */
defineProps<{ detail: SessionDetail; showFacts?: boolean }>();
const emit = defineEmits<{
  addLink: [session: WorkSessionRecord];
  removeLink: [sessionId: string, relatedSessionId: string, title: string];
  voidRecord: [target: VoidTarget];
  restoreRecord: [target: VoidTarget];
}>();
</script>

<template>
  <div class="session-side">
    <SessionPanelFacts v-if="showFacts" :detail="detail" boxed />
    <div>
      <SessionPanelActivity
        :detail="detail"
        @void-record="emit('voidRecord', $event)"
        @restore-record="emit('restoreRecord', $event)"
      />
      <SessionPanelLinks
        :detail="detail"
        @add-link="emit('addLink', $event)"
        @remove-link="(sessionId, relatedId, title) => emit('removeLink', sessionId, relatedId, title)"
      />
      <SessionPanelHistory :detail="detail" />
      <SessionPanelTiming :detail="detail" />
      <SessionAgentReads />
    </div>
  </div>
</template>

<style scoped>
.session-side {
  display: grid;
  align-content: start;
  gap: var(--space-6);
}

/* Folded sections keep to the text's column while the facts stand beside it. */
@container side-panel (min-width: 900px) and (max-width: 1099.98px) {
  .session-side {
    padding-right: calc(176px + var(--space-12));
  }
}
</style>
