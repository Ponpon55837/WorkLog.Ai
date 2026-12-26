<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed } from "vue";
import type { WorkReport, WorkSessionRecord } from "@work-intelligence/core";
import ReportStackBars from "./ReportStackBars.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiButton from "../ui/UiButton.vue";
import SessionRow from "./SessionRow.vue";
import {
  buildReportBuckets,
  buildReportProjectShares,
  reportBucketMode,
  reportBucketUnits,
  type ReportBucket,
} from "../../utils/report";
import ReportSection from "./ReportSection.vue";
import { useReportsStore } from "../../stores/reports";
import { formatPeriodRange, localDate, weekdayLabel } from "../../utils/format";
import { sessionBars } from "../../utils/report-trend";
import { verifyMarks } from "../../utils/verify-marks";
import { t } from "../../i18n";

const props = defineProps<{ report: WorkReport }>();
const emit = defineEmits<{
  open: [session: WorkSessionRecord, list: readonly WorkSessionRecord[]];
  showAll: [];
  openBucket: [period: "day" | "week" | "month" | "quarter", date: string];
}>();

const { reportBucketBars } = storeToRefs(useReportsStore());

const dayLimit = 8;

const unit = computed(() => {
  const mode = reportBucketMode(props.report);
  return mode ? reportBucketUnits[mode] : null;
});
const buckets = computed(() => buildReportBuckets(props.report));
const busiest = computed(() =>
  buckets.value.reduce<(typeof buckets.value)[number] | null>(
    (best, bucket) => (bucket.sessions > (best?.sessions ?? 0) ? bucket : best),
    null,
  ),
);
const marks = computed(verifyMarks);
/** The report's own Sessions unless the period has more than it carries; then the day counts are read. */
const counted = computed(() => {
  const ranges = buckets.value.map((bucket) => ({ from: bucket.date, to: bucket.to }));
  return props.report.sessionTruncation.currentPeriod
    ? reportBucketBars.value
    : sessionBars(ranges, props.report.sessions, props.report.timezone);
});
const columns = computed(() =>
  buckets.value.map((bucket, index) => ({
    key: bucket.key,
    short: shortLabel(bucket),
    name: bucketName(bucket),
    counts: counted.value?.[index]?.counts ?? null,
    current: false,
    sessions: bucket.sessions,
    events: bucket.events,
  })),
);
const daySessions = computed(() => props.report.sessions.slice(0, dayLimit));
const shares = computed(() => buildReportProjectShares(props.report));
function shortLabel(bucket: ReportBucket): string {
  const mode = reportBucketMode(props.report);
  if (mode === "quarter") return bucket.key;
  if (mode === "month") return bucket.label;
  if (props.report.period === "week") return weekdayLabel(localDate(bucket.date), false, "narrow");
  return `${Number(bucket.date.slice(5, 7))}/${Number(bucket.date.slice(8, 10))}`;
}

/** A day is named with its weekday, a longer column with its range. */
function bucketName(bucket: ReportBucket): string {
  const range = formatPeriodRange({ from: bucket.date, to: bucket.to });
  return reportBucketMode(props.report) === "day" ? `${range} ${weekdayLabel(localDate(bucket.date))}` : range;
}

/** What the line shows, and the events, in words. */
function shareDetail(share: (typeof shares.value)[number]): string {
  const events = props.report.projects.find((project) => project.projectId === share.key)?.eventCount ?? 0;
  return t("reports.shareDetail", { percent: share.percent, events });
}

function total(column: (typeof columns.value)[number], key: "passed" | "partial" | "failed" | "none"): string {
  return column.counts ? String(column.counts[key]) : t("reports.periodUnread");
}

function openBucket(index: number): void {
  const mode = reportBucketMode(props.report);
  const bucket = buckets.value[index];
  if (mode && bucket) emit("openBucket", mode, bucket.date);
}
</script>

