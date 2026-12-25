<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed } from "vue";
import { useReportPresentationStore } from "../../stores/report-presentation";
import { noticesByReason, sourceReasonKeys } from "../../utils/report-sources";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import { t } from "../../i18n";

/** What changed about the cited Sessions since the shown synthesis was written. */
const emit = defineEmits<{ openSources: [sessionIds: string[]] }>();
const { data } = storeToRefs(useReportPresentationStore());
const notices = computed(() => noticesByReason(data.value?.sources ?? []));
</script>

<template>
  <UiFlash v-for="notice in notices" :key="notice.reason" tone="attention" data-testid="report-source-notice">
    {{ t(sourceReasonKeys[notice.reason], { count: notice.sessionIds.length }) }}
    <template v-if="notice.reason === 'unknown'">{{ t("presentation.unmarkedUnknown") }}</template>
    <template v-if="notice.reason !== 'missing'" #actions>
      <UiButton size="sm" @click="emit('openSources', notice.sessionIds)">{{ t("presentation.openSources") }}</UiButton>
    </template>
  </UiFlash>
</template>
