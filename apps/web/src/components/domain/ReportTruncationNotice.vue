<script setup lang="ts">
import type { WorkReport } from "@work-intelligence/core";
import UiFlash from "../ui/UiFlash.vue";
import { t } from "../../i18n";

defineProps<{ report: WorkReport }>();
</script>

<template>
  <UiFlash
    v-if="report.sessionTruncation?.currentPeriod"
    tone="attention"
    :title="t('reports.theSessionListIsPartial')"
    data-testid="report-session-truncation"
  >
    <span>{{ t("reports.thisPeriodExceedsTheReport") }}</span>
    <span>
      {{ t("reports.sessionDetailsShownOfTotal", { shown: report.sessions.length, total: report.totals.sessions }) }}
    </span>
    {{ t("reports.summariesTrendsProjectSharesAnd") }}
  </UiFlash>
</template>
