<script setup lang="ts">
import { computed } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import UiMeter from "../ui/UiMeter.vue";
import { partiallyVerifiedStatus, unreadableStatus, verificationStatus } from "../../utils/status";
import { t } from "../../i18n";

/** Deliberately no single pass-rate: missing verification (未回報) must never be folded into pass or fail. */
const props = defineProps<{
  counts: {
    passed: number;
    passedWithGaps: number;
    failed: number;
    inProgress: number;
    notRun: number;
    notSupplied: number;
    /** Results nobody can read, which are none of the others. */
    unreadable: number | undefined;
  };
  /** The list of the Sessions `passedWithGaps` counts (`partiallyVerifiedSessions`). */
  partialList?: RouteLocationRaw;
  /** Names every result that has a count under the bar, the partly verified apart from the passed. */
  legend?: boolean;
  /** In the legend, not run and not reported are one result, as the stacked columns count them. */
  combineUnchecked?: boolean;
}>();

const segments = computed(() => [
  {
    value: props.counts.passed - (props.legend ? props.counts.passedWithGaps : 0),
    tone: verificationStatus.passed.tone,
    label: verificationStatus.passed.label,
  },
  ...(props.legend
    ? [
        {
          value: props.counts.passedWithGaps,
          tone: partiallyVerifiedStatus.tone,
          label: partiallyVerifiedStatus.label,
          partial: true,
        },
      ]
    : []),
  { value: props.counts.failed, tone: verificationStatus.failed.tone, label: verificationStatus.failed.label },
  {
    value: props.counts.inProgress,
    tone: verificationStatus.in_progress.tone,
    label: verificationStatus.in_progress.label,
  },
  ...(props.combineUnchecked
    ? [
        {
          value: props.counts.notRun + props.counts.notSupplied,
          tone: verificationStatus.not_run.tone,
          label: t("reports.notChecked"),
          detail: `${verificationStatus.not_run.label} ${props.counts.notRun}${t("session.comma")}${verificationStatus.not_supplied.label} ${props.counts.notSupplied}`,
        },
      ]
    : [
        { value: props.counts.notRun, tone: verificationStatus.not_run.tone, label: verificationStatus.not_run.label },
        {
          value: props.counts.notSupplied,
          tone: verificationStatus.not_supplied.tone,
          label: verificationStatus.not_supplied.label,
        },
      ]),
  ...(props.counts.unreadable
    ? [{ value: props.counts.unreadable, tone: unreadableStatus.tone, label: unreadableStatus.label }]
    : []),
]);
const meterLabel = computed(() =>
  [
    ...segments.value.map((segment) => `${segment.label} ${segment.value}`),
    ...(props.counts.passedWithGaps && !props.legend
      ? [`${t("common.partiallyVerified")} ${props.counts.passedWithGaps}`]
      : []),
  ].join(t("session.comma")),
);
const summary = computed(() =>
  segments.value
    .slice(1)
    .filter((segment) => segment.value > 0)
    .map((segment) => `${segment.value} ${segment.label}`)
    .join(" · "),
);

/** How the legend and the report's bar mark a result: by shape and shade, never by a passing color. */
function mark(segment: { label: string; tone: string; partial?: boolean }): string {
  if (segment.partial) return "partial";
  if (segment.label === unreadableStatus.label) return "unreadable";
  if (segment.tone === verificationStatus.failed.tone) return "failed";
  return segment.tone === verificationStatus.passed.tone ? "passed" : "none";
}

/** The legend says which check a result is about; the bar's own label keeps the status words. */
function legendName(label: string): string {
  if (label === verificationStatus.passed.label) return t("reports.groupPassed");
  return label === verificationStatus.failed.label ? t("reports.groupFailed") : label;
}
</script>

<template>
  <div v-if="legend" class="verification-breakdown__split" role="img" :aria-label="meterLabel">
    <template v-for="segment in segments" :key="segment.label">
      <i
        v-if="segment.value > 0"
        :class="['verify-mark', `verify-mark--${mark(segment)}`]"
        :style="{ flex: segment.value }"
        :title="'detail' in segment ? segment.detail : `${segment.label} ${segment.value}`"
      ></i>
    </template>
  </div>
  <UiMeter v-else :segments="segments" :label="meterLabel" />
  <ul v-if="legend" class="verification-breakdown__legend">
    <li
      v-for="segment in segments.filter((item) => item.value > 0)"
      :key="segment.label"
      :title="'detail' in segment ? segment.detail : undefined"
    >
      <i :class="['verify-mark', `verify-mark--${mark(segment)}`]" aria-hidden="true"></i>
      <RouterLink
        v-if="'partial' in segment && partialList"
        :to="partialList"
        :title="t('sessions.viewPartiallyVerified', { count: segment.value })"
        data-testid="partially-verified-sessions"
        >{{ segment.label }} {{ segment.value }}</RouterLink
      >
      <template v-else>{{ legendName(segment.label) }} {{ segment.value }}</template>
    </li>
  </ul>
  <div v-else class="verification-breakdown__foot">
    <template v-if="counts.passedWithGaps">
      <RouterLink
        v-if="partialList"
        :to="partialList"
        :title="t('sessions.viewPartiallyVerified', { count: counts.passedWithGaps })"
        data-testid="partially-verified-sessions"
        >{{ t("reports.partiallyVerifiedCount", { count: counts.passedWithGaps }) }}</RouterLink><template v-else>{{
        t("reports.partiallyVerifiedCount", { count: counts.passedWithGaps })
      }}</template
      >{{ summary && ` · ${summary}` }}</template
    >
    <template v-else>{{ summary || t("session.noFailuresOrGaps") }}</template>
  </div>
</template>

<style scoped>
.verification-breakdown__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
  margin: var(--space-1) 0 0;
  padding: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  list-style: none;
}

.verification-breakdown__legend li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

/* Still a link, but the legend reads in one color. */
.verification-breakdown__legend a {
  color: var(--fg-muted);
}

.verification-breakdown__legend i {
  width: 12px;
  height: 12px;
}

.verification-breakdown__split {
  display: flex;
  gap: 2px;
  height: 12px;
}

.verification-breakdown__foot {
  margin-top: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* The link sits in a line of text, so colour alone would not set it apart. */
.verification-breakdown__foot a {
  text-decoration: underline;
}
</style>