<template>
  <div class="report-breakdown" data-testid="report-breakdown">
    <ReportSection v-if="!unit" :title="t('reports.workCompletedThatDay')" :count="report.totals.sessions">
      <p v-if="daySessions.length === 0" class="report-breakdown__muted">
        {{ t("reports.noWorkCompletedThisDay") }}
      </p>
      <div v-else role="list" :aria-label="t('reports.workCompletedThatDayList')">
        <div v-for="session in daySessions" :key="session.id" role="listitem">
          <SessionRow :session="session" :show-summary="false" @open="emit('open', $event, report.sessions)" />
        </div>
      </div>
      <div v-if="report.sessions.length > dayLimit">
        <UiButton variant="invisible" size="sm" @click="emit('showAll')">
          {{ t("reports.seeAllSessionsInRaw", { length: report.sessions.length }) }}
        </UiButton>
      </div>
    </ReportSection>

    <ReportSection v-else :title="unit.title">
      <p v-if="!busiest" class="report-breakdown__muted">{{ t("reports.noWorkCompletedInThis") }}</p>
      <template v-else>
        <UiSkeleton v-if="!counted" variant="text" :count="3" :label="t('reports.loadingTheWorkReport')" />
        <ReportStackBars
          v-else
          :label="t('reports.reportPeriodDistributionList')"
          :bars="columns"
          @select="openBucket"
        />
        <p class="report-breakdown__muted report-breakdown__busiest">
          {{ t("reports.busiestColumn", { label: bucketName(busiest) }) }}
        </p>
        <UiDisclosure flat :title="t('reports.asTable')">
          <div class="report-breakdown__table" role="region" :aria-label="unit.title" tabindex="0">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t("reports.period") }}</th>
                  <th scope="col">{{ t("reports.pieces") }}</th>
                  <th scope="col">{{ t("reports.seriesEvents") }}</th>
                  <th v-for="mark in marks" :key="mark.key" scope="col">{{ mark.label }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="column in columns" :key="column.key">
                  <th scope="row">{{ column.name }}</th>
                  <td>{{ column.sessions }}</td>
                  <td>{{ column.events }}</td>
                  <td v-for="mark in marks" :key="mark.key">{{ total(column, mark.key) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </UiDisclosure>
      </template>
    </ReportSection>

    <ReportSection :title="t('reports.projectShare')">
      <p v-if="shares.length === 0" class="report-breakdown__muted">{{ t("reports.noProjectData") }}</p>
      <template v-else>
        <div role="list" :aria-label="t('reports.reportProjectShareList')">
          <div
            v-for="share in shares"
            :key="share.key"
            role="listitem"
            class="report-breakdown__share"
            :title="shareDetail(share)"
          >
            <div class="report-breakdown__name">
              {{ share.label }}
              <span class="report-breakdown__line" aria-hidden="true"
                ><i :style="{ width: `${(share.sessions / report.totals.sessions) * 100}%` }"></i
              ></span>
            </div>
            <span class="report-breakdown__figures">{{ t("reports.piecesCount", { count: share.sessions }) }}</span>
            <span class="sr-only">{{ shareDetail(share) }}</span>
          </div>
        </div>
      </template>
    </ReportSection>
  </div>
</template>

<style scoped>
.report-breakdown {
  display: grid;
  gap: var(--space-8);
}

.report-breakdown__muted {
  margin: 0;
  color: var(--fg-muted);
}

/* Right under the days it speaks of. */
.report-breakdown__busiest {
  margin-top: calc(-1 * var(--space-2));
}

.report-breakdown__table {
  overflow-x: auto;
}

.report-breakdown__table table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.report-breakdown__table th,
.report-breakdown__table td {
  padding: var(--space-2) var(--space-3) var(--space-2) 0;
  border-bottom: 1px solid var(--border-muted);
  text-align: left;
  font-weight: 400;
  white-space: nowrap;
}

/* Name left with a line under it as long as the project's share, count right. */
.report-breakdown__share {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 56px;
  padding: var(--space-2) 0;
}

.report-breakdown__name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.report-breakdown__figures {
  font-variant-numeric: tabular-nums;
}

.report-breakdown__line {
  display: block;
  margin-top: var(--space-1);
  height: 4px;
  border-radius: var(--radius-xs);
  background: var(--bg-muted);
}

.report-breakdown__line i {
  display: block;
  height: 100%;
  border-radius: var(--radius-xs);
  background: var(--fg-muted);
}
</style>
