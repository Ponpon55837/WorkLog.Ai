<script setup lang="ts">
import type { ReportWorkRecordRow } from "../../utils/report-works";
import UiBoxRow from "../ui/UiBoxRow.vue";

/** Work records a report by work names on their own line, each opening its record. */
defineProps<{ records: readonly ReportWorkRecordRow[]; label: string }>();
const emit = defineEmits<{ open: [sessionId: string] }>();
</script>

<template>
  <div role="list" :aria-label="label">
    <div v-for="record in records" :key="record.sessionId" role="listitem" :data-source="record.sessionId">
      <UiBoxRow clickable :title="record.title" @select="emit('open', record.sessionId)">
        <template #leading
          ><component
            :is="record.visual.icon"
            :size="16"
            :class="`tone-${record.visual.tone}`"
            role="img"
            :aria-label="record.visual.label"
        /></template>
        <p class="report-record__about">{{ record.about }}</p>
      </UiBoxRow>
    </div>
  </div>
</template>

<style scoped>
.report-record__about {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.tone-success {
  color: var(--success);
}
.tone-danger {
  color: var(--danger);
}
.tone-attention {
  color: var(--attention);
}
.tone-accent {
  color: var(--accent);
}
</style>
