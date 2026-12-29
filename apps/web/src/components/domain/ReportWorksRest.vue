<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { reportStatusAsOf, reportUnlistedSources, type ReportWorksReading } from "@work-intelligence/core";
import { otherCount, otherRows } from "../../utils/report-works";
import UiDisclosure from "../ui/UiDisclosure.vue";
import ReportRecordList from "./ReportRecordList.vue";
import ReportSection from "./ReportSection.vue";
import { t } from "../../i18n";

/** What a report by work ends with: the sources no work cites, what nothing picked up, and what it was read from. */
const props = defineProps<{ reading: ReportWorksReading }>();
const emit = defineEmits<{ openSources: [sessionIds: string[], startId?: string] }>();
const words = computed(() => props.reading.t);
const facts = computed(() => props.reading.facts);
const others = computed(() => otherRows(props.reading));
const total = computed(() => otherCount(facts.value));
const unlisted = computed(() => reportUnlistedSources(props.reading));
/** With the later links not all read, the answer leaves the list empty, which is not the same as nothing left. */
const unhandledUnknown = computed(() => facts.value.works.some((work) => work.laterUnread));

function openOther(sessionId: string): void {
  emit(
    "openSources",
    facts.value.others.map((source) => source.sessionId),
    sessionId,
  );
}
</script>

<template>
  <div class="report-works-rest" data-testid="report-works-rest">
    <ReportSection v-if="total" :title="words.otherWork" :count="total" data-testid="report-others">
      <ReportRecordList v-if="others.first.length" :records="others.first" :label="words.otherWork" @open="openOther" />
      <UiDisclosure
        v-if="others.rest.length"
        :key="reading.summary.id"
        flat
        class="report-works-rest__more"
        :title="t('reports.workOthersRest')"
        :count="others.rest.length"
        data-testid="report-others-rest"
      >
        <ReportRecordList :records="others.rest" :label="t('reports.workOthersRest')" @open="openOther" />
      </UiDisclosure>
      <ul v-if="unlisted.length">
        <li v-for="counted in unlisted" :key="counted">{{ counted }}</li>
      </ul>
      <template v-if="facts.othersOmitted.length">
        <p class="report-works-rest__note">{{ t("reports.workOthersOmittedNext") }}</p>
        <p>
          <RouterLink :to="{ name: 'sessions' }">{{ t("reports.workOpenHistory") }}</RouterLink>
        </p>
      </template>
      <template v-if="facts.unreadable">
        <p class="report-works-rest__note">{{ t("reports.workUnreadableNext") }}</p>
        <p>
          <RouterLink :to="{ name: 'projects' }">{{ t("reports.workOpenProjects") }}</RouterLink>
        </p>
      </template>
    </ReportSection>
    <ReportSection
      v-if="facts.unhandled.length || unhandledUnknown"
      :title="words.left"
      :note="unhandledUnknown ? t('reports.workUnhandledUnknown') : words.leftRule"
      data-testid="report-unhandled"
    >
      <ul v-if="facts.unhandled.length">
        <li v-for="(item, index) in facts.unhandled" :key="index">
          {{ reading.line(item.text)
          }}<span class="report-works-rest__note">{{ words.aside(reading.line(item.sessionTitle)) }}</span>
        </li>
        <li v-if="facts.unhandledOmitted">{{ words.moreItems(facts.unhandledOmitted) }}</li>
      </ul>
      <p>
        <RouterLink :to="{ name: 'sessions', params: { tab: 'outstanding' } }">{{
          t("reports.workOpenOutstanding")
        }}</RouterLink>
      </p>
    </ReportSection>
    <p class="report-works-rest__note" data-testid="report-works-basis">
      {{ words.workRecords(facts.sourceCount) }} · {{ reportStatusAsOf(reading) }}
    </p>
  </div>
</template>

<style scoped>
.report-works-rest {
  display: grid;
  gap: var(--space-8);
  min-width: 0;
  overflow-wrap: anywhere;
}

.report-works-rest ul {
  margin: 0;
  padding-left: var(--space-4);
  line-height: 1.8;
}

.report-works-rest p {
  margin: 0;
}

.report-works-rest__more :deep(.ui-disclosure__title) {
  color: var(--fg-muted);
  font-weight: 400;
}

.report-works-rest__note {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
