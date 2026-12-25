<script setup lang="ts">
import { computed } from "vue";
import { knowledgeEventLabels, type TimelineDayGroup } from "../../utils/timeline-entries";
import { verificationStatus } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiCounter from "../ui/UiCounter.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

/** The day of the chosen record: its Sessions, which open whole, and what changed in Knowledge. */
const props = defineProps<{ group: TimelineDayGroup; selectedKey: string }>();
const emit = defineEmits<{ "open-session": [sessionId: string] }>();

const sessions = computed(() => props.group.entries.filter((entry) => entry.session));
const events = computed(() => props.group.entries.filter((entry) => entry.event));
</script>

<template>
  <div class="timeline-day" data-testid="timeline-detail">
    <h2 class="timeline-day__title">{{ group.day }}</h2>
    <section v-if="sessions.length > 0">
      <h3>{{ t("graph.daySessions") }} <UiCounter :count="sessions.length" /></h3>
      <ul>
        <li v-for="entry in sessions" :key="entry.key" :aria-current="entry.key === selectedKey || undefined">
          <UiButton variant="link" @click="emit('open-session', entry.session!.id)">{{
            entry.session!.title
          }}</UiButton>
          <StatusLabel :status="verificationStatus[entry.session!.verificationStatus]" :show-icon="false" />
          <span class="timeline-day__meta">{{ entry.projectName }}</span>
        </li>
      </ul>
    </section>
    <section v-if="events.length > 0">
      <h3>{{ t("graph.dayKnowledge") }} <UiCounter :count="events.length" /></h3>
      <ul>
        <li v-for="entry in events" :key="entry.key" :aria-current="entry.key === selectedKey || undefined">
          <span class="timeline-day__meta">{{ knowledgeEventLabels[entry.event!.kind] }}</span>
          <span>{{ entry.event!.title }}</span>
          <span class="timeline-day__meta">{{ entry.projectName }}</span>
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

.timeline-day__title {
  font-size: var(--text-lg);
}

.timeline-day h3 {
  font-size: var(--text-md);
}

.timeline-day ul {
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.timeline-day li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius);
  font-size: var(--text-sm);
}

.timeline-day li[aria-current="true"] {
  background: var(--accent-soft);
}

.timeline-day__meta {
  color: var(--fg-muted);
}
</style>
