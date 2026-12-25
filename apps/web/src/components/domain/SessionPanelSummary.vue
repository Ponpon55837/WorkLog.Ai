<script setup lang="ts">
import { computed } from "vue";
import { RotateCcw, Trash2 } from "lucide-vue-next";
import type { SessionDetail } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { formatDate, formatReadableSummary } from "../../utils/format";
import { hasVerificationGaps, sessionVerificationVisual } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import StatusLabel from "./StatusLabel.vue";
import WorkSummarySections from "./WorkSummarySections.vue";
import { t } from "../../i18n";

const props = defineProps<{ detail: SessionDetail }>();
const emit = defineEmits<{ restoreRecord: [target: VoidTarget]; deleteRecord: [target: VoidTarget] }>();

const session = computed(() => props.detail.session);
const redactionCount = computed(() => session.value.redactionCount ?? 0);
const verification = computed(() => sessionVerificationVisual(session.value));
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
      ><UiButton size="sm" :icon="RotateCcw" @click="emit('restoreRecord', sessionTarget)">{{
        t("session.restore")
      }}</UiButton
      ><UiButton size="sm" variant="danger" :icon="Trash2" @click="emit('deleteRecord', sessionTarget)">{{
        t("session.deletePermanently")
      }}</UiButton></template
    >
  </UiFlash>
  <p class="session-panel__summary">{{ formatReadableSummary(session.summary) }}</p>
  <p v-if="redactionCount > 0" class="session-panel__redaction" role="status">
    {{ t("session.sensitiveValuesRedacted", { redactionCount }) }}
  </p>

  <WorkSummarySections :summary="session.workSummary" />

  <div class="session-panel__verification">
    <span class="session-panel__muted">{{ t("common.verification") }}</span>
    <StatusLabel :status="verification" />
    <span v-if="session.verification?.summary" class="session-panel__muted">{{ session.verification.summary }}</span>
    <div v-if="session.verification?.gaps?.length" class="session-panel__gaps" data-testid="verification-gaps">
      <strong>{{ t("session.verificationGaps") }}</strong>
      <ul>
        <li v-for="(gap, index) in session.verification.gaps" :key="index">{{ gap }}</li>
      </ul>
      <span v-if="hasVerificationGaps(session)" class="session-panel__muted">{{
        t("session.partiallyVerifiedNote")
      }}</span>
    </div>
  </div>
</template>

<style scoped>
.session-panel__verification {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
}

.session-panel__muted {
  color: var(--fg-muted);
}

.session-panel__gaps {
  flex-basis: 100%;
}

.session-panel__gaps ul {
  margin: var(--space-1) 0;
  padding-left: var(--space-4);
}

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
