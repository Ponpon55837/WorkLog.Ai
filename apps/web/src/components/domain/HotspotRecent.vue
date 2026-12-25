<script setup lang="ts">
import type { Hotspot } from "@work-intelligence/core";
import { formatRelative } from "../../utils/format";
import { verificationStatus } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

/** The latest Sessions that changed it, and the way to all of them when it is one file. */
defineProps<{ item: Hotspot; showAllSessions: boolean }>();
const emit = defineEmits<{ "open-session": [sessionId: string]; "all-sessions": [item: Hotspot] }>();
</script>

<template>
  <section class="hotspot-recent" data-testid="hotspot-recent">
    <h3>{{ t("graph.lastSessions", { length: item.recentSessions.length }) }}</h3>
    <ul>
      <li v-for="session in item.recentSessions" :key="session.id">
        <UiButton variant="link" @click="emit('open-session', session.id)">{{ session.title }}</UiButton>
        <StatusLabel :status="verificationStatus[session.verificationStatus]" :show-icon="false" />
        <time :datetime="session.completedAt">{{ formatRelative(session.completedAt) }}</time>
      </li>
    </ul>
    <UiButton v-if="showAllSessions" size="sm" data-testid="hotspot-all-sessions" @click="emit('all-sessions', item)">{{
      t("graph.viewHotspotWorkRecords")
    }}</UiButton>
  </section>
</template>

<style scoped>
.hotspot-recent {
  display: grid;
  justify-items: start;
  gap: var(--space-2);
  overflow-wrap: anywhere;
}

.hotspot-recent h3 {
  font-size: var(--text-md);
}

.hotspot-recent ul {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.hotspot-recent li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
}

.hotspot-recent time {
  color: var(--fg-muted);
}
</style>
