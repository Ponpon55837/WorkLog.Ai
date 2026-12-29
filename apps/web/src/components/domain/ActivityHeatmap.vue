<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhClockCounterClockwise } from "@phosphor-icons/vue";
import type { ActivityDay } from "@work-intelligence/core";
import { useTodayStore } from "../../stores/today";
import { buildActivityCalendar } from "../../utils/activity-calendar";
import { formatCalendar, localDate, weekdayLabel } from "../../utils/format";
import UiEmptyState from "../ui/UiEmptyState.vue";
import { t } from "../../i18n";

const props = defineProps<{
  days: readonly ActivityDay[];
  /** The report's words, which count pieces of work instead of Sessions. */
  plain?: boolean;
}>();
const emit = defineEmits<{ select: [date: string] }>();

const { today } = storeToRefs(useTodayStore());

const grid = ref<HTMLElement | null>(null);
const focusedDate = ref<string | null>(null);

// The report's cells keep their size and scroll sideways, standing at the latest weeks first.
const scroller = useTemplateRef<HTMLElement>("scroller");

const calendar = computed(() => buildActivityCalendar(localDate(today.value), props.days));
const lastDate = computed(() => calendar.value.to);
const tabbableDate = computed(() => focusedDate.value ?? lastDate.value);
// 2024-01-01 is a Monday, so these are the Monday, Wednesday and Friday labels of the locale.
const weekdayLabels = computed(() =>
  [0, 2, 4].map((row) => ({ row: row + 1, text: weekdayLabel(new Date(2024, 0, 1 + row), false, "short") })),
);
const monthLabels = computed(() =>
  calendar.value.months.map(({ week, date }) => ({ week: week + 1, text: formatCalendar(date, { month: "short" }) })),
);
const busiest = computed(() => {
  let best: { date: string; sessions: number } | null = null;
  for (const week of calendar.value.weeks)
    for (const cell of week) if (cell && cell.sessions > 0 && cell.sessions >= (best?.sessions ?? 0)) best = cell;
  return best;
});

const totalSentence = computed(() =>
  t(props.plain ? "reports.heatmapTotal" : "dashboard.activityTotal", { count: calendar.value.total }),
);
/** What follows the total: a dot on Today, and on the report a space only after a full stop that carries none. */
const busiestSentence = computed(() => {
  const day = busiest.value;
  if (!day) return "";
  const values = { date: cellDate(day.date), count: day.sessions };
  if (!props.plain) return ` · ${t("dashboard.activityBusiest", values)}`;
  const gap = totalSentence.value.endsWith(".") ? " " : "";
  return gap + t("reports.heatmapBusiest", values);
});

function cellDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return formatCalendar(new Date(year!, month! - 1, day), { dateStyle: "long" });
}

function cellLabel(date: string, sessions: number): string {
  return t(props.plain ? "reports.heatmapCell" : "dashboard.activityCellLabel", {
    date: cellDate(date),
    count: sessions,
  });
}

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(year!, month! - 1, day! + days);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
}

/** Up/Down move one day, Left/Right one week; moves outside the drawn range are ignored. */
function onKeydown(event: KeyboardEvent, date: string): void {
  const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
  if (step === undefined) return;
  event.preventDefault();
  const target = shiftDate(date, step);
  const button = grid.value?.querySelector<HTMLButtonElement>(`[data-date="${target}"]`);
  if (!button) return;
  focusedDate.value = target;
  void nextTick(() => button.focus());
}

// The report's cells keep their size and scroll sideways, standing at the latest weeks first.
watch(
  scroller,
  (element) => {
    if (element && props.plain) element.scrollLeft = element.scrollWidth;
  },
  { flush: "post" },
);
</script>

<template>
  <UiEmptyState
    v-if="calendar.total === 0"
    compact
    :icon="PhClockCounterClockwise"
    :title="t('dashboard.activityEmptyTitle')"
    :description="t('dashboard.activityEmptyDescription')"
  />
  <div v-else :class="['activity', { 'activity--plain': plain }]">
    <div ref="scroller" class="activity__scroller">
      <div class="activity__chart">
        <div v-if="!plain" class="activity__months" aria-hidden="true">
          <span
            v-for="month in monthLabels"
            :key="month.week"
            :class="{ 'activity__month--end': month.week > 50 }"
            :style="{ gridColumn: month.week > 50 ? '50 / -1' : month.week }"
            >{{ month.text }}</span
          >
        </div>
        <div v-if="!plain" class="activity__weekdays" aria-hidden="true">
          <span v-for="label in weekdayLabels" :key="label.row" :style="{ gridRow: label.row }">{{ label.text }}</span>
        </div>
        <div ref="grid" class="activity__grid" role="group" :aria-label="t('dashboard.activityCalendarLabel')">
          <template v-for="(week, weekIndex) in calendar.weeks" :key="weekIndex">
            <template v-for="(cell, row) in week" :key="`${weekIndex}-${row}`">
              <button
                v-if="cell"
                type="button"
                :class="[
                  'activity__cell',
                  `activity__cell--${cell.level}`,
                  { 'activity__cell--today': cell.date === lastDate },
                ]"
                :data-date="cell.date"
                :tabindex="cell.date === tabbableDate ? 0 : -1"
                :aria-label="cellLabel(cell.date, cell.sessions)"
                :title="cellLabel(cell.date, cell.sessions)"
                @click="emit('select', cell.date)"
                @keydown="onKeydown($event, cell.date)"
              ></button>
              <span v-else class="activity__spacer" aria-hidden="true"></span>
            </template>
          </template>
        </div>
      </div>
    </div>
    <div class="activity__caption">
      <p class="activity__total">
        <span data-testid="activity-total">{{ totalSentence }}</span><span v-if="busiest">{{ busiestSentence }}</span>
      </p>
      <div v-if="!plain" class="activity__legend" aria-hidden="true">
        <span>{{ t("dashboard.activityLess") }}</span>
        <span v-for="level in 5" :key="level" :class="['activity__swatch', `activity__cell--${level - 1}`]"></span>
        <span>{{ t("dashboard.activityMore") }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.activity {
  --activity-cell: 12px;
  --activity-gap: clamp(1px, 0.3vw, 3px);
  display: grid;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-4);
}

