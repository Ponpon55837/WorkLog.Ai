<script setup lang="ts">
import { computed } from "vue";
import { formatClock, formatDate } from "../../utils/format";
import type { TimelineSession } from "@work-intelligence/core";
import { shownVerificationStatus } from "../../utils/status";
import { knowledgeEventIcons, knowledgeEventLabels, type TimelineDayGroup } from "../../utils/timeline-entries";
import UiButton from "../ui/UiButton.vue";
import { t } from "../../i18n";

/** The day of the chosen record: its Sessions, which open whole, and what changed in Knowledge. */
const props = defineProps<{ group: TimelineDayGroup; selectedKey: string }>();
const emit = defineEmits<{ "open-session": [sessionId: string] }>();

const sessions = computed(() => props.group.entries.filter((entry) => entry.session));
const events = computed(() => props.group.entries.filter((entry) => entry.event));

function shownStatus(session: TimelineSession) {
  return shownVerificationStatus[session.partiallyVerified ? "partial" : session.verificationStatus];
}
</script>

<template>
  <div class="timeline-day" data-testid="timeline-detail">
    <section v-if="sessions.length > 0">
      <h3>{{ group.day }}</h3>
      <ul>
        <li v-for="entry in sessions" :key="entry.key" :aria-current="entry.key === selectedKey || undefined">
          <component
            :is="shownStatus(entry.session!).icon"
            :size="16"
            :class="`timeline-day__tone--${shownStatus(entry.session!).tone}`"
            role="img"
            :aria-label="shownStatus(entry.session!).label"
          />
          <span class="timeline-day__body">
            <UiButton variant="link" @click="emit('open-session', entry.session!.id)">{{
              entry.session!.title
            }}</UiButton>
            <span class="timeline-day__meta">{{ entry.projectName }}</span>
          </span>
          <time class="timeline-day__meta" :datetime="entry.at" :title="formatDate(entry.at)">{{
            formatClock(entry.at)
          }}</time>
        </li>
      </ul>
    </section>
    <section v-if="events.length > 0">
      <h3>{{ t("graph.dayKnowledge") }}</h3>
      <ul>
        <li v-for="entry in events" :key="entry.key" :aria-current="entry.key === selectedKey || undefined">
          <component
            :is="knowledgeEventIcons[entry.event!.kind]"
            :size="16"
            class="timeline-day__meta"
            aria-hidden="true"
          />
          <span class="timeline-day__body">
            <span>{{ entry.event!.title }}</span>
            <span class="timeline-day__meta"
              >{{ knowledgeEventLabels[entry.event!.kind] }} · {{ entry.projectName }}</span
            >
          </span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.timeline-day {
  display: grid;
  gap: var(--space-4);
  overflow-wrap: anywhere;
}

.timeline-day h3 {
  font-weight: 600;
  font-size: var(--text-lg);
}

.timeline-day ul {
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.timeline-day li {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  gap: var(--space-3);
  align-items: start;
  padding: var(--space-2);
  border-radius: var(--radius);
}

.timeline-day__body {
  display: grid;
  justify-items: start;
}

/* A title reads as a heading of its row, not as a link in running text. */
.timeline-day__body :deep(.ui-button--link) {
  color: var(--fg);
  text-align: left;
}

.timeline-day__meta {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.timeline-day__tone--success {
  color: var(--fg);
}
.timeline-day__tone--attention {
  color: var(--attention);
}
.timeline-day__tone--danger {
  color: var(--danger);
}
.timeline-day__tone--neutral {
  color: var(--fg-muted);
}
</style>
