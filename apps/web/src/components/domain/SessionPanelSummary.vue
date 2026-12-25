<script setup lang="ts">
import { computed } from "vue";
import { PhArrowCounterClockwise, PhTrash } from "@phosphor-icons/vue";
import type { SessionDetail } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { formatDate, formatReadableSummary } from "../../utils/format";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import WorkSummarySections from "./WorkSummarySections.vue";
import { t } from "../../i18n";

const props = defineProps<{ detail: SessionDetail }>();
const emit = defineEmits<{ restoreRecord: [target: VoidTarget]; deleteRecord: [target: VoidTarget] }>();

const session = computed(() => props.detail.session);
const redactionCount = computed(() => session.value.redactionCount ?? 0);
const sessionTarget = computed<VoidTarget>(() => ({
  type: "session",
  id: session.value.id,
  sessionId: session.value.id,
  title: session.value.title,
}));
</script>

<template>
  <UiFlash v-if="session.voided" tone="attention" :title="t('session.thisSessionIsVoided')">
    {{
      t("session.hiddenFromTheWorkHistory", {
        reason: session.voided.reason,
        date: formatDate(session.voided.at),
      })
    }}
    <template #actions
      ><UiButton size="sm" :icon="PhArrowCounterClockwise" @click="emit('restoreRecord', sessionTarget)">{{
        t("session.restore")
      }}</UiButton
      ><UiButton size="sm" variant="danger" :icon="PhTrash" @click="emit('deleteRecord', sessionTarget)">{{
        t("session.deletePermanently")
      }}</UiButton></template
    >
  </UiFlash>
  <p class="session-panel__summary">{{ formatReadableSummary(session.summary) }}</p>
  <p v-if="redactionCount > 0" class="session-panel__redaction" role="status">
    {{ t("session.sensitiveValuesRedacted", { redactionCount }) }}
  </p>

  <WorkSummarySections :summary="session.workSummary" :next-step-statuses="detail.nextStepStatuses" />
</template>

<style scoped>
.session-panel__summary {
  color: var(--fg);
  font-size: var(--text-lg);
  line-height: 1.6;
  white-space: pre-line;
}

.session-panel__redaction {
  margin: calc(var(--space-2) * -1) 0 var(--space-4);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
