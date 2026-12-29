<script setup lang="ts">
import { computed } from "vue";
import {
  reportLaterRecords,
  reportTopDecisions,
  reportTopWorks,
  reportWorkStands,
  type ReportWorksReading,
} from "@work-intelligence/core";
import { laterRow, unlistedLaterCount } from "../../utils/report-works";
import UiFlash from "../ui/UiFlash.vue";
import ReportRecordList from "./ReportRecordList.vue";
import ReportSection from "./ReportSection.vue";
import ReportWorkState from "./ReportWorkState.vue";
import { t } from "../../i18n";

/** What a report by work opens with: where its works stand, its first decisions and what came after it. */
const props = defineProps<{ reading: ReportWorksReading }>();
const emit = defineEmits<{ openSources: [sessionIds: string[], startId?: string] }>();
const words = computed(() => props.reading.t);
const works = computed(() => reportTopWorks(props.reading));
const moreWorks = computed(() => props.reading.works.length - works.value.length);
const decisions = computed(() => reportTopDecisions(props.reading));
const moreDecisions = computed(() => props.reading.decisions.length - decisions.value.length);
const later = computed(() => reportLaterRecords(props.reading));
const laterRows = computed(() => later.value.first.map((record) => laterRow(props.reading, record)));
const unlisted = computed(() => unlistedLaterCount(props.reading.facts));
const linksUnread = computed(() => props.reading.works.some(({ work }) => work.laterUnread));

function openLater(sessionId: string): void {
  emit(
    "openSources",
    later.value.first.map((record) => record.sessionId),
    sessionId,
  );
}
</script>

<template>
  <div class="report-works-top" data-testid="report-works-top">
    <div v-if="works.length">
      <table class="report-works-top__table">
        <thead>
          <tr>
            <th scope="col">{{ words.did }}</th>
            <th scope="col">{{ words.stands }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ block, work } in works" :key="block.ordinal">
            <th scope="row">{{ reading.line(block.title) }}</th>
            <td><ReportWorkState :work="work" :text="reportWorkStands(reading, work)" /></td>
          </tr>
        </tbody>
      </table>
      <p v-if="moreWorks" class="report-works-top__note">{{ words.more(moreWorks) }}</p>
    </div>
    <UiFlash v-if="linksUnread" tone="attention" data-testid="report-later-unread">
      {{ t("reports.workLaterUnreadNext") }}
    </UiFlash>
    <ReportSection v-if="decisions.length" :title="words.decisions" data-testid="report-top-decisions">
      <ul class="report-works-top__list">
        <li v-for="decision in decisions" :key="decision.ordinal">{{ reading.line(decision.title) }}</li>
        <li v-if="moreDecisions">{{ words.more(moreDecisions) }}</li>
      </ul>
    </ReportSection>
    <UiFlash v-if="reading.facts.laterUnknown" tone="attention" data-testid="report-later-unknown">
      {{ words.unknownSince }} {{ t("reports.workLaterUnknownNext") }}
    </UiFlash>
    <ReportSection v-else-if="laterRows.length" :title="words.since" data-testid="report-later">
      <ReportRecordList :records="laterRows" :label="words.since" @open="openLater" />
      <p v-if="later.more" class="report-works-top__note">
        {{ words.moreItems(later.more) }}{{ words.clauses }}{{ t("reports.workLaterMoreNext") }}
        <template v-if="unlisted">{{ t("reports.workLaterUnlisted", { count: unlisted }) }}</template>
      </p>
    </ReportSection>
  </div>
</template>

<style scoped>
.report-works-top {
  display: grid;
  gap: var(--space-6);
  min-width: 0;
}

.report-works-top__table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: var(--text-md);
}

.report-works-top__table th,
.report-works-top__table td {
  padding: var(--space-2) var(--space-3) var(--space-2) 0;
  border-bottom: 1px solid var(--border-muted);
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}

.report-works-top__table thead th {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.report-works-top__table tbody th {
  font-weight: 500;
}

.report-works-top__note {
  margin: var(--space-2) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.report-works-top__list {
  margin: 0;
  padding-left: var(--space-4);
  line-height: 1.8;
  overflow-wrap: anywhere;
}
</style>
