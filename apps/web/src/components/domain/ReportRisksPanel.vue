<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { storeToRefs } from "pinia";
import { PhCheck, PhXCircle } from "@phosphor-icons/vue";
import type { SessionDecisionRecord, WorkReport, WorkSessionRecord } from "@work-intelligence/core";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiStack from "../ui/UiStack.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import { useRowLimit } from "../../composables/useRowLimit";
import { DECIDED_DECISION_LIMIT, useReportsStore } from "../../stores/reports";
import { formatDate, formatRelative } from "../../utils/format";
import { reportReminder } from "../../utils/report-reminders";
import { sessionVerificationVisual, verificationStatus } from "../../utils/status";
import ReportSection from "./ReportSection.vue";
import { t } from "../../i18n";

const { report } = defineProps<{ report: WorkReport }>();
const emit = defineEmits<{
  "open-report-session": [sessionId: string | undefined];
}>();
const reportsStore = useReportsStore();
const { reportDecisionRecords } = storeToRefs(reportsStore);
const { limit, more } = useRowLimit();

const sessionsById = computed(() => new Map(report.sessions.map((session) => [session.id, session])));

/** The period's Sessions that changed files and did not verify all of it. */
const unverified = computed(() =>
  report.sessions
    .map((session) => ({ session, visual: sessionVerificationVisual(session) }))
    .filter(
      ({ session, visual }) => session.changedFiles.length > 0 && visual.label !== verificationStatus.passed.label,
    ),
);

/** The other risks: a verification one whose Sessions are all in the list above is left out. */
const reminders = computed(() => {
  const listed = new Set(unverified.value.map(({ session }) => session.id));
  return report.risks
    .filter(
      ({ kind, sourceSessionCount, sourceSessionIds }) =>
        kind !== "verification" ||
        sourceSessionCount > sourceSessionIds.length ||
        sourceSessionIds.some((id) => !listed.has(id)),
    )
    .map((risk) => reportReminder(risk, sessionsById.value));
});

/** The decisions of the period's work that no longer wait for the user. */
const decided = computed(() =>
  (reportDecisionRecords.value ?? []).filter(
    (decision) => decision.reviewStatus !== "pending" && sessionsById.value.has(decision.sessionId),
  ),
);

const truncated = computed(() => reportDecisionRecords.value?.length === DECIDED_DECISION_LIMIT);

function missingText(session: WorkSessionRecord): string {
  const { verification } = session;
  const told = verification?.gaps?.join(t("session.comma")) || verification?.summary;
  if (told) return told;
  return verification?.status === "failed"
    ? t("reports.failedWithoutReason")
    : sessionVerificationVisual(session).label;
}

function originText({ origin }: SessionDecisionRecord): string {
  if (origin === "user_requested") return t("reports.originUser");
  return t(origin === "agent_autonomous" ? "reports.originAgent" : "reports.originUnknown");
}

onMounted(() => reportsStore.setReportDecisionsActive(true));
onBeforeUnmount(() => reportsStore.setReportDecisionsActive(false));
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
        <div v-for="{ session, visual } in unverified.slice(0, limit('unverified'))" :key="session.id" role="listitem">
          <UiBoxRow clickable :title="session.title" @select="emit('open-report-session', session.id)">
            <template #leading>
              <span class="report-chapter__icon" role="img" :aria-label="visual.label" :title="visual.label">
                <component :is="visual.icon" :size="18" :class="`tone-${visual.tone}`" aria-hidden="true" />
              </span>
            </template>
            <template #meta>{{ missingText(session) }}</template>
          </UiBoxRow>
        </div>
      </div>
      <div v-if="unverified.length > limit('unverified')">
        <UiButton size="sm" variant="invisible" @click="more('unverified')">
          {{ t("reports.loadMoreRows", { count: unverified.length - limit("unverified") }) }}
        </UiButton>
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
      <p v-if="report.agentAutonomousDecisions.pendingItems.length === 0" class="report-chapter__muted">
        {{ t("reports.nothingAwaiting") }}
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
      <p v-if="truncated" class="report-chapter__muted">
        {{ t("reports.decidedTruncated", { limit: DECIDED_DECISION_LIMIT }) }}
      </p>
      <p v-if="reportDecisionRecords && decided.length === 0" class="report-chapter__muted">
        {{ t("reports.nothingDecided") }}
      </p>
      <div v-else-if="decided.length > 0" role="list" :aria-label="t('reports.decidedList')">
        <div v-for="decision in decided.slice(0, limit('decided'))" :key="decision.id" role="listitem">
          <UiBoxRow clickable :title="decision.text" @select="emit('open-report-session', decision.sessionId)">
            <template #leading>
              <span
                class="report-chapter__icon"
                role="img"
                :aria-label="t(decision.reviewStatus === 'rejected' ? 'status.decisionOverturned' : 'common.confirmed')"
              >
                <component
                  :is="decision.reviewStatus === 'rejected' ? PhXCircle : PhCheck"
                  :size="18"
                  :class="decision.reviewStatus === 'rejected' ? 'tone-danger' : undefined"
                  aria-hidden="true"
                />
              </span>
            </template>
            <template #meta
              >{{ originText(decision) }} ·
              {{ t("reports.fromWork", { title: sessionsById.get(decision.sessionId)!.title }) }}</template
            >
          </UiBoxRow>
        </div>
      </div>
      <div v-if="decided.length > limit('decided')">
        <UiButton size="sm" variant="invisible" @click="more('decided')">
          {{ t("reports.loadMoreRows", { count: decided.length - limit("decided") }) }}
        </UiButton>
      </div>
      <UiDisclosure
        v-if="report.decisions.length > 0"
        plain
        :title="t('reports.eventNotes')"
        :count="report.decisions.length"
        data-testid="report-event-notes"
      >
        <div role="list" :aria-label="t('reports.reportDecisionsList')">
          <div v-for="(decision, index) in report.decisions" :key="index" role="listitem">
            <UiBoxRow clickable :title="decision.summary" @select="emit('open-report-session', decision.sessionId)">
              <template #meta
                >{{ t("reports.fromWork", { title: decision.sessionTitle }) }} ·
                <time :title="formatDate(decision.occurredAt)">{{
                  formatRelative(decision.occurredAt)
                }}</time></template
              >
            </UiBoxRow>
          </div>
        </div>
      </UiDisclosure>
    </ReportSection>
    <ReportSection v-if="reminders.length > 0" :title="t('reports.otherReminders')" data-testid="report-record-gaps">
      <div role="list" :aria-label="t('reports.reportRisksList')">
        <div v-for="reminder in reminders" :key="reminder.key" role="listitem">
          <UiBoxRow
            :clickable="reminder.sessionIds.length > 0"
            :title="reminder.title"
            :meta="reminder.detail || undefined"
            @select="emit('open-report-session', reminder.sessionIds[0])"
          />
        </div>
      </div>
    </ReportSection>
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

.report-chapter__muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
