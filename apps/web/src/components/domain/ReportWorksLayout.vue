<script setup lang="ts">
import type { ReportWorksReading } from "@work-intelligence/core";
import ReportWorksRest from "./ReportWorksRest.vue";
import ReportWorksTop from "./ReportWorksTop.vue";

/** Puts a report by work between its opening and its end; the sections of any other report pass through untouched. */
defineProps<{ reading: ReportWorksReading | null }>();
const emit = defineEmits<{ openSources: [sessionIds: string[], startId?: string] }>();
defineSlots<{ default(): unknown }>();
</script>

<template>
  <template v-if="reading">
    <ReportWorksTop :reading="reading" @open-sources="(ids, startId) => emit('openSources', ids, startId)" />
    <slot />
    <ReportWorksRest :reading="reading" @open-sources="(ids, startId) => emit('openSources', ids, startId)" />
  </template>
  <slot v-else />
</template>
