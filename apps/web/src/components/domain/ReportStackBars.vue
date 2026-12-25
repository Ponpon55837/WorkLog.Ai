<script setup lang="ts">
import { computed } from "vue";
import { verifyMarks } from "../../utils/verify-marks";
import type { TrendCounts } from "../../utils/report-trend";
import { t } from "../../i18n";

/** One column per period, its work stacked by verification; a column opens that period. */
const props = defineProps<{
  /** Names the group of columns. */
  label: string;
  /** Left out where the same marks are already named just above. */
  legend?: boolean;
  bars: readonly { key: string; short: string; name: string; counts: TrendCounts | null; current: boolean }[];
}>();
const emit = defineEmits<{ select: [index: number] }>();

/** Past this many columns only every so often is one labelled; each still says its period when read. */
const labelLimit = 12;

const marks = computed(verifyMarks);
const every = computed(() => Math.ceil(props.bars.length / labelLimit));
const most = computed(() => Math.max(1, ...props.bars.map((bar) => total(bar.counts))));

function total(counts: TrendCounts | null): number {
  return counts ? counts.passed + counts.partial + counts.failed + counts.none : 0;
}

/** Starts with the text drawn on the column, so what is read out matches what is seen. */
function describe(bar: { short: string; name: string; counts: TrendCounts | null }): string {
  if (!bar.counts)
    return `${t("reports.periodUnread")} ${bar.short} · ${t("reports.trendPeriodUnread", { name: bar.name })}`;
  const values = { name: bar.name, count: total(bar.counts), failed: bar.counts.failed };
  return `${bar.short} · ${t(bar.counts.failed ? "reports.trendPeriodFailed" : "reports.trendPeriod", values)}`;
}

function height(value: number): string {
  return `${(value / most.value) * 88}%`;
}
</script>

<template>
  <div class="stack-bars" role="group" :aria-label="label">
    <button
      v-for="(bar, index) in bars"
      :key="bar.key"
      type="button"
      class="stack-bars__column"
      :aria-current="bar.current ? 'true' : undefined"
      :aria-label="describe(bar)"
      :title="describe(bar)"
      @click="emit('select', index)"
    >
      <span class="stack-bars__stack">
        <template v-if="bar.counts">
          <template v-for="mark in marks" :key="mark.key">
            <i
              v-if="bar.counts[mark.key]"
              :class="['verify-mark', `verify-mark--${mark.key}`]"
              :style="{ height: height(bar.counts[mark.key]) }"
            ></i>
          </template>
        </template>
        <span v-else class="stack-bars__unread">{{ t("reports.periodUnread") }}</span>
      </span>
      <span class="stack-bars__label">{{ index % every === 0 ? bar.short : "" }}</span>
    </button>
  </div>
  <ul v-if="legend" class="stack-bars__legend">
    <li v-for="mark in marks" :key="mark.key">
      <i :class="['verify-mark', `verify-mark--${mark.key}`]" aria-hidden="true"></i>{{ mark.label }}
    </li>
  </ul>
</template>

<style scoped>
.stack-bars {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 2px;
}

.stack-bars__column {
  display: grid;
  grid-template-rows: 128px 24px;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: var(--text-sm);
  text-align: center;
  cursor: pointer;
}

.stack-bars__column:hover {
  background: var(--bg-muted);
}

.stack-bars__column[aria-current="true"] {
  color: var(--fg);
}

.stack-bars__stack {
  display: flex;
  flex-direction: column-reverse;
  align-items: center;
  gap: 2px;
  padding-top: var(--space-1);
}

.stack-bars__stack i {
  width: min(24px, 70%);
}

.stack-bars__unread {
  writing-mode: vertical-rl;
  font-size: var(--text-sm);
}

.stack-bars__label {
  line-height: 24px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.stack-bars__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
  margin: var(--space-2) 0 0;
  padding: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  list-style: none;
}

.stack-bars__legend li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.stack-bars__legend i {
  width: 12px;
  height: 12px;
}
</style>
