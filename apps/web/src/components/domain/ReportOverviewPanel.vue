<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import type { ReportMetricComparison, ReportPage, WorkSessionRecord } from "@work-intelligence/core";
import ReportPeriodBreakdown from "./ReportPeriodBreakdown.vue";
import ReportSection from "./ReportSection.vue";
import SynthesisCard from "./SynthesisCard.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import VerificationBreakdown from "./VerificationBreakdown.vue";
import UiStack from "../ui/UiStack.vue";
import UiButton from "../ui/UiButton.vue";
import { formatReadableSummary, formatTimeOfDay, formatWeekdayTime } from "../../utils/format";
import { partiallyVerifiedSessions } from "../../utils/session-list-links";
import { useReportsStore } from "../../stores/reports";
import { t } from "../../i18n";

const { report, reportComparisons } = defineProps<{
  report: ReportPage;
  reportComparisons: Array<{ key: string; label: string; comparison: ReportMetricComparison; foot: string }>;
}>();
const emit = defineEmits<{
  open: [session: WorkSessionRecord, list: readonly WorkSessionRecord[]];
  "show-all": [];
  "open-bucket": [period: "day" | "week" | "month" | "quarter", date: string];
}>();
/** Held by the view, so changing chapters keeps the version the reader picked. */
const version = defineModel<"agent" | "raw">("version", { required: true });
const { reportSynthesisPending } = storeToRefs(useReportsStore());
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
  unreadable: report.totals.unreadableSessions?.verification,
}));

/** The work count is the number the page leads with; the other two are folded away. */
const statGroups = computed(() => ({
  lead: reportComparisons.filter((item) => item.key === "sessions"),
  more: reportComparisons.filter((item) => item.key !== "sessions"),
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

function deltaText({ direction, delta }: ReportMetricComparison): string {
  if (direction === "flat") return t("reports.sameAsPreviousPeriod");
  return t(delta > 0 ? "reports.moreThanPrevious" : "reports.fewerThanPrevious", { value: Math.abs(delta) });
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
          <div v-if="report.totals.sessions > happeningLimit">
            <UiButton variant="invisible" size="sm" @click="emit('show-all')">
              {{ t("reports.seeAllSessionsInRaw", { length: report.totals.sessions }) }}
            </UiButton>
          </div>
        </ReportSection>
      </template>
    </SynthesisCard>
    <ReportSection :data-held="reportSynthesisPending" :title="t('reports.numbers')">
      <dl class="reports__stats">
        <div
          v-for="item in statGroups.lead"
          :key="item.key"
          :title="item.foot || undefined"
          :data-testid="`report-stat-${item.key}`"
        >
          <dt>{{ item.label }}</dt>
          <dd class="reports__figure">{{ item.comparison.current }}</dd>
          <dd class="reports__delta">{{ deltaText(item.comparison) }}</dd>
          <dd v-if="item.foot" class="sr-only">{{ item.foot }}</dd>
        </div>
        <template v-if="report.knowledge">
          <div data-testid="report-stat-knowledge-kept">
            <dt>{{ t("reports.knowledgeKept") }}</dt>
            <dd class="reports__figure">{{ report.knowledge.created }}</dd>
            <dd class="reports__delta">{{ t("reports.distilledFromWork") }}</dd>
          </div>
          <div data-testid="report-stat-knowledge-revised">
            <dt>{{ t("reports.knowledgeRevised") }}</dt>
            <dd class="reports__figure">{{ report.knowledge.revised }}</dd>
            <dd class="reports__delta">{{ t("reports.contradictedOrSuperseded") }}</dd>
          </div>
        </template>
      </dl>
      <UiDisclosure flat :title="t('reports.moreNumbers')">
        <dl class="reports__stats">
          <div
            v-for="item in statGroups.more"
            :key="item.key"
            :title="item.foot || undefined"
            :data-testid="`report-stat-${item.key}`"
          >
            <dt>{{ item.label }}</dt>
            <dd class="reports__figure">{{ item.comparison.current }}</dd>
            <dd class="reports__delta">{{ deltaText(item.comparison) }}</dd>
            <dd v-if="item.foot" class="sr-only">{{ item.foot }}</dd>
          </div>
        </dl>
      </UiDisclosure>
    </ReportSection>
    <ReportSection :data-held="reportSynthesisPending" :title="t('reports.verificationResults')">
      <VerificationBreakdown
        legend
        combine-unchecked
        :counts="verificationCounts"
        :partial-list="partiallyVerifiedSessions(report)"
      />
    </ReportSection>
    <ReportPeriodBreakdown
      :data-held="reportSynthesisPending"
      :report="report"
      @open="openSession"
      @show-all="emit('show-all')"
      @open-bucket="(period, date) => emit('open-bucket', period, date)"
    />
  </UiStack>
</template>

<style scoped>
.reports__overview {
  gap: var(--space-8);
}

.reports__summary {
  margin: 0;
  font-size: var(--text-lg);
  line-height: 1.8;
  white-space: pre-line;
}

.reports__stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: var(--space-6) var(--space-4);
  margin: 0;
}

.reports__stats > div {
  display: flex;
  flex-direction: column;
}

.reports__stats dd {
  margin: 0;
}

/* The figure reads first, its name under it. */
.reports__figure {
  order: -1;
  font-size: var(--text-2xl);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
}

.reports__delta {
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
