<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhCornersOut, PhMagnifyingGlassMinus, PhMagnifyingGlassPlus } from "@phosphor-icons/vue";
import type { TimelineSession } from "@work-intelligence/core";
import { useTimelineStore } from "../../stores/timeline";
import { formatDate, formatTimeOfDay, localDate, weekdayLabel } from "../../utils/format";
import { rowVerificationVisual, unreadableStatus, verificationVisual } from "../../utils/status";
import { timelineDayStacks, type TimelineDayStack } from "../../utils/timeline-days";
import {
  knowledgeEventIcons,
  knowledgeEventLabels,
  type TimelineDayGroup,
  type TimelineView,
} from "../../utils/timeline-entries";
import UiButton from "../ui/UiButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

const props = defineProps<{
  view: TimelineView;
  /** The Sessions and Knowledge events by day, for the table. */
  groups: readonly TimelineDayGroup[];
  /** The day whose records stand under the chart, as `YYYY-MM-DD`. */
  selectedDate: string;
}>();
const emit = defineEmits<{ "open-session": [sessionId: string]; "select-day": [date: string] }>();

const MAX_DAY_WIDTH = 240;
/** A day opened from the chart is one of at most this many on screen. */
const OPENED_DAYS = 7;
/** Under this width the event icons of neighbouring days would run into each other. */
const MIN_MARKER_DAY_WIDTH = 14;
/** The room a date label such as 12/21 needs before the next one. */
const LABEL_WIDTH = 72;
/** Room at both ends, where the outermost date labels run past their day. */
const EDGE = 24;
const LABEL_STEPS = [1, 2, 5, 7, 14, 30, 61, 91];
const stackKeys = ["passed", "partial", "failed", "unverified", "inProgress"] as const;
const stackLabels: Record<(typeof stackKeys)[number], string> = {
  passed: t("graph.verificationPassed"),
  partial: t("common.partiallyVerified"),
  failed: t("graph.verificationFailed"),
  unverified: t("graph.noVerification"),
  inProgress: t("common.inProgress"),
};

const { timeline, projectId } = storeToRefs(useTimelineStore());

const viewport = useTemplateRef<HTMLElement>("viewport");
const fitWidth = ref(24);
const manualWidth = ref(0);
const viewportWidth = ref(0);
let resizeObserver: ResizeObserver | undefined;

const days = computed(() => timelineDayStacks(timeline.value));
/** Work in progress is named in the legend only when some day holds it. */
const legendKeys = computed(() =>
  stackKeys.filter((key) => key !== "inProgress" || days.value.some((day) => day.inProgress > 0)),
);
/** The busiest day scales every bar. */
const busiest = computed(() => Math.max(1, ...days.value.map((day) => day.total)));
const dayWidth = computed(() => manualWidth.value || fitWidth.value);
const labelStep = computed(
  () => LABEL_STEPS.find((step) => step * dayWidth.value >= LABEL_WIDTH) ?? LABEL_STEPS.at(-1)!,
);
const marked = computed(() => dayWidth.value >= MIN_MARKER_DAY_WIDTH);
const chartStyle = computed(() => ({
  width: `${Math.floor(dayWidth.value * days.value.length) + EDGE * 2}px`,
  paddingInline: `${EDGE}px`,
}));

function dateLabel(date: string): string {
  const day = localDate(date);
  return `${day.getMonth() + 1}/${day.getDate()}`;
}

/** What a day holds, naming the statuses that were counted as having no verification. */
function dayLabel(day: TimelineDayStack): string {
  const statuses = [
    ...(["passed", "partial", "failed"] as const)
      .filter((key) => day[key] > 0)
      .map((key) => `${stackLabels[key]} ${day[key]}`),
    ...day.unverifiedStatuses.map((entry) => `${verificationVisual(entry.status).label} ${entry.count}`),
    ...(day.inProgress > 0 ? [`${stackLabels.inProgress} ${day.inProgress}`] : []),
    ...(day.unreadable > 0 ? [`${unreadableStatus.label} ${day.unreadable}`] : []),
    ...(day.unverifiedUnread > 0 ? [t("graph.unverifiedNotLoaded", { count: day.unverifiedUnread })] : []),
    ...day.eventKinds.map((kind) => knowledgeEventLabels[kind]),
  ];
  return t("graph.dayStack", {
    // Starts with the date drawn under the bar, so the name holds the visible text.
    day: `${dateLabel(day.date)} ${weekdayLabel(localDate(day.date))}`,
    total: day.total,
    breakdown: statuses.join(t("common.listSeparator")),
  });
}

function shownStatus(session: TimelineSession) {
  return rowVerificationVisual(session);
}

