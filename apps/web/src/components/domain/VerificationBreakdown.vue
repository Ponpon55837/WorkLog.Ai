<script setup lang="ts">
import { computed } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import UiMeter from "../ui/UiMeter.vue";
import { verificationStatus } from "../../utils/status";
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
  };
  /** The list of the Sessions `passedWithGaps` counts (`partiallyVerifiedSessions`). */
  partialList?: RouteLocationRaw;
}>();

const segments = computed(() => [
  { value: props.counts.passed, tone: verificationStatus.passed.tone, label: verificationStatus.passed.label },
  { value: props.counts.failed, tone: verificationStatus.failed.tone, label: verificationStatus.failed.label },
  {
    value: props.counts.inProgress,
    tone: verificationStatus.in_progress.tone,
    label: verificationStatus.in_progress.label,
  },
  { value: props.counts.notRun, tone: verificationStatus.not_run.tone, label: verificationStatus.not_run.label },
  {
    value: props.counts.notSupplied,
    tone: verificationStatus.not_supplied.tone,
    label: verificationStatus.not_supplied.label,
  },
]);
const meterLabel = computed(() =>
  [
    ...segments.value.map((segment) => `${segment.label} ${segment.value}`),
    ...(props.counts.passedWithGaps ? [`${t("common.partiallyVerified")} ${props.counts.passedWithGaps}`] : []),
  ].join(t("session.comma")),
);
const summary = computed(() =>
  segments.value
    .slice(1)
    .filter((segment) => segment.value > 0)
    .map((segment) => `${segment.value} ${segment.label}`)
    .join(" · "),
);
</script>

<template>
  <UiMeter :segments="segments" :label="meterLabel" />
  <div class="verification-breakdown__foot">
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
