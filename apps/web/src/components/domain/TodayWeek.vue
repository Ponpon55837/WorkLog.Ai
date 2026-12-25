<script setup lang="ts">
import { computed, ref } from "vue";
import { PhCaretLeft, PhCaretRight } from "@phosphor-icons/vue";
import type { ActivityDay } from "@work-intelligence/core";
import UiIconButton from "../ui/UiIconButton.vue";
import { localDate, spaceDateNumbers, toDateInputValue, weekdayLabel } from "../../utils/format";
import { weekDates } from "../../utils/today";
import { intlLocale, t } from "../../i18n";

/** One Monday-to-Sunday week of finished Sessions, from the activity read; the page says what a day does. */
const props = defineProps<{
  days: readonly ActivityDay[];
  today: string;
  known: boolean;
  /** The day the page is narrowed to, if it is one. */
  selected?: string;
}>();
const emit = defineEmits<{ select: [date: string] }>();

// 53 weeks of activity are read, so the strip goes back no further.
const OLDEST_WEEK = 52;
const shift = ref(0);

const counts = computed(() => new Map(props.days.map((day) => [day.date, day.sessions])));
const dates = computed(() => weekDates(localDate(props.today), shift.value).map((date) => toDateInputValue(date)));
const monthDay = computed(() => {
  const format = new Intl.DateTimeFormat(intlLocale(), { month: "long", day: "numeric" });
  return (date: string) => spaceDateNumbers(format.format(localDate(date)));
});
const range = computed(() =>
  t("dashboard.weekRange", {
    from: monthDay.value(dates.value[0]!),
    to: monthDay.value(dates.value[6]!),
  }),
);

function sessionsOn(date: string): number {
  return counts.value.get(date) ?? 0;
}

/** The accessible name starts with what the button shows, so speech input can name it by what is on screen. */
function dayName(date: string): string {
  return `${weekdayLabel(localDate(date), false, "narrow")} ${Number(date.slice(8))}${t("session.comma")}${dayLabel(date)}`;
}

function dayLabel(date: string): string {
  const day = `${monthDay.value(date)} ${weekdayLabel(localDate(date))}`;
  if (date > props.today || !props.known) return day;
  return t("dashboard.activityCellLabel", { date: day, count: sessionsOn(date) });
}
</script>

<template>
  <div class="today-week">
    <div class="today-week__bar">
      <span>{{ range }}</span>
      <span class="today-week__step">
        <UiIconButton
          :icon="PhCaretLeft"
          :label="t('dashboard.previousWeek')"
          size="sm"
          :disabled="shift >= OLDEST_WEEK"
          @click="shift += 1"
        />
        <UiIconButton
          :icon="PhCaretRight"
          :label="t('dashboard.nextWeek')"
          size="sm"
          :disabled="shift === 0"
          @click="shift -= 1"
        />
      </span>
    </div>
    <div class="today-week__days" role="group" :aria-label="t('dashboard.weekDays')">
      <button
        v-for="date in dates"
        :key="date"
        type="button"
        :class="['today-week__day', { 'is-today': date === today, 'is-selected': date === selected }]"
        :disabled="date > today"
        :data-date="date"
        :aria-label="dayName(date)"
        :aria-current="date === today ? 'date' : undefined"
        :aria-pressed="selected === undefined ? undefined : date === selected"
        :title="dayLabel(date)"
        @click="emit('select', date)"
      >
        <!-- The space is part of the text a screen reader compares with the button's name. -->
        <span>{{ weekdayLabel(localDate(date), false, "narrow") }}</span>
        {{ " " }}
        <b>{{ Number(date.slice(8)) }}</b>
        <i :style="{ width: `${Math.min(4, sessionsOn(date)) * 4}px` }" aria-hidden="true"></i>
      </button>
    </div>
  </div>
</template>

<style scoped>
.today-week {
  margin-top: var(--space-2);
}

.today-week__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.today-week__step {
  display: flex;
}

/* The arrows are grey already, so one with nowhere to go has to fade as well. */
.today-week__step :deep(button:disabled) {
  opacity: 0.4;
}

.today-week__days {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: var(--space-1);
  margin-top: var(--space-1);
}

.today-week__day {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 2px;
  min-width: 0;
  min-height: 56px;
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
}

.today-week__day b {
  color: var(--fg);
  font-size: var(--text-md);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.today-week__day i {
  height: 4px;
  border-radius: var(--radius-xs);
  background: var(--fg-muted);
}

.today-week__day:hover:not(:disabled) {
  background: var(--bg-muted);
}

.today-week__day.is-today {
  background: var(--bg-muted);
}

.today-week__day.is-selected {
  background: var(--accent-soft);
}

.today-week__day:disabled,
.today-week__day:disabled b {
  cursor: default;
  opacity: 0.5;
}
</style>
