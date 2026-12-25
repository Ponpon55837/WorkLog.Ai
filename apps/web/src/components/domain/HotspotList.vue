<script setup lang="ts">
import { computed } from "vue";
import type { Hotspot } from "@work-intelligence/core";
import { PhFile, PhXCircle } from "@phosphor-icons/vue";
import { hotspotKey } from "../../utils/hotspots";
import { hotspotRiskVisual } from "../../utils/status";
import UiMeter from "../ui/UiMeter.vue";
import GraphRow from "./GraphRow.vue";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{ items: readonly Hotspot[]; selectedKey: string; showProject?: boolean; label: string }>(),
  { showProject: false },
);
const emit = defineEmits<{ select: [item: Hotspot, event: MouseEvent] }>();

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
            :class="`hotspots__tone--${hotspotRiskVisual(item).tone}`"
            role="img"
            :aria-label="hotspotRiskVisual(item).label"
          />
        </template>
        <template #title
          ><code class="hotspots__path">{{ item.path }}</code></template
        >
        <template #meta>
          <span v-if="showProject">{{ item.projectName }}</span>
          <span v-if="showProject && item.failedCount > 0"> · </span>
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

.hotspots__path {
  font-size: var(--text-sm);
}

.hotspots__bar {
  display: block;
  margin-top: var(--space-1);
}

.hotspots__tone--danger {
  color: var(--danger);
}
.hotspots__tone--attention {
  color: var(--attention);
}
</style>
