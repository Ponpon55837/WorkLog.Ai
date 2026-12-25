<script setup lang="ts">
import { computed } from "vue";
import type { Hotspot } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { hotspotRateText } from "../../utils/hotspots";
import UiDisclosure from "../ui/UiDisclosure.vue";
import { hotspotRiskVisual, HOTSPOT_HIGH_FAILURE_RATE, verificationStatus } from "../../utils/status";
import UiMeter from "../ui/UiMeter.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

/** One file or folder: how often it changed, how often that failed, and what the colours of the bars mean. */
const props = defineProps<{ item: Hotspot; period: string }>();

const legend = [
  { visual: hotspotRiskVisual({ sessionCount: 1, failedCount: 1 }), note: "high" },
  { visual: hotspotRiskVisual({ sessionCount: 2, failedCount: 0.1 }), note: "some" },
  { visual: hotspotRiskVisual({ sessionCount: 1, failedCount: 0 }), note: "none" },
] as const;
const legendNotes = {
  high: t("graph.failedAtLeastPercent", { value: HOTSPOT_HIGH_FAILURE_RATE * 100 }),
  some: t("graph.failedAboveZero"),
  none: t("graph.noFailures"),
};

const segments = computed(() => {
  const other = props.item.sessionCount - props.item.failedCount - props.item.notRunCount;
  return [
    { value: other, tone: "neutral" as const, label: t("graph.otherSegment") },
    {
      value: props.item.failedCount,
      tone: "danger" as const,
      label: t("graph.failedSegment"),
    },
    { value: props.item.notRunCount, tone: "attention" as const, label: verificationStatus.not_run.label },
  ];
});
const sentence = computed(() => {
  const counted = { total: props.item.sessionCount, failed: props.item.failedCount };
  return props.item.failedCount > 0 ? t("graph.changedWithFailures", counted) : t("graph.changedNoFailures", counted);
});
</script>

<template>
  <div class="hotspot-detail" data-testid="hotspot-detail">
    <p class="hotspot-detail__kicker">{{ item.projectName }} · {{ period }}</p>
    <h2 class="hotspot-detail__path">
      <code>{{ item.path }}</code>
    </h2>
    <p class="hotspot-detail__lead">{{ sentence }}</p>
    <p class="hotspot-detail__kicker">
      <StatusLabel :status="hotspotRiskVisual(item)" />
      {{ t("graph.lastModified", { value: hotspotRateText(item) }) }}
      <time :datetime="item.lastChangedAt" :title="formatDate(item.lastChangedAt)">{{
        formatRelative(item.lastChangedAt)
      }}</time>
    </p>
    <h3>{{ t("graph.results") }}</h3>
    <UiMeter :max="item.sessionCount" :segments="segments" />
    <p class="hotspot-detail__legend">
      <span v-for="segment in segments" :key="segment.tone">{{ segment.label }} {{ segment.value }}</span>
    </p>
    <UiDisclosure :title="t('graph.colorKey')">
      <p class="hotspot-detail__legend" :aria-label="t('graph.hotspotLegend')">
        <span>{{ t("graph.barSessionsThatChangedIt") }}</span>
        <span v-for="entry in legend" :key="entry.note">
          <StatusLabel :status="entry.visual" /> {{ legendNotes[entry.note] }}
        </span>
      </p>
    </UiDisclosure>
  </div>
</template>

<style scoped>
.hotspot-detail {
  display: grid;
  gap: var(--space-3);
  overflow-wrap: anywhere;
}

.hotspot-detail__kicker,
.hotspot-detail__legend {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.hotspot-detail__path {
  font-size: var(--text-2xl);
}

.hotspot-detail__path code {
  font-size: inherit;
}

.hotspot-detail__lead {
  font-size: var(--text-lg);
}

.hotspot-detail h3 {
  font-weight: 600;
  font-size: var(--text-lg);
}

/* The reader has no boxes: the colour key folds away under its own line. */
.hotspot-detail :deep(.ui-disclosure) {
  border: 0;
}

.hotspot-detail :deep(.ui-disclosure > summary) {
  padding-inline: 0;
  border: 0;
  background: none;
}

.hotspot-detail__legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
}
</style>
