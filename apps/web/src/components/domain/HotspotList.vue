<script setup lang="ts">
import { computed } from "vue";
import type { Hotspot } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { hotspotFailureText, hotspotKey } from "../../utils/hotspots";
import { hotspotRiskVisual } from "../../utils/status";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiMeter from "../ui/UiMeter.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{ items: readonly Hotspot[]; selectedKey: string; showProject?: boolean; label: string }>(),
  { showProject: false },
);
const emit = defineEmits<{ select: [item: Hotspot] }>();

const maxCount = computed(() => Math.max(1, ...props.items.map((item) => item.sessionCount)));
</script>

<template>
  <ol class="hotspots" :aria-label="label">
    <li v-for="item in items" :key="hotspotKey(item)" data-testid="hotspot">
      <UiBoxRow clickable :selected="hotspotKey(item) === selectedKey" @select="emit('select', item)">
        <template #title
          ><code class="hotspots__path">{{ item.path }}</code></template
        >
        <template #labels><StatusLabel :status="hotspotRiskVisual(item)" /></template>
        <UiMeter
          class="hotspots__bar"
          size="sm"
          :max="maxCount"
          :segments="[
            {
              value: item.sessionCount,
              tone: hotspotRiskVisual(item).tone,
              label: t('graph.sessions', { sessionCount: item.sessionCount }),
            },
          ]"
        />
        <p class="hotspots__meta">
          <span v-if="showProject">{{ item.projectName }} · </span>
          <strong>{{ t("graph.sessions", { sessionCount: item.sessionCount }) }}</strong>
          {{ t("graph.lastModified", { value: hotspotFailureText(item) }) }}
          <time :datetime="item.lastChangedAt" :title="formatDate(item.lastChangedAt)">{{
            formatRelative(item.lastChangedAt)
          }}</time>
        </p>
      </UiBoxRow>
    </li>
  </ol>
</template>

<style scoped>
.hotspots {
  margin: 0;
  padding: 0;
  list-style: none;
}

.hotspots li + li {
  border-top: 1px solid var(--border-muted);
}

.hotspots__path {
  font-size: var(--text-sm);
}

.hotspots__bar {
  margin-top: var(--space-1);
}

.hotspots__meta {
  margin: var(--space-1) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.hotspots__meta strong {
  color: var(--fg);
}
</style>