function openSession(sessionId: string): void {
  emit("open-session", sessionId);
}

/** Keeps the given day in the middle of the chart. */
function centerOn(index: number): void {
  const element = viewport.value;
  if (element) element.scrollLeft = Math.max(0, EDGE + (index + 0.5) * dayWidth.value - element.clientWidth / 2);
}

async function zoomTo(width: number, anchor?: number): Promise<void> {
  const element = viewport.value;
  const center = anchor ?? (element ? (element.scrollLeft + element.clientWidth / 2 - EDGE) / dayWidth.value - 0.5 : 0);
  const next = Math.min(Math.max(width, fitWidth.value), Math.max(MAX_DAY_WIDTH, fitWidth.value));
  manualWidth.value = next > fitWidth.value ? next : 0;
  await nextTick();
  centerOn(center);
}

/** Choosing a day shows its records below and widens the days around it. */
function openDay(date: string, index: number): void {
  emit("select-day", date);
  void zoomTo(Math.max(dayWidth.value, viewportWidth.value / OPENED_DAYS), index);
}

/** Fits after the viewport is measurable; hidden/list views must not supply a zero width. */
function measure(): void {
  const width = viewport.value?.clientWidth ?? 0;
  if (width <= 0 || days.value.length === 0) return;
  viewportWidth.value = width;
  fitWidth.value = (width - EDGE * 2) / days.value.length;
}

function fitRange(): void {
  manualWidth.value = 0;
  measure();
  if (viewport.value) viewport.value.scrollLeft = 0;
}

watch([() => timeline.value?.from, () => timeline.value?.to, projectId, () => props.view], fitRange, { flush: "post" });
// The viewport is created after loading and may reappear after an empty response.
watch(
  viewport,
  (element, previous) => {
    if (previous) resizeObserver?.unobserve(previous);
    if (element) {
      resizeObserver?.observe(element);
      fitRange();
    }
  },
  { flush: "post" },
);

onMounted(() => {
  resizeObserver = new ResizeObserver(measure);
  if (viewport.value) resizeObserver.observe(viewport.value);
  fitRange();
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
});
</script>

