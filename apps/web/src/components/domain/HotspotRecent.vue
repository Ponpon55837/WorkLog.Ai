<script setup lang="ts">
import type { Hotspot } from "@work-intelligence/core";
import { formatDate, formatMonthDay } from "../../utils/format";
import { shownVerificationStatus } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import ChangeMark from "./ChangeMark.vue";
import { t } from "../../i18n";

/** The latest Sessions that changed it, and the way to all of them when it is one file. */
defineProps<{ item: Hotspot; showAllSessions: boolean }>();
const emit = defineEmits<{ "open-session": [sessionId: string]; "all-sessions": [item: Hotspot] }>();
</script>

<template>
  <section class="hotspot-recent" data-testid="hotspot-recent">
    <h3>{{ t("graph.lastFive") }}</h3>
    <ul>
      <li v-for="session in item.recentSessions" :key="session.id">
        <component
          :is="shownVerificationStatus[session.verificationStatus].icon"
          :size="16"
          :class="`hotspot-recent__tone--${shownVerificationStatus[session.verificationStatus].tone}`"
          aria-hidden="true"
        />
        <span class="hotspot-recent__body">
          <UiButton variant="link" @click="emit('open-session', session.id)">{{ session.title }}</UiButton>
          <span class="hotspot-recent__meta"
            ><ChangeMark v-if="session.change" class="hotspot-recent__mark" :status="session.change" />
            {{ shownVerificationStatus[session.verificationStatus].label }}</span
          >
        </span>
        <time class="hotspot-recent__meta" :datetime="session.completedAt" :title="formatDate(session.completedAt)">{{
          formatMonthDay(session.completedAt)
        }}</time>
      </li>
    </ul>
    <UiButton v-if="showAllSessions" size="sm" data-testid="hotspot-all-sessions" @click="emit('all-sessions', item)">{{
      t("graph.viewHotspotWorkRecords", { count: item.sessionCount })
    }}</UiButton>
  </section>
</template>

<style scoped>
.hotspot-recent {
  margin-top: var(--space-6);
  max-width: 640px;
  display: grid;
  justify-items: start;
  gap: var(--space-2);
  overflow-wrap: anywhere;
}

.hotspot-recent h3 {
  font-weight: 600;
  font-size: var(--text-lg);
}

.hotspot-recent ul {
  display: grid;
  gap: var(--space-2);
  justify-self: stretch;
  margin: 0;
  padding: 0;
  list-style: none;
}

.hotspot-recent li {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  gap: var(--space-3);
  align-items: start;
}

.hotspot-recent__body {
  display: grid;
  justify-items: start;
}

/* A title reads as a heading of its row, not as a link in running text. */
.hotspot-recent__body :deep(.ui-button--link) {
  color: var(--fg);
  text-align: left;
}

.hotspot-recent__meta {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.hotspot-recent__mark {
  margin-inline-end: var(--space-1);
}

.hotspot-recent__tone--success {
  color: var(--fg);
}
.hotspot-recent__tone--attention {
  color: var(--attention);
}
.hotspot-recent__tone--danger {
  color: var(--danger);
}
</style>
