<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { PhCalendarBlank, PhCaretDown, PhCaretLeft, PhCaretRight } from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import { usePopover } from "../../composables/usePopover";
import { useTodayStore } from "../../stores/today";
import { datePresetRange, type DatePresetKey } from "../../utils/date-presets";
import {
  formatDateRangeText,
  formatFullDate,
  spaceDateNumbers,
  localDate,
  startOfMonth,
  toDateInputValue,
  weekdayLabel,
} from "../../utils/format";
import type { DateRange } from "./types";
import { intlLocale, t, type MessageKey } from "../../i18n";

const props = withDefaults(
  defineProps<{
    label?: string;
    variant?: "filter" | "button";
    align?: "start" | "end";
    allowAllDates?: boolean;
    selectionMode?: "range" | "single";
    dialogLabel?: string;
    /** Only the calendar until a range is applied; the label stays the button's name. */
    iconOnly?: boolean;
  }>(),
  {
    variant: "filter",
    align: "end",
    allowAllDates: true,
    selectionMode: "range",
  },
);
const model = defineModel<DateRange>({ required: true });
const PRESET_LABELS: Record<DatePresetKey, MessageKey> = {
  all: "ui.anyDate",
  today: "common.today",
  yesterday: "common.yesterday",
  "7d": "ui.last7Days",
  month: "common.thisMonth",
};

const { open, trigger, panel, style, toggle, close } = usePopover({ align: computed(() => props.align), width: 296 });
const todayStore = useTodayStore();
const { today } = storeToRefs(todayStore);

const month = ref(startOfMonth(localDate(today.value)));
const draftFrom = ref("");

// The default label is resolved here, not in withDefaults, so it follows the current locale.
const label = computed(() => props.label ?? t("ui.date"));
const dialogLabel = computed(
  () => props.dialogLabel ?? (props.selectionMode === "single" ? label.value : t("ui.chooseDateRange")),
);

// 2024-01-07 is a Sunday; the calendar grid starts its weeks on Sunday.
const weekdays = computed(() =>
  Array.from({ length: 7 }, (_, day) => weekdayLabel(new Date(2024, 0, 7 + day), false, "narrow")),
);

const presets = computed(() => {
  if (props.selectionMode === "single") {
    return [];
  }
  const keys: DatePresetKey[] = ["today", "yesterday", "7d", "month"];
  return (props.allowAllDates ? (["all", ...keys] as DatePresetKey[]) : keys).map((key) => ({
    key,
    label: t(PRESET_LABELS[key]),
    range: datePresetRange(key, today.value),
  }));
});

const activePreset = computed(() =>
  presets.value.find((preset) => preset.range.from === model.value.from && preset.range.to === model.value.to),
);
const applied = computed(() => Boolean(model.value.from || model.value.to));
const triggerText = computed(() => {
  if (!applied.value) {
    return label.value;
  }
  if (activePreset.value) {
    return activePreset.value.label;
  }
  return formatDateRangeText(model.value);
});
const highlighted = computed(() => applied.value && props.selectionMode === "range" && props.allowAllDates);

const monthLabel = computed(() =>
  spaceDateNumbers(new Intl.DateTimeFormat(intlLocale(), { year: "numeric", month: "long" }).format(month.value)),
);
const days = computed(() => {
  const start = shift(month.value, -month.value.getDay());
  const from = draftFrom.value || model.value.from;
  const to = draftFrom.value ? "" : model.value.to;
  return Array.from({ length: 42 }, (_, index) => {
    const date = shift(start, index);
    const value = toDateInputValue(date);
    return {
      value,
      label: date.getDate(),
      // The visible day number alone is ambiguous; the long date contains it, so the name still matches the label.
      name: formatFullDate(date),
      outside: date.getMonth() !== month.value.getMonth(),
      today: value === today.value,
      edge: value === from || value === to,
      inRange: Boolean(from && to && value > from && value < to),
    };
  });
});

