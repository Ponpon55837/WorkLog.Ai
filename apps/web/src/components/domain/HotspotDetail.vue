<script setup lang="ts">
import { computed } from "vue";
import type { Hotspot } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { hotspotFailureText } from "../../utils/hotspots";
import { hotspotRiskVisual, HOTSPOT_HIGH_FAILURE_RATE } from "../../utils/status";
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

const segments = computed(() => [
  {
    value: props.item.sessionCount,
    tone: hotspotRiskVisual(props.item).tone,
    label: t("graph.sessions", { sessionCount: props.item.sessionCount }),
  },
]);
</script>

<template>
  <div class="hotspot-detail" data-testid="hotspot-detail">
    <p class="hotspot-detail__kicker">{{ item.projectName }} · {{ period }}</p>
    <h2 class="hotspot-detail__path">
      <code>{{ item.path }}</code>
    </h2>
    <p>
      <StatusLabel :status="hotspotRiskVisual(item)" />
      <strong>{{ t("graph.sessions", { sessionCount: item.sessionCount }) }}</strong>
      {{ t("graph.lastModified", { value: hotspotFailureText(item) }) }}
      <time :datetime="item.lastChangedAt" :title="formatDate(item.lastChangedAt)">{{
        formatRelative(item.lastChangedAt)
      }}</time>
    </p>
    <UiMeter :max="item.sessionCount" :segments="segments" />
    <p class="hotspot-detail__legend" :aria-label="t('graph.hotspotLegend')">
      <span>{{ t("graph.barSessionsThatChangedIt") }}</span>
      <span v-for="entry in legend" :key="entry.note">
        <StatusLabel :status="entry.visual" /> {{ legendNotes[entry.note] }}
      </span>
    </p>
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
  font-size: var(--text-lg);
}

.hotspot-detail__legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
}
</style>
