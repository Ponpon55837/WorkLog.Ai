<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import UiMeter from "../ui/UiMeter.vue";
import { useUsageStore } from "../../stores/usage";
import { formatClock, formatCount, formatDurationMs, formatTokens } from "../../utils/format";
import { usageBlockRows } from "../../utils/usage";
import { t } from "../../i18n";

const usageStore = useUsageStore();
const { scanResult } = storeToRefs(usageStore);

const blocks = computed(() => usageBlockRows(scanResult.value?.blocks ?? []));
</script>

<template>
  <section v-if="blocks.length > 0" data-testid="usage-blocks">
    <h2>{{ t("usage.blockTitle") }}</h2>
    <div v-for="block in blocks" :key="block.agentLabel" class="usage-block__agent">
      <p>
        {{
          t("usage.blockNow", {
            agent: block.agentLabel,
            left: formatDurationMs(block.remainingMs),
            rate: formatTokens(block.primaryPerMinute),
          })
        }}
      </p>
      <UiMeter
        :max="1"
        :segments="[{ value: block.progress, tone: 'accent', label: t('usage.blockElapsed') }]"
        :label="t('usage.blockProgress')"
      />
      <p class="usage-block__muted">
        <span>{{ t("usage.blockStartsAt", { time: formatClock(block.startAt) }) }}</span>
        <span>{{ t("usage.blockEndsAt", { time: formatClock(block.endAt) }) }}</span>
        <span :title="formatCount(block.primary)">{{
          t("usage.blockSoFar", { total: formatTokens(block.primary) })
        }}</span>
      </p>
    </div>
    <p class="usage-block__muted">{{ t("usage.blockRateNote") }}</p>
  </section>
</template>

<style scoped>
.usage-block__agent + .usage-block__agent {
  margin-top: var(--space-4);
}

.usage-block__agent p {
  margin-bottom: var(--space-1);
}

.usage-block__muted {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-3);
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
</style>
