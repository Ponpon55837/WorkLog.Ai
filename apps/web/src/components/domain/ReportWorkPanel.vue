<script setup lang="ts">
import { computed } from "vue";
import type { ReportPage, ReportSpanningSession, WorkSessionRecord } from "@work-intelligence/core";
import SessionRow from "./SessionRow.vue";
import ReportListFoot from "./ReportListFoot.vue";
import type { ReportList, ReportLists } from "../../composables/useReportLists";
import VerificationBreakdown from "./VerificationBreakdown.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiGroupLabel from "../ui/UiGroupLabel.vue";
import UiStack from "../ui/UiStack.vue";
import { formatDate } from "../../utils/format";
import { partiallyVerifiedSessions } from "../../utils/session-list-links";
import ReportSection from "./ReportSection.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import { partiallyVerifiedStatus, sessionVerificationVisual, verificationStatus } from "../../utils/status";
import { t } from "../../i18n";

type SpanningListRow =
  | { kind: "group"; key: string; title: string }
  | { kind: "session"; key: string; sessionId: string; title: string; meta: string }
  | { kind: "more"; key: string; list: ReportList<ReportSpanningSession> };

const { report, lists } = defineProps<{
  report: ReportPage;
  lists: Pick<ReportLists, "sessions" | "startedEarlier" | "continuedLater" | "updatedInPeriod" | "inProgress">;
}>();
const emit = defineEmits<{
  open: [session: WorkSessionRecord, list: readonly WorkSessionRecord[]];
  "open-report-session": [sessionId: string | undefined];
}>();

const verificationCounts = computed(() => ({
  passed: report.totals.verification.passed,
  passedWithGaps: report.totals.passedWithGaps,
  failed: report.totals.verification.failed,
  inProgress: report.inProgress.total,
  notRun: report.totals.verification.not_run,
  notSupplied: report.totals.verification.not_supplied,
  unreadable: report.totals.unreadableSessions?.verification,
}));
const spanningGroups = computed(() => {
  const project = (item: ReportSpanningSession) => (item.projectName ? `${item.projectName} · ` : "");
  return [
    {
      key: "startedEarlier",
      title: t("reports.startedEarlierCompletedInThis"),
      list: lists.startedEarlier,
      meta: (item: ReportSpanningSession) =>
        t("reports.started", {
          project: project(item),
          started: formatDate(item.startedAt ?? item.completedAt),
        }),
    },
    {
      key: "continuedLater",
      title: t("reports.startedInThisPeriodCompleted"),
      list: lists.continuedLater,
      meta: (item: ReportSpanningSession) =>
        t("reports.startedCompleted", {
          project: project(item),
          started: formatDate(item.startedAt ?? item.completedAt),
          completed: formatDate(item.completedAt),
        }),
    },
    {
      key: "updatedInPeriod",
      title: t("reports.completedEarlierChangedInThis"),
      list: lists.updatedInPeriod,
      meta: (item: ReportSpanningSession) =>
        t("reports.completedUpdated", {
          project: project(item),
          completed: formatDate(item.completedAt),
          updated: formatDate(item.updatedAt),
        }),
    },
    {
      key: "inProgress",
      title: t("reports.inProgressNotCounted"),
      list: lists.inProgress,
      meta: (item: ReportSpanningSession) =>
        t("reports.started", {
          project: project(item),
          started: formatDate(item.startedAt ?? item.completedAt),
        }),
    },
  ];
});
const spanningRows = computed<SpanningListRow[]>(() => {
  const rows: SpanningListRow[] = [];
  for (const group of spanningGroups.value) {
    if (group.list.items.length === 0) continue;
    rows.push({ kind: "group", key: `${group.key}-heading`, title: group.title });
    for (const item of group.list.items) {
      rows.push({
        kind: "session",
        key: `${group.key}-${item.id}`,
        sessionId: item.id,
        title: item.title,
        meta: group.meta(item),
      });
    }
    if (group.list.paged) rows.push({ kind: "more", key: group.key, list: group.list });
  }
  return rows;
});

/** The results the page names as an outcome: both ways of having no result are one. */
const groupTitles = new Map([
  [verificationStatus.passed.label, t("reports.groupPassed")],
  [verificationStatus.failed.label, t("reports.groupFailed")],
  [verificationStatus.not_run.label, t("reports.notChecked")],
  [verificationStatus.not_supplied.label, t("reports.notChecked")],
]);

/** One part per verification result, the clean ones first; a result nobody has is left out. */
const completedGroups = computed(() => {
  const order = [
    verificationStatus.passed.label,
    partiallyVerifiedStatus.label,
    verificationStatus.failed.label,
    verificationStatus.not_run.label,
    verificationStatus.not_supplied.label,
  ];
  const rank = (label: string) => (order.indexOf(label) + order.length + 1) % (order.length + 1);
  const groups = new Map<string, WorkSessionRecord[]>();
  const labelled = lists.sessions.items
    .map((session) => ({ session, label: sessionVerificationVisual(session).label }))
    .sort((left, right) => rank(left.label) - rank(right.label));
  for (const { session, label } of labelled) {
    const title = groupTitles.get(label) ?? label;
    groups.set(title, [...(groups.get(title) ?? []), session]);
  }
  return [...groups].map(([title, sessions]) => ({ title, sessions }));
});

function openCompletedSession(session: WorkSessionRecord): void {
  emit("open", session, lists.sessions.items);
}
</script>

<template>
  <UiStack
    id="report-panel-work"
    tag="section"
    class="report-chapter"
    role="tabpanel"
    aria-labelledby="report-tab-work"
  >
    <p v-if="report.sessions.length === 0" class="report-chapter__muted">
      {{ t("reports.noWorkCompletedInThis") }}
    </p>
    <ReportSection v-for="group in completedGroups" :key="group.title" :title="group.title">
      <div role="list" :aria-label="t('reports.outcomesOfStatus', { status: group.title })">
        <div v-for="session in group.sessions" :key="session.id" role="listitem">
          <SessionRow :session="session" aside="work" @open="openCompletedSession" />
        </div>
      </div>
    </ReportSection>
    <ReportListFoot name="work" :list="lists.sessions" />
    <ReportSection :title="t('reports.crossPeriodWork')" data-testid="report-spanning">
      <p v-if="spanningRows.length === 0" class="report-chapter__muted">{{ t("reports.noSpanningWork") }}</p>
      <div v-else role="list" :aria-label="t('reports.crossPeriodWorkList')">
        <div v-for="item in spanningRows" :key="item.key" role="listitem">
          <UiGroupLabel v-if="item.kind === 'group'">{{ item.title }}</UiGroupLabel>
          <ReportListFoot v-else-if="item.kind === 'more'" :name="item.key" :list="item.list" />
          <UiBoxRow
            v-else
            clickable
            :title="item.title"
            :meta="item.meta"
            @select="emit('open-report-session', item.sessionId)"
          />
        </div>
      </div>
      <p v-if="spanningRows.length > 0" class="report-chapter__muted">
        {{ t("reports.numbersCountOnlySessionsCompleted") }}
      </p>
    </ReportSection>
    <UiDisclosure flat :title="t('reports.verificationStatus')">
      <VerificationBreakdown legend :counts="verificationCounts" :partial-list="partiallyVerifiedSessions(report)" />
      <p class="report-chapter__muted">{{ t("reports.notReportedMeansThereIs") }}</p>
    </UiDisclosure>
  </UiStack>
</template>

<style scoped>
.report-chapter {
  gap: var(--space-8);
}

.report-chapter__muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
