<script setup lang="ts">
import { computed } from "vue";
import { PhArrowCounterClockwise, PhProhibit, PhTrash, PhWarning } from "@phosphor-icons/vue";
import type { SessionDetail } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { formatDate, formatReadableSummary } from "../../utils/format";
import { hasVerificationGaps, sessionVerificationVisual } from "../../utils/status";
import { markedName } from "../../utils/record-mark";
import { unreadableNote } from "../../utils/unreadable";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import WorkSummarySections from "./WorkSummarySections.vue";
import { t } from "../../i18n";

const props = defineProps<{ detail: SessionDetail; deleting?: boolean }>();
const emit = defineEmits<{ restoreRecord: [target: VoidTarget]; deleteRecord: [target: VoidTarget] }>();

const session = computed(() => props.detail.session);
const redactionCount = computed(() => session.value.redactionCount ?? 0);
const verification = computed(() => sessionVerificationVisual(session.value));
/** The five-part summary says so in its own place. */
const unreadable = computed(() => unreadableNote(session.value.unreadable?.filter((part) => part !== "workSummary")));
const gaps = computed(() => session.value.verification?.gaps ?? []);
const sessionTarget = computed<VoidTarget>(() => ({
  type: "session",
  id: session.value.id,
  sessionId: session.value.id,
  title: markedName(session.value.title, { time: session.value.completedAt }),
}));
</script>

<template>
  <header>
    <h2 class="reader-title session-panel__title">{{ session.title }}</h2>
    <div class="session-panel__state">
      <span :class="['session-panel__status', `is-${verification.tone}`]">
        <component :is="verification.icon" :size="16" aria-hidden="true" />{{ verification.label }}
      </span>
      <UiLabel v-if="session.voided" tone="danger" :icon="PhProhibit">{{ t("session.voidedLabel") }}</UiLabel>
    </div>
  </header>
  <slot />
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
      ><UiButton
        size="sm"
        variant="danger"
        :icon="PhTrash"
        :loading="deleting"
        @click="emit('deleteRecord', sessionTarget)"
        >{{ t("session.deletePermanently") }}</UiButton
      ></template
    >
  </UiFlash>
  <p class="reader-lead session-panel__summary">{{ formatReadableSummary(session.summary) }}</p>
  <p v-if="redactionCount > 0" class="reader-caution" role="status">
    <PhWarning :size="18" aria-hidden="true" />{{ t("session.sensitiveValuesRedacted", { redactionCount }) }}
  </p>

  <p v-if="unreadable" class="reader-caution" role="status" data-testid="session-unreadable">
    <PhWarning :size="18" aria-hidden="true" />{{ unreadable }}
  </p>

  <WorkSummarySections
    :summary="session.workSummary"
    :unreadable="session.unreadable?.includes('workSummary')"
    :next-step-statuses="detail.nextStepStatuses"
    :verification="session.verification?.summary"
    :gaps="gaps"
    :gaps-note="hasVerificationGaps(session) ? t('session.partiallyVerifiedNote') : undefined"
    :failed="session.verification?.status === 'failed'"
  >
    <template v-if="$slots.decisions" #decisions><slot name="decisions" /></template>
  </WorkSummarySections>
  <slot name="after" />
</template>

<style scoped>
.session-panel__state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-4);
  margin-top: var(--space-3);
}

.session-panel__status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-md);
  font-weight: 500;
}

.session-panel__status.is-success {
  color: var(--success);
}
.session-panel__status.is-attention {
  color: var(--attention);
}
.session-panel__status.is-danger {
  color: var(--danger);
}
.session-panel__status.is-neutral {
  color: var(--fg-muted);
}

.session-panel__summary {
  color: var(--fg);
  white-space: pre-line;
}
</style>
