<script setup lang="ts">
import { computed } from "vue";
import type { WorkReport } from "@work-intelligence/core";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiStack from "../ui/UiStack.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import { formatDate, formatRelative } from "../../utils/format";
import { insightKindLabels } from "../../utils/labels";
import { sessionVerificationVisual, verificationStatus } from "../../utils/status";
import ReportSection from "./ReportSection.vue";
import { t } from "../../i18n";

const { report } = defineProps<{ report: WorkReport }>();
const emit = defineEmits<{
  "open-report-session": [sessionId: string | undefined];
}>();

/** The period's Sessions that changed files and did not verify all of it. */
const unverified = computed(() =>
  report.sessions
    .map((session) => ({ session, visual: sessionVerificationVisual(session) }))
    .filter(
      ({ session, visual }) => session.changedFiles.length > 0 && visual.label !== verificationStatus.passed.label,
    ),
);

/** The other risks: a verification one that only repeats the list above is left out. */
const recordGaps = computed(() => {
  const listed = new Set(unverified.value.map(({ session }) => session.id));
  return report.risks.filter(
    (risk) => risk.kind !== "verification" || risk.sourceSessionIds.some((id) => !listed.has(id)),
  );
});
</script>

<template>
  <UiStack
    id="report-panel-risks"
    tag="section"
    class="report-chapter"
    role="tabpanel"
    aria-labelledby="report-tab-risks"
  >
    <p class="report-chapter__lead">{{ t("reports.risksAreListedNotJudged") }}</p>
    <ReportSection v-if="unverified.length > 0" :title="t('reports.notFullyVerified')">
      <div role="list" :aria-label="t('reports.notFullyVerified')">
        <div v-for="{ session, visual } in unverified" :key="session.id" role="listitem">
          <UiBoxRow clickable :title="session.title" @select="emit('open-report-session', session.id)">
            <template #leading>
              <span class="report-chapter__icon" role="img" :aria-label="visual.label" :title="visual.label">
                <component :is="visual.icon" :size="18" :class="`tone-${visual.tone}`" aria-hidden="true" />
              </span>
            </template>
            <template #meta>{{ session.verification?.gaps?.join(t("session.comma")) || visual.label }}</template>
          </UiBoxRow>
        </div>
      </div>
    </ReportSection>
    <ReportSection :title="t('reports.decisionsAwaitingYou')" data-testid="report-agent-autonomous-decisions">
      <UiFlash
        v-if="report.agentAutonomousDecisions.pending > report.agentAutonomousDecisions.pendingItems.length"
        tone="attention"
      >
        {{
          t("reports.showingTheLatestOfAwaiting", {
            length: report.agentAutonomousDecisions.pendingItems.length,
            pending: report.agentAutonomousDecisions.pending,
          })
        }}
      </UiFlash>
      <p v-if="report.agentAutonomousDecisions.total === 0" class="report-chapter__muted">
        {{ t("reports.nothingAwaiting") }}
      </p>
      <p v-else-if="report.agentAutonomousDecisions.pendingItems.length === 0" class="report-chapter__muted">
        {{ t("reports.allAutonomousDecisionsThisPeriod") }}
        {{ t("reports.decisions0AwaitingConfirmation", { total: report.agentAutonomousDecisions.total }) }}
      </p>
      <div v-else role="list" :aria-label="t('reports.agentAutonomousDecisionsToConfirm')">
        <div v-for="decision in report.agentAutonomousDecisions.pendingItems" :key="decision.id" role="listitem">
          <UiBoxRow clickable :title="decision.text" @select="emit('open-report-session', decision.sessionId)">
            <template #labels
              ><UiLabel tone="attention">{{ t("common.unconfirmed") }}</UiLabel></template
            >
            <template #meta>{{ t("reports.fromWork", { title: decision.sessionTitle }) }}</template>
            <template #trailing>
              <UiButton size="sm" @click="emit('open-report-session', decision.sessionId)">{{
                t("reports.decide")
              }}</UiButton>
            </template>
          </UiBoxRow>
        </div>
      </div>
    </ReportSection>
    <ReportSection :title="t('reports.alreadyDecided')">
      <p v-if="report.decisions.length === 0" class="report-chapter__muted">
        {{ t("reports.nothingDecided") }}
      </p>
      <div v-else role="list" :aria-label="t('reports.reportDecisionsList')">
        <div v-for="(decision, index) in report.decisions" :key="index" role="listitem">
          <UiBoxRow clickable :title="decision.summary" @select="emit('open-report-session', decision.sessionId)">
            <template #meta
              >{{ t("reports.fromWork", { title: decision.sessionTitle }) }} ·
              <time :title="formatDate(decision.occurredAt)">{{ formatRelative(decision.occurredAt) }}</time></template
            >
          </UiBoxRow>
        </div>
      </div>
    </ReportSection>
    <UiDisclosure
      v-if="recordGaps.length > 0"
      plain
      :title="t('reports.recordGaps')"
      :count="recordGaps.length"
      data-testid="report-record-gaps"
    >
      <div role="list" :aria-label="t('reports.reportRisksList')">
        <div v-for="insight in recordGaps" :key="insight.label + insight.detail" role="listitem">
          <UiBoxRow
            clickable
            :title="insight.label"
            :meta="t('reports.sourceSessionCount', { length: insight.sourceSessionIds.length })"
            @select="emit('open-report-session', insight.sourceSessionIds[0])"
          >
            <template #labels
              ><UiLabel tone="attention">{{ insightKindLabels[insight.kind] }}</UiLabel></template
            >
            <p class="reports__row-detail">{{ insight.detail }}</p>
          </UiBoxRow>
        </div>
      </div>
    </UiDisclosure>
  </UiStack>
</template>

<style scoped>
.report-chapter {
  gap: var(--space-8);
}

/* One width for every result's icon, so the titles of a list start on one edge. */
.report-chapter__icon {
  display: inline-flex;
  justify-content: center;
  width: 18px;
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
.tone-neutral {
  color: var(--fg-muted);
}

.report-chapter :deep(.ui-box-row) {
  margin-inline: calc(-1 * var(--space-2));
  padding-inline: var(--space-2);
  border-radius: var(--radius);
}

.report-chapter__lead {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-lg);
}

.report-chapter__muted,
.reports__row-detail {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
