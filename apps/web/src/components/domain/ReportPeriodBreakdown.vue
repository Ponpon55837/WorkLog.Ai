<script setup lang="ts">
import { computed } from "vue";
import type { WorkReport, WorkSessionRecord } from "@work-intelligence/core";
import UiBarChart from "../ui/UiBarChart.vue";
import UiButton from "../ui/UiButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiMeter from "../ui/UiMeter.vue";
import type { Tone } from "../ui/types";
import SessionRow from "./SessionRow.vue";
import { buildReportBuckets, buildReportProjectShares, reportBucketMode, reportBucketUnits } from "../../utils/report";
import ReportSection from "./ReportSection.vue";
import { t } from "../../i18n";

const props = defineProps<{ report: WorkReport }>();
const emit = defineEmits<{ open: [session: WorkSessionRecord, list: readonly WorkSessionRecord[]]; showAll: [] }>();

const dayLimit = 8;
const shareTones: readonly Tone[] = ["accent", "done", "neutral"];
/** Above this many columns the numbers above the bars would collide; the value table still lists them. */
const valueLabelLimit = 8;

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
const bucketSummary = computed(() => {
  const current = unit.value;
  const top = busiest.value;
  if (!current || !top) {
    return "";
  }
  const active = buckets.value.filter((bucket) => bucket.sessions > 0).length;
  return t("reports.busiestSessionsWorkCompletedIn", {
    label: top.label,
    sessions: top.sessions,
    length: buckets.value.length,
    unit: current.unit,
    active,
  });
});
const daySessions = computed(() => props.report.sessions.slice(0, dayLimit));
const shares = computed(() => buildReportProjectShares(props.report));
const busiestIndex = computed(() => buckets.value.findIndex((bucket) => bucket.key === busiest.value?.key));
const bucketChart = computed(() => ({
  labels: buckets.value.map((bucket) => bucket.label),
  series: [
    {
      name: t("reports.seriesSessions"),
      tone: "accent" as const,
      values: buckets.value.map((bucket) => bucket.sessions),
    },
    { name: t("reports.seriesEvents"), tone: "neutral" as const, values: buckets.value.map((bucket) => bucket.events) },
  ],
}));
const shareSegments = computed(() =>
  shares.value.slice(0, shareTones.length).map((share, index) => ({
    value: share.sessions,
    tone: shareTones[index] ?? "neutral",
    label: share.label,
  })),
);
const shareSummary = computed(() => {
  const [top] = shares.value;
  return top && shares.value.length > 1 ? t("reports.mostly", { label: top.label, percent: top.percent }) : "";
});

function shareSwatch(index: number): string {
  return shareTones[index] ?? "open";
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

    <ReportSection v-else :title="unit.title" :note="bucketSummary || undefined">
      <p v-if="!busiest" class="report-breakdown__muted">{{ t("reports.noWorkCompletedInThis") }}</p>
      <template v-else>
        <UiBarChart
          compact
          legend
          :show-values="buckets.length <= valueLabelLimit"
          :highlight="busiestIndex"
          :labels="bucketChart.labels"
          :series="bucketChart.series"
          :label="t('reports.reportPeriodDistributionList')"
        />
        <p class="report-breakdown__busiest">
          <UiLabel tone="accent">{{ t("reports.busiest") }}</UiLabel>
          {{ busiest.label }} ·
          {{ t("reports.sessionsEvents", { sessionCount: busiest.sessions, eventCount: busiest.events }) }}
        </p>
      </template>
    </ReportSection>

    <ReportSection :title="t('reports.projectShare')" :count="shares.length" :note="shareSummary || undefined">
      <p v-if="shares.length === 0" class="report-breakdown__muted">{{ t("reports.noProjectData") }}</p>
      <template v-else>
        <UiMeter :max="report.totals.sessions" :segments="shareSegments" />
        <div role="list" :aria-label="t('reports.reportProjectShareList')">
          <div v-for="(share, index) in shares" :key="share.label" role="listitem" class="report-breakdown__share">
            <i
              :class="['report-breakdown__swatch', `report-breakdown__swatch--${shareSwatch(index)}`]"
              aria-hidden="true"
            />
            <span class="report-breakdown__name" :title="share.label">{{ share.label }}</span>
            <span class="report-breakdown__figures">{{
              t("reports.sessions", { sessions: share.sessions, percent: share.percent })
            }}</span>
          </div>
        </div>
      </template>
    </ReportSection>
  </div>
</template>

<style scoped>
.report-breakdown {
  display: grid;
  gap: var(--space-6);
}

.report-breakdown__muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.report-breakdown__busiest {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.report-breakdown__share {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  border-top: 1px solid var(--border-muted);
  font-size: var(--text-sm);
}

.report-breakdown__swatch {
  flex: none;
  width: 10px;
  height: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-xs);
}

.report-breakdown__swatch--accent {
  border-color: var(--accent);
  background: var(--accent);
}

.report-breakdown__swatch--done {
  border-color: var(--done);
  background: var(--done);
}

.report-breakdown__swatch--neutral {
  border-color: var(--fg-muted);
  background: var(--fg-muted);
}

/* Projects past the colored ones fill the unfilled rest of the bar: an open swatch. */
.report-breakdown__swatch--open {
  background: transparent;
}

.report-breakdown__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.report-breakdown__figures {
  flex: none;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
</style>
