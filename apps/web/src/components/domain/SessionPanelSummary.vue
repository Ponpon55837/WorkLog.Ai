<script setup lang="ts">
import { computed } from "vue";
import { PhArrowCounterClockwise, PhProhibit, PhTrash } from "@phosphor-icons/vue";
import type { SessionDetail } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { formatDate, formatReadableSummary } from "../../utils/format";
import { hasVerificationGaps, sessionVerificationVisual } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import StatusLabel from "./StatusLabel.vue";
import WorkSummarySections from "./WorkSummarySections.vue";
import { t } from "../../i18n";

const props = defineProps<{ detail: SessionDetail }>();
const emit = defineEmits<{ restoreRecord: [target: VoidTarget]; deleteRecord: [target: VoidTarget] }>();

const session = computed(() => props.detail.session);
const redactionCount = computed(() => session.value.redactionCount ?? 0);
const verification = computed(() => sessionVerificationVisual(session.value));
const gaps = computed(() => session.value.verification?.gaps ?? []);
const sessionTarget = computed<VoidTarget>(() => ({
  type: "session",
  id: session.value.id,
  sessionId: session.value.id,
  title: session.value.title,
}));
</script>

<template>
  <header class="session-panel__heading">
    <h2 class="session-panel__title">{{ session.title }}</h2>
    <div class="session-panel__state">
      <StatusLabel :status="verification" />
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
      ><UiButton size="sm" variant="danger" :icon="PhTrash" @click="emit('deleteRecord', sessionTarget)">{{
        t("session.deletePermanently")
      }}</UiButton></template
    >
  </UiFlash>
  <p class="session-panel__summary">{{ formatReadableSummary(session.summary) }}</p>
  <p v-if="redactionCount > 0" class="session-panel__redaction" role="status">
    {{ t("session.sensitiveValuesRedacted", { redactionCount }) }}
  </p>

  <WorkSummarySections :summary="session.workSummary" :verification="session.verification?.summary">
    <section v-if="gaps.length" class="session-panel__gaps" data-testid="verification-gaps">
      <h3>{{ t("session.verificationGapsAtFinish") }}</h3>
      <ul>
        <li v-for="(gap, index) in gaps" :key="index">{{ gap }}</li>
      </ul>
      <p v-if="hasVerificationGaps(session)" class="session-panel__gaps-note">
        {{ t("session.partiallyVerifiedNote") }}
      </p>
    </section>
  </WorkSummarySections>
</template>

<style scoped>
.session-panel__heading {
  display: grid;
  gap: var(--space-2);
}

.session-panel__title {
  color: var(--fg);
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.session-panel__state {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.session-panel__gaps h3 {
  margin-bottom: var(--space-2);
  font-size: var(--text-md);
}

.session-panel__gaps ul {
  margin: 0;
  padding-left: 20px;
  line-height: 1.6;
}

.session-panel__summary {
  color: var(--fg);
  font-size: var(--text-lg);
  line-height: 1.6;
  white-space: pre-line;
}

.session-panel__gaps-note {
  margin-top: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.session-panel__redaction {
  margin: calc(var(--space-2) * -1) 0 var(--space-4);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
