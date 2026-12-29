<script setup lang="ts">
import { computed } from "vue";
import {
  reportWorkDecisions,
  reportWorkLeftovers,
  type ReportWorkEntry,
  type ReportWorksReading,
} from "@work-intelligence/core";
import UiLabel from "../ui/UiLabel.vue";
import { t } from "../../i18n";

/** What stands under the text of one work: the decisions it accounts for, what nothing checked and what is left to do. */
const props = defineProps<{ reading: ReportWorksReading; entry: ReportWorkEntry }>();
const decisions = computed(() => reportWorkDecisions(props.reading, props.entry.block));
const leftovers = computed(() => reportWorkLeftovers(props.reading, props.entry.work));
const omitted = computed(() => leftovers.value.some((leftover) => leftover.omitted > 0));
</script>

<template>
  <div v-if="decisions.length || leftovers.length" class="report-work-notes">
    <ul v-if="decisions.length" class="report-work-notes__list">
      <li v-for="decision in decisions" :key="decision.ordinal">
        <strong>{{ reading.line(decision.title) }}</strong>{{ reading.t.colon }}{{ reading.line(decision.detail) }}
        <UiLabel v-if="decision.edited" tone="attention">{{ t("presentation.edited") }}</UiLabel>
      </li>
    </ul>
    <p v-for="{ kind, lead, text } in leftovers" :key="kind" :data-testid="`report-work-${kind}`">
      <span class="report-work-notes__lead">{{ lead }}</span>{{ text }}
    </p>
    <p v-if="omitted" class="report-work-notes__lead">{{ t("reports.workOmittedNext") }}</p>
  </div>
</template>

<style scoped>
.report-work-notes {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-2);
  line-height: 1.7;
}

.report-work-notes p {
  margin: 0;
}

.report-work-notes__list {
  margin: 0;
  padding-left: var(--space-4);
}

.report-work-notes__lead {
  color: var(--fg-muted);
}
</style>
