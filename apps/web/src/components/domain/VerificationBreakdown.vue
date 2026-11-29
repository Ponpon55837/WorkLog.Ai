<script setup lang="ts">
import { computed } from "vue";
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
  [
    ...(props.counts.passedWithGaps
      ? [t("reports.partiallyVerifiedCount", { count: props.counts.passedWithGaps })]
      : []),
    ...segments.value
      .slice(1)
      .filter((segment) => segment.value > 0)
      .map((segment) => `${segment.value} ${segment.label}`),
  ].join(" · "),
);
</script>

<template>
  <UiMeter :segments="segments" :label="meterLabel" />
  <div class="verification-breakdown__foot">{{ summary || t("session.noFailuresOrGaps") }}</div>
</template>

<style scoped>
.verification-breakdown__foot {
  margin-top: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
