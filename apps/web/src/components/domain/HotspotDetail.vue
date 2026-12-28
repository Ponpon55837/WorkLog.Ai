<script setup lang="ts">
import { computed } from "vue";
import type { Hotspot } from "@work-intelligence/core";
import { t } from "../../i18n";

/** One file or folder: how often it changed, how often that failed, and how those times split. */
const props = defineProps<{ item: Hotspot; period: string }>();

/**
 * Passed, partial, failed and not run, and what is left over, when the answer counts passes; a file over all time does
 * not, and then only failed and not run are told apart from the rest.
 */
const segments = computed(() => {
  const { sessionCount, passedCount, partialCount, failedCount, notRunCount } = props.item;
  if (passedCount === undefined || partialCount === undefined) {
    return [
      { key: "other", value: sessionCount - failedCount - notRunCount, label: t("graph.otherSegment") },
      { key: "failed", value: failedCount, label: t("graph.failedSegment") },
      { key: "unverified", value: notRunCount, label: t("graph.noVerification") },
    ];
  }
  // What is neither counted here nor "not run" is still in progress or has no verification recorded.
  const rest = sessionCount - passedCount - partialCount - failedCount - notRunCount;
  return [
    { key: "passed", value: passedCount, label: t("graph.verificationPassed") },
    { key: "partial", value: partialCount, label: t("common.partiallyVerified") },
    { key: "failed", value: failedCount, label: t("graph.failedSegment") },
    { key: "unverified", value: notRunCount, label: t("graph.noVerification") },
    ...(rest > 0 ? [{ key: "rest", value: rest, label: t("graph.restSegment") }] : []),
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
    <h3>{{ t("graph.results") }}</h3>
    <div class="hotspot-detail__split" aria-hidden="true">
      <template v-for="segment in segments" :key="segment.key">
        <i
          v-if="segment.value > 0"
          :class="`hotspot-detail__segment hotspot-detail__segment--${segment.key}`"
          :style="{ flexGrow: segment.value }"
        />
      </template>
    </div>
    <p class="hotspot-detail__legend">
      <span v-for="segment in segments" :key="segment.key"
        ><i :class="`hotspot-detail__swatch hotspot-detail__segment--${segment.key}`" aria-hidden="true" />{{
          segment.label
        }}
        {{ segment.value }}</span
      >
    </p>
  </div>
</template>

<style scoped>
/* The reading column starts at the reader's left edge and is no wider than the agreed measure. */
.hotspot-detail {
  max-width: 640px;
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
  margin-top: var(--space-4);
  font-weight: 600;
  font-size: var(--text-lg);
}

.hotspot-detail__split {
  display: flex;
  gap: 2px;
  height: 12px;
}

.hotspot-detail__split i {
  flex-basis: 0;
  min-width: 4px;
  border-radius: 2px;
}

.hotspot-detail__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
}

.hotspot-detail__legend span {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.hotspot-detail__swatch {
  width: 12px;
  height: 12px;
  border-radius: 2px;
}

.hotspot-detail__segment--other,
.hotspot-detail__segment--passed {
  background: var(--fg-muted);
}

.hotspot-detail__segment--partial {
  background: repeating-linear-gradient(135deg, var(--fg-muted) 0 2px, transparent 2px 4px);
}

.hotspot-detail__segment--failed {
  background: var(--danger);
}

.hotspot-detail__segment--unverified {
  border: 1px solid var(--fg-muted);
}

.hotspot-detail__segment--rest {
  border: 1px dashed var(--fg-muted);
}
</style>
