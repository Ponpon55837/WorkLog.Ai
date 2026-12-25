<script setup lang="ts">
import { computed } from "vue";
import type { ReportSpanningSession, WorkReport, WorkSessionRecord } from "@work-intelligence/core";
import SessionRow from "./SessionRow.vue";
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
  | { kind: "session"; key: string; sessionId: string; title: string; meta: string };

const { report } = defineProps<{ report: WorkReport }>();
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
}));
const spanningGroups = computed(() => {
  const spanning = report.spanning;
  const project = (item: ReportSpanningSession) => (item.projectName ? `${item.projectName} · ` : "");
  return [
    {
      key: "startedEarlier",
      title: t("reports.startedEarlierCompletedInThis"),
      items: spanning.startedEarlier,
      meta: (item: ReportSpanningSession) =>
        t("reports.started", {
          project: project(item),
          started: formatDate(item.startedAt ?? item.completedAt),
        }),
    },
    {
      key: "continuedLater",
      title: t("reports.startedInThisPeriodCompleted"),
      items: spanning.continuedLater,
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
      items: spanning.updatedInPeriod,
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
      items: report.inProgress.sessions,
      meta: (item: ReportSpanningSession) =>
        t("reports.started", {
          project: project(item),
          started: formatDate(item.startedAt ?? item.completedAt),
        }),
    },
  ];
});
const spanningCount = computed(() => spanningGroups.value.reduce((total, group) => total + group.items.length, 0));
const spanningRows = computed<SpanningListRow[]>(() => {
  const rows: SpanningListRow[] = [];
  for (const group of spanningGroups.value) {
    if (group.items.length === 0) continue;
    rows.push({ kind: "group", key: `${group.key}-heading`, title: group.title });
    for (const item of group.items) {
      rows.push({
        kind: "session",
        key: `${group.key}-${item.id}`,
        sessionId: item.id,
        title: item.title,
        meta: group.meta(item),
      });
    }
  }
  return rows;
});

/** The two results the page names as an outcome; the others go by their label. */
const groupTitles = new Map([
  [verificationStatus.passed.label, t("reports.groupPassed")],
  [verificationStatus.failed.label, t("reports.groupFailed")],
]);

/** One part per verification result, the clean ones first; a result nobody has is left out. */
const completedGroups = computed(() => {
  const groups = new Map<string, WorkSessionRecord[]>();
  for (const session of report.completedWork) {
    const { label } = sessionVerificationVisual(session);
    groups.set(label, [...(groups.get(label) ?? []), session]);
  }
  const order = [
    verificationStatus.passed.label,
    partiallyVerifiedStatus.label,
    verificationStatus.failed.label,
    verificationStatus.not_run.label,
    verificationStatus.not_supplied.label,
  ];
  const rank = (label: string) => (order.indexOf(label) + order.length + 1) % (order.length + 1);
  return [...groups]
    .sort(([left], [right]) => rank(left) - rank(right))
    .map(([label, sessions]) => ({ label, title: groupTitles.get(label) ?? label, sessions }));
});

function openCompletedSession(session: WorkSessionRecord): void {
  emit("open", session, report.completedWork);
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
    <p v-if="report.completedWork.length === 0" class="report-chapter__muted">
      {{ t("reports.noWorkCompletedInThis") }}
    </p>
    <ReportSection
      v-for="group in completedGroups"
      :key="group.label"
      :title="group.title"
      :count="group.sessions.length"
    >
      <div role="list" :aria-label="t('reports.outcomesOfStatus', { status: group.label })">
        <div v-for="session in group.sessions" :key="session.id" role="listitem">
          <SessionRow :session="session" @open="openCompletedSession" />
        </div>
      </div>
    </ReportSection>
    <ReportSection
      v-if="spanningCount > 0"
      :title="t('reports.crossPeriodWork')"
      :count="spanningCount"
      data-testid="report-spanning"
    >
      <div role="list" :aria-label="t('reports.crossPeriodWorkList')">
        <div v-for="item in spanningRows" :key="item.key" role="listitem">
          <UiGroupLabel v-if="item.kind === 'group'">{{ item.title }}</UiGroupLabel>
          <UiBoxRow
            v-else
            clickable
            :title="item.title"
            :meta="item.meta"
            @select="emit('open-report-session', item.sessionId)"
          />
        </div>
      </div>
      <p class="report-chapter__muted">{{ t("reports.numbersCountOnlySessionsCompleted") }}</p>
    </ReportSection>
    <UiDisclosure plain :title="t('reports.verificationStatus')">
      <VerificationBreakdown :counts="verificationCounts" :partial-list="partiallyVerifiedSessions(report)" />
      <p class="report-chapter__muted">{{ t("reports.notReportedMeansThereIs") }}</p>
    </UiDisclosure>
  </UiStack>
</template>

<style scoped>
.report-chapter {
  gap: var(--space-6);
}

.report-chapter__muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
