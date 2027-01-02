<script setup lang="ts">
import { computed } from "vue";
import type { Hotspot } from "@work-intelligence/core";
import { PhFile, PhXCircle } from "@phosphor-icons/vue";
import { hotspotKey } from "../../utils/hotspots";
import UiMeter from "../ui/UiMeter.vue";
import ChangeMark from "./ChangeMark.vue";
import GraphRow from "./GraphRow.vue";
import { t } from "../../i18n";

const props = defineProps<{ items: readonly Hotspot[]; selectedKey: string; label: string; hasSkipped: boolean }>();
const emit = defineEmits<{ select: [item: Hotspot, event: MouseEvent] }>();

function failuresOf({ failedCount, sessionCount }: Hotspot): string {
  if (failedCount > 0) return t("graph.failedRuns", { count: failedCount });
  return props.hasSkipped ? t("graph.changedFailuresUnknown", { total: sessionCount }) : t("graph.noFailures");
}

const maxCount = computed(() => Math.max(1, ...props.items.map((item) => item.sessionCount)));
</script>

<template>
  <ol class="hotspots" :aria-label="label">
    <li v-for="item in items" :key="hotspotKey(item)" data-testid="hotspot">
      <GraphRow :selected="hotspotKey(item) === selectedKey" @select="emit('select', item, $event)">
        <template #icon>
          <component
            :is="item.failedCount > 0 ? PhXCircle : PhFile"
            :size="18"
            class="hotspots__icon"
            role="img"
            :aria-label="failuresOf(item)"
          />
        </template>
        <template #title>
          <ChangeMark
            v-if="item.recentSessions[0]?.change"
            class="hotspots__mark"
            :status="item.recentSessions[0].change"
          />
          <code class="hotspots__path">{{ item.path }}</code>
        </template>
        <template #meta>
          <span>{{ item.projectName }}</span>
          <span v-if="item.failedCount > 0"> · </span>
          <span v-if="item.failedCount > 0">{{ t("graph.failedRuns", { count: item.failedCount }) }}</span>
        </template>
        <UiMeter
          class="hotspots__bar"
          size="sm"
          :max="maxCount"
          :segments="[
            {
              value: item.sessionCount,
              tone: 'neutral',
              label: t('graph.sessions', { sessionCount: item.sessionCount }),
            },
          ]"
        />
        <template #side>{{ t("graph.changeCount", { count: item.sessionCount }) }}</template>
      </GraphRow>
    </li>
  </ol>
</template>

<style scoped>
.hotspots {
  margin: 0;
  padding: 0;
  list-style: none;
}

.hotspots__mark {
  margin-inline-end: var(--space-2);
}

.hotspots__path {
  font-size: var(--text-sm);
}

.hotspots__bar {
  display: block;
  margin-top: var(--space-1);
}

.hotspots__icon {
  color: var(--fg-muted);
}
</style>