function shift(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function choosePreset(key: DatePresetKey): void {
  // The range is worked out at the click, from the day it is now.
  model.value = datePresetRange(key, todayStore.refresh());
  draftFrom.value = "";
  close();
}

function pickDay(value: string): void {
  if (props.selectionMode === "single") {
    model.value = { from: value, to: value };
    close();
    return;
  }
  if (!draftFrom.value) {
    draftFrom.value = value;
    return;
  }
  const [from, to] = draftFrom.value <= value ? [draftFrom.value, value] : [value, draftFrom.value];
  model.value = { from, to };
  draftFrom.value = "";
  close();
}

watch(open, (value) => {
  if (value) {
    draftFrom.value = "";
    const now = todayStore.refresh();
    month.value = startOfMonth(localDate(model.value.from || now));
  }
});
</script>

<template>
  <button
    ref="trigger"
    type="button"
    :class="[
      'ui-date-range__trigger',
      `ui-date-range__trigger--${variant}`,
      {
        'is-applied': applied,
        'is-highlighted': highlighted,
        'is-open': open,
        'is-icon-only': iconOnly && !applied,
      },
    ]"
    aria-haspopup="dialog"
    :aria-expanded="open"
    :title="applied || iconOnly ? triggerText : undefined"
    @click="toggle"
  >
    <PhCalendarBlank v-if="variant === 'button'" :size="18" aria-hidden="true" />
    <span :class="{ 'sr-only': iconOnly && !applied }">{{ triggerText }}</span>
    <PhCaretDown v-if="!iconOnly || applied" :size="16" aria-hidden="true" />
  </button>
  <Teleport to="body">
    <div v-if="open" ref="panel" class="ui-date-range__panel" :style="style" role="dialog" :aria-label="dialogLabel">
      <div v-if="presets.length" class="ui-date-range__presets">
        <button
          v-for="preset in presets"
          :key="preset.key"
          type="button"
          :class="{ 'is-active': activePreset?.key === preset.key }"
          @click="choosePreset(preset.key)"
        >
          {{ preset.label }}
        </button>
      </div>
      <div class="ui-date-range__calendar">
        <div class="ui-date-range__toolbar">
          <button
            type="button"
            :aria-label="t('ui.previousMonth')"
            @click="month = new Date(month.getFullYear(), month.getMonth() - 1, 1)"
          >
            <PhCaretLeft :size="18" aria-hidden="true" />
          </button>
          <strong>{{ monthLabel }}</strong>
          <button
            type="button"
            :aria-label="t('ui.nextMonth')"
            @click="month = new Date(month.getFullYear(), month.getMonth() + 1, 1)"
          >
            <PhCaretRight :size="18" aria-hidden="true" />
          </button>
        </div>
        <div class="ui-date-range__weekdays" aria-hidden="true">
          <span v-for="(weekday, index) in weekdays" :key="index">{{ weekday }}</span>
        </div>
        <div class="ui-date-range__grid">
          <button
            v-for="day in days"
            :key="day.value"
            type="button"
            :aria-label="day.name"
            :aria-pressed="day.edge"
            :class="{
              'is-outside': day.outside,
              'is-today': day.today,
              'is-edge': day.edge,
              'is-in-range': day.inRange,
            }"
            @click="pickDay(day.value)"
          >
            {{ day.label }}
          </button>
        </div>
        <p class="ui-date-range__hint">
          {{
            selectionMode === "single"
              ? t("ui.clickADateToSet")
              : draftFrom
                ? t("ui.startsChooseAnEndDate", { draftFrom })
                : t("ui.clickTwoDatesForA")
          }}
        </p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ui-date-range__trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: var(--control-height-sm);
  padding: 0 var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: none;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  white-space: nowrap;
}

.ui-date-range__trigger:hover,
.ui-date-range__trigger.is-open {
  background: var(--bg-muted);
  color: var(--fg);
}

.ui-date-range__trigger.is-applied {
  color: var(--fg);
  font-weight: 600;
}

.ui-date-range__trigger.is-highlighted {
  color: var(--accent);
}

.ui-date-range__trigger--button {
  height: var(--control-height);
  padding: 0 var(--space-3);
  background: var(--bg-muted);
  color: var(--fg);
  font-size: var(--text-md);
}

.ui-date-range__trigger--button:hover,
.ui-date-range__trigger--button.is-open {
  background: color-mix(in srgb, var(--fg) 8%, var(--bg-muted));
}

.ui-date-range__trigger--button.is-highlighted {
  background: var(--accent-soft);
  color: var(--accent);
}

/* An icon among a list's other icon buttons is bare like them. */
.ui-date-range__trigger--button.is-icon-only {
  justify-content: center;
  width: var(--control-height-sm);
  height: var(--control-height-sm);
  padding: 0;
  background: none;
}

.ui-date-range__trigger--button.is-icon-only:hover,
.ui-date-range__trigger--button.is-icon-only.is-open {
  background: var(--bg-muted);
}

.ui-date-range__trigger :deep(svg) {
  color: var(--fg-muted);
}

.ui-date-range__trigger.is-highlighted :deep(svg) {
  color: var(--accent);
}

.ui-date-range__panel {
  position: fixed;
  z-index: 60;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-outer);
  background: var(--bg-surface);
  box-shadow: var(--shadow-popover);
}

.ui-date-range__presets {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  padding: var(--space-2);
  border-bottom: 1px solid var(--border-muted);
}

.ui-date-range__presets button {
  height: 26px;
  padding: 0 var(--space-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: none;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-date-range__presets button:hover {
  color: var(--fg);
}

.ui-date-range__presets button.is-active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}

.ui-date-range__calendar {
  padding: var(--space-2) var(--space-3) var(--space-3);
}

.ui-date-range__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-2);
  font-size: var(--text-sm);
}

.ui-date-range__toolbar button {
  display: inline-flex;
  padding: var(--space-1);
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg-muted);
}

.ui-date-range__toolbar button:hover {
  background: var(--bg-muted);
  color: var(--fg);
}

.ui-date-range__weekdays,
.ui-date-range__grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  text-align: center;
}

.ui-date-range__weekdays span {
  padding: var(--space-1) 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-date-range__grid button {
  height: 32px;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  font-size: var(--text-sm);
}

.ui-date-range__grid button:hover {
  background: var(--bg-muted);
}

/* --fg-muted already reads as secondary and meets AA in both themes; an extra opacity would dim it below 4.5:1. */
.ui-date-range__grid .is-outside {
  color: var(--fg-muted);
}
.ui-date-range__grid .is-today {
  box-shadow: inset 0 0 0 1px var(--border-strong);
}
.ui-date-range__grid .is-in-range {
  border-radius: 0;
  background: var(--accent-soft);
}
.ui-date-range__grid .is-edge {
  background: var(--accent);
  color: var(--fg-on-accent);
  font-weight: 600;
}

.ui-date-range__hint {
  margin-top: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
