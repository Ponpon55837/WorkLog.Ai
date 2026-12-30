<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import type { SessionDetail, WorkSessionRecord } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { useRelatedWorkStore } from "../../stores/related-work";
import SessionAgentReads from "./SessionAgentReads.vue";
import SessionPanelActivity from "./SessionPanelActivity.vue";
import SessionPanelFacts from "./SessionPanelFacts.vue";
import SessionPanelHistory from "./SessionPanelHistory.vue";
import SessionPanelLinks from "./SessionPanelLinks.vue";
import SessionPanelTiming from "./SessionPanelTiming.vue";

/** Everything behind a record, folded. The facts head it beside the text and close it under the text. */
const props = defineProps<{ detail: SessionDetail; beside?: boolean }>();
const emit = defineEmits<{
  addLink: [session: WorkSessionRecord];
  removeLink: [sessionId: string, relatedSessionId: string, title: string];
  voidRecord: [target: VoidTarget];
  restoreRecord: [target: VoidTarget];
}>();
const { data: related, error: relatedFailed } = storeToRefs(useRelatedWorkStore());
/** The related work stands above the later folds, and goes when there is none. */
const relatedPending = computed(
  () =>
    !props.detail.session.voided && props.detail.project.status === "tracked" && !related.value && !relatedFailed.value,
);
</script>

<template>
  <div class="session-side">
    <SessionPanelFacts v-if="beside" :detail="detail" boxed />
    <div class="session-side__folds">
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
      <SessionPanelHistory :data-held="relatedPending" :detail="detail" />
      <SessionPanelTiming :data-held="relatedPending" :detail="detail" />
      <SessionAgentReads :data-held="relatedPending" />
    </div>
    <SessionPanelFacts v-if="!beside" class="session-side__facts" :detail="detail" />
  </div>
</template>

<style scoped>
.session-side {
  display: grid;
  align-content: start;
  gap: var(--space-6);
}

.session-side__facts {
  margin-top: var(--space-2);
}

.session-side__folds > :not(:first-child) {
  margin-top: var(--space-1);
}

/* Folded sections keep to the text's column; the facts stand in the panel's right margin, level with the title. */
@container side-panel (min-width: 900px) and (max-width: 1099.98px) {
  .session-side {
    padding-right: calc(176px + var(--space-12));
  }

  .session-side__facts {
    position: absolute;
    top: calc(var(--space-4) + var(--space-1));
    right: max(var(--reader-gutter, var(--space-6)), (100% - var(--reader-measure, 864px)) / 2);
    width: 176px;
    margin-top: 0;
  }

  .session-side__facts :deep(dl) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