<template>
  <div v-if="timeline" class="timeline">
    <template v-if="view === 'chart'">
      <div class="timeline__tools">
        <UiIconButton
          :icon="PhMagnifyingGlassPlus"
          :label="t('graph.zoomTimeline')"
          :disabled="dayWidth >= MAX_DAY_WIDTH"
          @click="zoomTo(dayWidth * 2)"
        />
        <UiIconButton
          :icon="PhMagnifyingGlassMinus"
          :label="t('graph.zoomOutTimeline')"
          :disabled="!manualWidth"
          @click="zoomTo(dayWidth / 2)"
        />
        <UiIconButton :icon="PhCornersOut" :label="t('graph.showWholePeriod')" @click="fitRange" />
      </div>
      <div
        ref="viewport"
        class="timeline__viewport"
        tabindex="0"
        role="region"
        :aria-label="t('graph.timelineChartScrollsHorizontallyThe')"
      >
        <div class="timeline__chart" :style="chartStyle">
          <component
            :is="day.total > 0 || day.eventKinds.length > 0 ? 'button' : 'div'"
            v-for="(day, index) in days"
            :key="day.date"
            class="timeline__day"
            :type="day.total > 0 || day.eventKinds.length > 0 ? 'button' : undefined"
            :title="day.total > 0 || day.eventKinds.length > 0 ? dayLabel(day) : undefined"
            :aria-label="day.total > 0 || day.eventKinds.length > 0 ? dayLabel(day) : undefined"
            :aria-pressed="day.total > 0 || day.eventKinds.length > 0 ? day.date === selectedDate : undefined"
            :data-testid="day.total > 0 || day.eventKinds.length > 0 ? 'timeline-day' : undefined"
            :data-date="day.date"
            @click="(day.total > 0 || day.eventKinds.length > 0) && openDay(day.date, index)"
          >
            <span class="timeline__stack">
              <template v-for="key in stackKeys" :key="key">
                <i
                  v-if="day[key] > 0"
                  :class="`timeline__segment timeline__segment--${key}`"
                  :data-count="day[key]"
                  :style="{ height: `${(day[key] / busiest) * 88}%` }"
                />
              </template>
            </span>
            <span class="timeline__date">{{
              (days.length - 1 - index) % labelStep === 0 ? dateLabel(day.date) : ""
            }}</span>
            <span v-if="marked" class="timeline__events">
              <component
                :is="knowledgeEventIcons[kind]"
                v-for="kind in day.eventKinds"
                :key="kind"
                :class="`timeline__event timeline__event--${kind}`"
                :size="14"
                aria-hidden="true"
              />
            </span>
          </component>
        </div>
      </div>
      <p class="timeline__legend">
        <span v-for="key in legendKeys" :key="key"
          ><i :class="`timeline__swatch timeline__segment--${key}`" />{{ stackLabels[key] }}</span
        >
        <span v-for="(icon, kind) in knowledgeEventIcons" :key="kind"
          ><component :is="icon" :size="16" aria-hidden="true" />{{ knowledgeEventLabels[kind] }}</span
        >
      </p>
    </template>

    <div v-if="view === 'list'" class="timeline__list" data-testid="timeline-list">
      <table v-for="group in groups" :key="group.day" class="timeline__table">
        <caption>
          {{
            group.day
          }}
        </caption>
        <thead>
          <tr>
            <th scope="col">{{ t("graph.time") }}</th>
            <th scope="col">{{ t("common.project") }}</th>
            <th scope="col">{{ t("common.kind") }}</th>
            <th scope="col">{{ t("common.body") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in group.entries" :key="entry.key">
            <td>
              <time :datetime="entry.at" :title="formatDate(entry.at)">{{ formatTimeOfDay(entry.at) }}</time>
            </td>
            <td>{{ entry.projectName }}</td>
            <td>{{ entry.session ? "Session" : knowledgeEventLabels[entry.event!.kind] }}</td>
            <td>
              <template v-if="entry.session">
                <UiButton variant="link" @click="openSession(entry.session.id)">
                  {{ entry.session.title }}
                </UiButton>
                <StatusLabel :status="shownStatus(entry.session)" :show-icon="false" />
              </template>
              <template v-else>{{ entry.event!.title }}</template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.timeline__tools {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* A long period scrolls inside the chart, so the page never grows wider. */
.timeline__viewport {
  min-width: 0;
  margin-top: var(--space-4);
  overflow-x: auto;
  overflow-y: hidden;
}

.timeline__viewport:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.timeline__chart {
  box-sizing: border-box;
  display: flex;
  align-items: stretch;
}

.timeline__day {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: var(--text-sm);
}

button.timeline__day {
  cursor: pointer;
}

button.timeline__day:hover {
  background: var(--bg-muted);
}

.timeline__day[aria-pressed="true"] {
  background: var(--accent-soft);
  color: var(--accent);
}

.timeline__stack {
  display: flex;
  flex-direction: column-reverse;
  align-items: center;
  gap: 2px;
  width: 100%;
  height: 128px;
  padding-top: var(--space-1);
}

.timeline__stack .timeline__segment {
  width: min(24px, 70%);
  min-height: 2px;
  border-radius: 2px;
}

/* The label of one day runs over its neighbours; it takes no width of its own. */
.timeline__date {
  display: grid;
  justify-content: center;
  width: 0;
  height: 24px;
  overflow: visible;
  line-height: 24px;
  white-space: nowrap;
}

.timeline__events {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-height: 20px;
  color: var(--fg-muted);
}

.timeline__segment--passed {
  background: var(--fg-muted);
}

.timeline__segment--partial {
  background: repeating-linear-gradient(135deg, var(--fg-muted) 0 2px, transparent 2px 4px);
}

.timeline__segment--failed {
  background: var(--danger);
}

.timeline__segment--unverified {
  border: 1px solid var(--fg-muted);
}

.timeline__segment--inProgress {
  border: 1px dashed var(--accent);
}

.timeline__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
  margin: var(--space-3) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.timeline__legend span {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.timeline__swatch {
  width: 12px;
  height: 12px;
  border-radius: 2px;
}

.timeline__list {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-3) 0;
}

.timeline__table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}

.timeline__table caption {
  padding-bottom: var(--space-1);
  font-weight: 600;
  text-align: start;
}

.timeline__table th,
.timeline__table td {
  padding: var(--space-1) var(--space-2);
  border-bottom: 1px solid var(--border-muted);
  text-align: start;
  vertical-align: top;
  overflow-wrap: anywhere;
}

.timeline__table th {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 600;
}

@media (max-width: 639px) {
  .timeline__table thead {
    display: none;
  }

  /* One compact card per row: time, project, and type on the first line, the content below. */
  .timeline__table tr {
    display: flex;
    flex-wrap: wrap;
    gap: 2px var(--space-2);
    padding: var(--space-2) 0;
    border-bottom: 1px solid var(--border-muted);
    color: var(--fg-muted);
    font-size: var(--text-sm);
  }

  .timeline__table td {
    padding: 0;
    border: 0;
  }

  .timeline__table td:last-child {
    flex-basis: 100%;
    color: var(--fg);
    font-size: var(--text-sm);
  }
}
</style>
