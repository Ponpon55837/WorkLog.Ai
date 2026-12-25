<script setup lang="ts">
import { computed } from "vue";
import type { ReportMetricComparison, WorkReport, WorkSessionRecord } from "@work-intelligence/core";
import ReportPeriodBreakdown from "./ReportPeriodBreakdown.vue";
import ReportSection from "./ReportSection.vue";
import SynthesisCard from "./SynthesisCard.vue";
import VerificationBreakdown from "./VerificationBreakdown.vue";
import UiStack from "../ui/UiStack.vue";
import UiButton from "../ui/UiButton.vue";
import { formatReadableSummary, formatTimeOfDay, formatWeekdayTime } from "../../utils/format";
import { partiallyVerifiedSessions } from "../../utils/session-list-links";
import { t } from "../../i18n";

const { report, reportComparisons } = defineProps<{
  report: WorkReport;
  reportComparisons: Array<{ key: string; label: string; comparison: ReportMetricComparison; foot: string }>;
}>();
const emit = defineEmits<{
  open: [session: WorkSessionRecord, list: readonly WorkSessionRecord[]];
  "show-all": [];
}>();
/** Held by the view, so changing chapters keeps the version the reader picked. */
const version = defineModel<"agent" | "raw">("version", { required: true });
defineSlots<{ notices(): unknown }>();
const happeningLimit = 8;
const versionOptions = [
  { value: "agent" as const, label: t("reports.agentVersion") },
  { value: "raw" as const, label: t("reports.rawVersion") },
];
const verificationCounts = computed(() => ({
  passed: report.totals.verification.passed,
  passedWithGaps: report.totals.passedWithGaps,
  failed: report.totals.verification.failed,
  inProgress: report.inProgress.total,
  notRun: report.totals.verification.not_run,
  notSupplied: report.totals.verification.not_supplied,
}));

const happenings = computed(() =>
  [...report.sessions]
    .sort((left, right) => right.completedAt.localeCompare(left.completedAt))
    .slice(0, happeningLimit)
    .reverse(),
);

function momentLabel(completedAt: string): string {
  return report.period === "day" ? formatTimeOfDay(completedAt) : formatWeekdayTime(completedAt);
}

function openSession(session: WorkSessionRecord, list: readonly WorkSessionRecord[]): void {
  emit("open", session, list);
}
</script>

<template>
  <UiStack
    id="report-panel-overview"
    tag="section"
    class="reports__overview"
    role="tabpanel"
    aria-labelledby="report-tab-overview"
  >
    <SynthesisCard v-model:version="version" :version-options="versionOptions">
      <template #notices><slot name="notices" /></template>
      <template #raw>
        <ReportSection
          :title="t('reports.completedWork')"
          :note="t('reports.comparisonPeriod', { from: report.previousRange.from, to: report.previousRange.to })"
        >
          <p class="reports__summary">{{ formatReadableSummary(report.periodSummary) }}</p>
          <ol v-if="happenings.length > 0" class="reports__happenings">
            <li v-for="session in happenings" :key="session.id">
              <time :datetime="session.completedAt">{{ momentLabel(session.completedAt) }}</time>
              <span>{{ session.title }}</span>
            </li>
          </ol>
          <div v-if="report.sessions.length > happeningLimit">
            <UiButton variant="invisible" size="sm" @click="emit('show-all')">
              {{ t("reports.seeAllSessionsInRaw", { length: report.sessions.length }) }}
            </UiButton>
          </div>
        </ReportSection>
      </template>
    </SynthesisCard>
    <ReportSection :title="t('reports.numbers')">
      <dl class="reports__stats">
        <div v-for="item in reportComparisons" :key="item.key" :data-testid="`report-stat-${item.key}`">
          <dt>{{ item.label }}</dt>
          <dd>{{ item.comparison.current }}</dd>
          <dd :class="['reports__delta', `is-${item.comparison.direction}`]">
            {{
              item.comparison.direction === "flat"
                ? t("reports.sameAsPreviousPeriod")
                : t("reports.vsPreviousPeriod", { value: Math.abs(item.comparison.delta) })
            }}
          </dd>
          <dd class="reports__foot">{{ item.foot }}</dd>
        </div>
      </dl>
    </ReportSection>
    <ReportSection
      :title="t('reports.verificationResults')"
      :note="t('reports.passedOf', { passed: verificationCounts.passed, sessions: report.totals.sessions })"
    >
      <VerificationBreakdown :counts="verificationCounts" :partial-list="partiallyVerifiedSessions(report)" />
    </ReportSection>
    <ReportPeriodBreakdown :report="report" @open="openSession" @show-all="emit('show-all')" />
  </UiStack>
</template>

<style scoped>
.reports__overview {
  gap: var(--space-6);
}

.reports__summary {
  margin: 0;
  line-height: 1.7;
  white-space: pre-line;
}

.reports__stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: var(--space-6) var(--space-4);
  margin: 0;
}

.reports__stats dd {
  margin: 0;
}

.reports__stats dt {
  font-size: var(--text-sm);
}

.reports__stats dd:first-of-type {
  font-size: var(--text-2xl);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.reports__delta,
.reports__foot {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.reports__happenings {
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--border-muted);
  list-style: none;
}

.reports__happenings li {
  display: grid;
  grid-template-columns: 13em minmax(0, 1fr);
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-top: 1px solid var(--border-muted);
  font-size: var(--text-sm);
}

.reports__happenings li:first-child {
  border-top: 0;
}

.reports__happenings time {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  padding-top: 2px;
}

.reports__happenings span {
  overflow-wrap: anywhere;
}

@media (max-width: 639px) {
  .reports__happenings li {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
}
</style>
