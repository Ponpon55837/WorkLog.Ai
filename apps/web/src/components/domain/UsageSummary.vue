<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { useUsageStore } from "../../stores/usage";
import { formatCount, formatPercent, formatTokens } from "../../utils/format";
import { t } from "../../i18n";

const usageStore = useUsageStore();
const { scanResult: result } = storeToRefs(usageStore);

const stats = computed(() => {
  const value = result.value;
  if (!value) return [];
  const { totals, tokens } = value;
  const cacheShare = tokens.cacheReadShare;
  return [
    { id: "turns", value: formatCount(totals.turns), label: t("usage.statTurns") },
    { id: "sessions", value: formatCount(totals.sessions), label: t("usage.statSessions") },
    { id: "tools", value: formatCount(totals.toolCalls), label: t("usage.statToolCalls") },
    {
      id: "share",
      value: formatPercent(totals.workIntelligenceShare),
      label: t("usage.summaryShare"),
      foot: t("usage.summaryShareFoot", { calls: formatCount(totals.workIntelligenceCalls) }),
    },
    {
      id: "cache-read",
      value: formatTokens(tokens.cacheRead),
      exact: formatCount(tokens.cacheRead),
      label: t("usage.summaryCacheRead"),
      foot: t("usage.summaryCacheReadFoot", { share: cacheShare == null ? "—" : formatPercent(cacheShare) }),
    },
    {
      id: "cache-write",
      value: formatTokens(tokens.cacheCreation),
      exact: formatCount(tokens.cacheCreation),
      label: t("usage.summaryCacheWrite"),
      foot: t("usage.summaryCacheWriteFoot"),
    },
  ];
});
</script>

<template>
  <section v-if="result" class="usage-summary" data-testid="usage-summary">
    <h2>{{ t("usage.whereTitle") }}</h2>
    <ul class="usage-summary__stats">
      <li v-for="stat in stats" :key="stat.id">
        <span class="usage-summary__value" :title="stat.exact">{{ stat.value }}</span>
        <span>{{ stat.label }}</span>
        <span v-if="stat.foot" class="usage-summary__foot">{{ stat.foot }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.usage-summary__stats {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(9rem, 45%), 1fr));
  gap: var(--space-5) var(--space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}

.usage-summary__stats li {
  display: grid;
  align-content: start;
  min-width: 0;
}

.usage-summary__value {
  font-size: var(--text-xl);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.usage-summary__foot {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