.activity__caption {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1) var(--space-4);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.activity__total {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* The full calendar follows its container width, including after sidebar or window changes. */
.activity__scroller {
  min-width: 0;
  container-type: inline-size;
  padding-bottom: var(--space-1);
}

.activity__chart {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  grid-template-rows: 16px auto;
  column-gap: var(--space-2);
  row-gap: var(--space-1);
  width: 100%;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.activity__months {
  display: grid;
  grid-column: 2;
  column-gap: var(--activity-gap);
  grid-template-columns: repeat(53, minmax(0, 1fr));
  overflow: hidden;
  white-space: nowrap;
}

.activity__month--end {
  text-align: right;
}

/* Match weekday rows to the square cells as the available width changes. */
.activity__weekdays {
  display: grid;
  grid-column: 1;
  grid-row: 2;
  grid-template-rows: repeat(7, 1fr);
  row-gap: var(--activity-gap);
  align-items: center;
  line-height: 1;
}

.activity__grid {
  display: grid;
  grid-column: 2;
  grid-row: 2;
  grid-auto-flow: column;
  grid-template-rows: repeat(7, auto);
  grid-template-columns: repeat(53, minmax(0, 1fr));
  gap: var(--activity-gap);
}

.activity__spacer {
  aspect-ratio: 1;
}

.activity__cell {
  width: 100%;
  height: auto;
  min-width: 0;
  aspect-ratio: 1;
  padding: 0;
  border: 1px solid var(--border-muted);
  border-radius: 2px;
  background: var(--bg-muted);
  cursor: pointer;
}

/* Activity is a neutral amount, not a status: accent, not success (green means passed/tracked in the status mapping). */
.activity__cell--1 {
  background: color-mix(in srgb, var(--accent) 24%, var(--bg-muted));
}
.activity__cell--2 {
  background: color-mix(in srgb, var(--accent) 48%, var(--bg-muted));
}
.activity__cell--3 {
  background: color-mix(in srgb, var(--accent) 72%, var(--bg-muted));
}
.activity__cell--4 {
  background: var(--accent);
}

/* The report's calendar is the bare grid: small cells of one size, at the left edge of the reading column. */
.activity--plain {
  padding: var(--space-1) 0 0;
}
.activity--plain .activity__scroller {
  overflow-x: auto;
  /* Room for the outline of today's cell, taken back so the first column starts where the caption does. */
  margin-inline: -2px;
  padding: 2px 2px var(--space-2);
}
.activity--plain .activity__chart {
  display: block;
}
.activity--plain .activity__grid {
  grid-template-columns: repeat(53, 10px);
  grid-template-rows: repeat(7, 10px);
  gap: 2px;
  width: max-content;
}

/* The report draws amounts in shades of gray. */
.activity--plain .activity__cell--1 {
  background: color-mix(in srgb, var(--fg-muted) 30%, var(--bg-muted));
}
.activity--plain .activity__cell--2 {
  background: color-mix(in srgb, var(--fg-muted) 55%, var(--bg-muted));
}
.activity--plain .activity__cell--3 {
  background: color-mix(in srgb, var(--fg-muted) 80%, var(--bg-muted));
}
.activity--plain .activity__cell--4 {
  background: var(--fg);
}

/* Keep month names legible when all 53 weeks share a narrow container. */
@container (max-width: 480px) {
  .activity__months span:nth-child(even):not(:last-child) {
    visibility: hidden;
  }
}

/* Today is the one outlined cell. */
.activity__cell--today {
  outline: 1px solid var(--fg);
  outline-offset: 1px;
}

.activity__cell:hover {
  border-color: var(--fg-muted);
}

.activity__cell:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.activity__legend {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.activity__swatch {
  width: var(--activity-cell);
  height: var(--activity-cell);
  border: 1px solid var(--border-muted);
  border-radius: 2px;
}
</style>
