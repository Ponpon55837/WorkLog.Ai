<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { PhCheck, PhXCircle } from "@phosphor-icons/vue";
import type { ReportPage, SessionDecisionRecord, WorkSessionRecord } from "@work-intelligence/core";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiLabel from "../ui/UiLabel.vue";
import ReportListFoot from "./ReportListFoot.vue";
import UiStack from "../ui/UiStack.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import type { ReportLists } from "../../composables/useReportLists";
import { useReportsStore } from "../../stores/reports";
import { formatDate, formatRelative } from "../../utils/format";
import { listCount } from "../../utils/list-count";
import { reportReminder } from "../../utils/report-reminders";
import { sessionVerificationVisual } from "../../utils/status";
import ReportSection from "./ReportSection.vue";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

const { report, lists } = defineProps<{
  report: ReportPage;
  lists: Pick<ReportLists, "unverified" | "pendingDecisions" | "decidedDecisions">;
}>();
const emit = defineEmits<{
  "open-report-session": [sessionId: string | undefined];
}>();
const reportsStore = useReportsStore();

/** The period's Sessions that changed files and did not verify all of it. */
const unverified = computed(() =>
  lists.unverified.items.map((session) => ({ session, visual: sessionVerificationVisual(session) })),
);

/** The report holds the newest ones; the list says all of them once it is read. */
const pending = computed(() =>
  lists.pendingDecisions.loaded ? lists.pendingDecisions.items : report.agentAutonomousDecisions.pendingItems,
);

/** The other risks: a verification one whose Sessions are all in the list above is left out. */
const reminders = computed(() =>
  report.risks.filter(({ kind, withoutFiles }) => kind !== "verification" || withoutFiles !== 0).map(reportReminder),
);

const notes = computed(() =>
  listCount(
    { listed: report.notes.items.length, total: report.notes.total, complete: false },
    { part: "reports.notesListed" },
  ),
);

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

onMounted(() => reportsStore.setReportRisksActive(true));
onBeforeUnmount(() => reportsStore.setReportRisksActive(false));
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
    <ReportSection
      v-if="unverified.length > 0 || lists.unverified.hasMore || lists.unverified.error"
      :title="t('reports.notFullyVerified')"
    >
      <div v-if="unverified.length > 0" role="list" :aria-label="t('reports.notFullyVerified')">
        <div v-for="{ session, visual } in unverified" :key="session.id" role="listitem">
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
      <ReportListFoot name="unverified" :list="lists.unverified" />
    </ReportSection>
    <ReportSection :title="t('reports.decisionsAwaitingYou')" data-testid="report-agent-autonomous-decisions">
      <p v-if="report.agentAutonomousDecisions.pending === 0" class="report-chapter__muted">
        {{ t("reports.nothingAwaiting") }}
      </p>
      <div v-else-if="pending.length > 0" role="list" :aria-label="t('reports.agentAutonomousDecisionsToConfirm')">
        <div v-for="decision in pending" :key="decision.id" role="listitem">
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
      <ReportListFoot name="pendingDecisions" :list="lists.pendingDecisions" />
    </ReportSection>
    <ReportSection :title="t('reports.alreadyDecided')">
      <p
        v-if="
          nothingListed({
            rows: lists.decidedDecisions.total,
            read: lists.decidedDecisions.loaded,
            error: lists.decidedDecisions.error,
          })
        "
        class="report-chapter__muted"
      >
        {{ t("reports.nothingDecided") }}
      </p>
      <div v-else-if="lists.decidedDecisions.items.length > 0" role="list" :aria-label="t('reports.decidedList')">
        <div v-for="decision in lists.decidedDecisions.items" :key="decision.id" role="listitem">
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
              >{{ originText(decision) }} · {{ t("reports.fromWork", { title: decision.sessionTitle }) }}</template
            >
          </UiBoxRow>
        </div>
      </div>
      <ReportListFoot name="decidedDecisions" :list="lists.decidedDecisions" />
      <UiDisclosure
        v-if="report.notes.items.length > 0"
        plain
        class="report-chapter__notes"
        :title="t('reports.eventNotes')"
        :count="notes.count"
        data-testid="report-event-notes"
      >
        <div role="list" :aria-label="t('reports.eventNotes')">
          <div v-for="(note, index) in report.notes.items" :key="index" role="listitem">
            <UiBoxRow clickable :title="note.summary" @select="emit('open-report-session', note.sessionId)">
              <template #meta
                >{{ t("reports.fromWork", { title: note.sessionTitle }) }} ·
                <time :title="formatDate(note.occurredAt)">{{ formatRelative(note.occurredAt) }}</time></template
              >
            </UiBoxRow>
          </div>
        </div>
        <p v-if="notes.note" class="report-chapter__listed" data-testid="report-notes-listed">{{ notes.note }}</p>
      </UiDisclosure>
    </ReportSection>
    <ReportSection v-if="reminders.length > 0" :title="t('reports.otherReminders')" data-testid="report-record-gaps">
      <div role="list" :aria-label="t('reports.reportRisksList')">
        <div v-for="reminder in reminders" :key="reminder.key" role="listitem">
          <UiBoxRow
            :clickable="reminder.sessionId !== undefined"
            :title="reminder.title"
            :meta="reminder.detail || undefined"
            @select="emit('open-report-session', reminder.sessionId)"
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

/* Rows inside a frame start where the sentence below them does. */
.report-chapter__notes :deep(.ui-box-row) {
  margin-inline: 0;
  padding-inline: var(--space-3);
}

.report-chapter__lead {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-lg);
}

.report-chapter__listed {
  margin: 0;
  padding: var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.report-chapter__muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
