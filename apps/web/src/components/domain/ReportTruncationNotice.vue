<script setup lang="ts">
import type { WorkReport } from "@work-intelligence/core";
import UiFlash from "../ui/UiFlash.vue";
import { t } from "../../i18n";

defineProps<{ report: WorkReport }>();
</script>

<template>
  <UiFlash
    v-if="report.sessionTruncation?.currentPeriod || report.sessionTruncation?.previousPeriod"
    tone="attention"
    :title="t('reports.theReportCoversOnlyPart')"
    data-testid="report-session-truncation"
  >
    <span v-if="report.sessionTruncation?.currentPeriod">{{ t("reports.thisPeriodExceedsTheReport") }}</span>
    <span v-if="report.sessionTruncation?.previousPeriod">{{ t("reports.theComparisonPeriodExceedsThe") }}</span>
    <span v-if="report.sessionTruncation?.currentPeriod">
      {{ t("reports.sessionDetailsShownOfTotal", { shown: report.sessions.length, total: report.totals.sessions }) }}
    </span>
    {{ t("reports.summariesTrendsProjectSharesAnd") }}
  </UiFlash>
</template>
