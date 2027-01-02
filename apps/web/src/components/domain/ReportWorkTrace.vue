<script setup lang="ts">
import { computed } from "vue";
import type { ReportWork, ReportWorksReading } from "@work-intelligence/core";
import { laterRow } from "../../utils/report-works";
import ReportRecordList from "./ReportRecordList.vue";

/** What backs one work besides its sources: the branch and files it stopped at, and its records since the report. */
const props = defineProps<{ reading: ReportWorksReading; work: ReportWork }>();
const emit = defineEmits<{ openSources: [sessionIds: string[], startId?: string] }>();
const words = computed(() => props.reading.t);
const later = computed(() => props.work.later.map((record) => laterRow(props.reading, record)));

function openLater(sessionId: string): void {
  emit(
    "openSources",
    props.work.later.map((record) => record.sessionId),
    sessionId,
  );
}
</script>

<template>
  <div class="report-work-trace">
    <div v-if="work.branch || work.files?.length" data-testid="report-work-last-touched">
      <p class="report-work-trace__lead">{{ words.lastTouched }}</p>
      <ul>
        <li v-if="work.branch">
          <code>{{ work.branch }}</code>
        </li>
        <li v-for="file in work.files" :key="file">
          <code>{{ file }}</code>
        </li>
      </ul>
      <p v-if="work.fileCount && work.files && work.fileCount > work.files.length" class="report-work-trace__lead">
        {{ words.files(work.fileCount) }}
      </p>
    </div>
    <div v-if="later.length" data-testid="report-work-later">
      <p class="report-work-trace__lead">{{ words.since }}</p>
      <ReportRecordList :records="later" :label="words.since" @open="openLater" />
    </div>
  </div>
</template>

<style scoped>
.report-work-trace {
  display: grid;
  gap: var(--space-3);
  margin-top: var(--space-3);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.report-work-trace ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.report-work-trace__lead {
  margin: 0;
  color: var(--fg-muted);
}
</style>
