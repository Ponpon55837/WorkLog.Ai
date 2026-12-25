<script setup lang="ts">
import { computed } from "vue";
import type { Tone } from "./types";
import { t } from "../../i18n";

/** Each series is scaled independently so low-volume series stay visible; the value table keeps exact counts. */
const props = defineProps<{
  labels: readonly string[];
  series: readonly { name: string; tone: Tone; values: readonly number[] }[];
  label: string;
  labelEvery?: number;
  compact?: boolean;
  showValues?: boolean;
  legend?: boolean;
  highlight?: number;
  /** Folds the value table under this label, as `compact` does under its own. */
  tableLabel?: string;
  /** Each column is then a button that emits its index. */
  selectable?: boolean;
}>();
const emit = defineEmits<{ select: [index: number] }>();

const maxima = computed(() => props.series.map((item) => Math.max(1, ...item.values)));
const every = computed(() => props.labelEvery ?? Math.max(1, Math.ceil(props.labels.length / 8)));

function showLabel(index: number): boolean {
  const last = props.labels.length - 1;
  return index === last || (index % every.value === 0 && last - index >= Math.ceil(every.value / 2));
}

/** Starts with the text drawn on the column, so what is read out matches what is seen. */
function columnName(point: string, index: number): string {
  const drawn = props.showValues ? `${props.series.map((item) => item.values[index] ?? 0).join(" / ")} ` : "";
  return `${drawn}${point} · ${props.series.map((item) => `${item.name} ${item.values[index] ?? 0}`).join(" · ")}`;
}

function height(seriesIndex: number, value: number): string {
  return value ? `${Math.max(6, (value / (maxima.value[seriesIndex] ?? 1)) * 100)}%` : "2px";
}
</script>

<template>
  <figure :class="['ui-bar-chart', { 'ui-bar-chart--compact': compact }]">
    <figcaption v-if="!compact || legend" class="ui-bar-chart__legend">
      <span v-for="item in series" :key="item.name"><i :class="`tone-${item.tone}`"></i>{{ item.name }}</span>
    </figcaption>
    <div class="ui-bar-chart__plot" :role="selectable ? 'group' : 'img'" :aria-label="label">
      <component
        :is="selectable ? 'button' : 'div'"
        v-for="(point, index) in labels"
        :key="point"
        :type="selectable ? 'button' : undefined"
        :aria-label="selectable ? columnName(point, index) : undefined"
        @click="selectable && emit('select', index)"
        :class="['ui-bar-chart__column', { 'ui-bar-chart__column--highlight': index === highlight }]"
        :title="`${point} · ${series.map((item) => `${item.name} ${item.values[index] ?? 0}`).join(' · ')}`"
      >
        <span v-if="showValues" class="ui-bar-chart__value" aria-hidden="true">{{
          series.map((item) => item.values[index] ?? 0).join(" / ")
        }}</span>
        <div class="ui-bar-chart__bars">
          <i
            v-for="(item, seriesIndex) in series"
            :key="item.name"
            :class="`tone-${item.tone}`"
            :style="{ height: height(seriesIndex, item.values[index] ?? 0) }"
          ></i>
        </div>
        <span class="ui-bar-chart__x"
          ><span v-if="showLabel(index)">{{ point }}</span></span
        >
      </component>
    </div>
    <p v-if="!compact" class="ui-bar-chart__hint">{{ t("ui.eachBarScalesToIts") }}</p>
    <component :is="compact || tableLabel ? 'details' : 'div'" class="ui-bar-chart__table">
      <summary v-if="compact || tableLabel" class="ui-bar-chart__toggle">
        {{ tableLabel ?? t("ui.trendChartValues") }}
      </summary>
      <div class="ui-bar-chart__data" role="region" :aria-label="t('ui.trendChartValues')" tabindex="0">
        <table>
          <caption>
            {{
              t("ui.actualCountsPerPeriod")
            }}
          </caption>
          <thead>
            <tr>
              <th scope="col">{{ t("ui.period") }}</th>
              <th v-for="item in series" :key="item.name" scope="col">{{ item.name }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(point, index) in labels" :key="point">
              <th scope="row">{{ point }}</th>
              <td v-for="item in series" :key="item.name">{{ item.values[index] ?? 0 }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </component>
  </figure>
</template>

<style scoped>
.ui-bar-chart {
  margin: 0;
  padding: var(--space-4);
}

.ui-bar-chart__legend {
  display: flex;
  gap: var(--space-4);
  margin-bottom: var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-bar-chart__legend i {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin-right: 6px;
  border-radius: var(--radius-xs);
  vertical-align: -1px;
}

.ui-bar-chart__plot {
  display: flex;
  gap: var(--space-1);
  height: 180px;
  border-bottom: 1px solid var(--border-muted);
}

.ui-bar-chart__column {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

button.ui-bar-chart__column {
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

button.ui-bar-chart__column:hover {
  background: var(--bg-muted);
}

.ui-bar-chart__bars {
  display: flex;
  flex: 1;
  align-items: flex-end;
  justify-content: center;
  gap: 2px;
}

.ui-bar-chart__bars i {
  width: 40%;
  max-width: 16px;
  border-radius: var(--radius-xs) var(--radius-xs) 0 0;
}

.ui-bar-chart__x {
  position: relative;
  height: 20px;
  padding-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-align: center;
  white-space: nowrap;
}

/* Labels may be wider than their column; center them over it and let them overflow sideways. */
.ui-bar-chart__x span {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
}

.ui-bar-chart__hint {
  margin: var(--space-2) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-bar-chart--compact .ui-bar-chart__plot {
  height: 112px;
}

.ui-bar-chart--compact .ui-bar-chart__bars i {
  width: 60%;
  max-width: 32px;
}

.ui-bar-chart--compact .ui-bar-chart__x {
  height: 34px;
}

.ui-bar-chart--compact .ui-bar-chart__x span {
  width: 4em;
  line-height: 1.25;
  overflow-wrap: anywhere;
  white-space: normal;
}

.ui-bar-chart__column--highlight .ui-bar-chart__x,
.ui-bar-chart__column--highlight .ui-bar-chart__value {
  color: var(--fg);
  font-weight: 600;
}

.ui-bar-chart__value {
  padding-bottom: 2px;
  color: var(--fg);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.ui-bar-chart__toggle {
  margin-top: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  cursor: pointer;
}

.ui-bar-chart__toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.ui-bar-chart__data {
  max-height: 240px;
  margin-top: var(--space-4);
  overflow: auto;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
}

.ui-bar-chart__data:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.ui-bar-chart__data table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: var(--text-sm);
  text-align: left;
}

.ui-bar-chart__data caption {
  padding: var(--space-2) var(--space-3);
  color: var(--fg-muted);
  text-align: left;
}

.ui-bar-chart__data th,
.ui-bar-chart__data td {
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--border-muted);
  white-space: nowrap;
}

.ui-bar-chart__data thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bg-surface);
  color: var(--fg-muted);
  font-weight: 500;
}

.ui-bar-chart__data tbody th {
  font-weight: 500;
}

.ui-bar-chart__data td {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.tone-accent {
  background: var(--accent);
}
.tone-done {
  background: var(--done);
}
.tone-success {
  background: var(--success);
}
.tone-attention {
  background: var(--attention);
}
.tone-danger {
  background: var(--danger);
}
.tone-neutral {
  background: var(--fg-muted);
}
</style>
