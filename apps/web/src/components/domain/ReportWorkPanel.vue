<script setup lang="ts">
import { computed } from "vue";
import type { ReportSpanningSession, WorkReport, WorkSessionRecord } from "@work-intelligence/core";
import SessionRow from "./SessionRow.vue";
import UiButton from "../ui/UiButton.vue";
import { useRowLimit } from "../../composables/useRowLimit";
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
const { limit, more } = useRowLimit();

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
  const labelled = report.completedWork
    .map((session) => ({ session, label: sessionVerificationVisual(session).label }))
    .sort((left, right) => rank(left.label) - rank(right.label));
  for (const { session, label } of labelled) {
    const title = groupTitles.get(label) ?? label;
    groups.set(title, [...(groups.get(title) ?? []), session]);
  }
  return [...groups].map(([title, sessions]) => ({ title, sessions }));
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
    <ReportSection v-for="group in completedGroups" :key="group.title" :title="group.title">
      <div role="list" :aria-label="t('reports.outcomesOfStatus', { status: group.title })">
        <div v-for="session in group.sessions.slice(0, limit(group.title))" :key="session.id" role="listitem">
          <SessionRow :session="session" aside="work" @open="openCompletedSession" />
        </div>
      </div>
      <div v-if="group.sessions.length > limit(group.title)">
        <UiButton size="sm" variant="invisible" @click="more(group.title)">
          {{ t("reports.loadMoreRows", { count: group.sessions.length - limit(group.title) }) }}
        </UiButton>
      </div>
    </ReportSection>
    <ReportSection :title="t('reports.crossPeriodWork')" data-testid="report-spanning">
      <p v-if="spanningRows.length === 0" class="report-chapter__muted">{{ t("reports.noSpanningWork") }}</p>
      <div v-else role="list" :aria-label="t('reports.crossPeriodWorkList')">
        <div v-for="item in spanningRows.slice(0, limit('spanning'))" :key="item.key" role="listitem">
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
      <div v-if="spanningRows.length > limit('spanning')">
        <UiButton size="sm" variant="invisible" @click="more('spanning')">
          {{ t("reports.loadMoreRows", { count: spanningRows.length - limit("spanning") }) }}
        </UiButton>
      </div>
      <p v-if="spanningRows.length > 0" class="report-chapter__muted">
        {{ t("reports.numbersCountOnlySessionsCompleted") }}
      </p>
    </ReportSection>
    <UiDisclosure plain :title="t('reports.verificationStatus')">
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
