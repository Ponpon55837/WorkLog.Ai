<script setup lang="ts">
import type { WorkReport } from "@work-intelligence/core";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiStack from "../ui/UiStack.vue";
import { formatDate, formatRelative } from "../../utils/format";
import { insightKindLabels } from "../../utils/labels";
import ReportSection from "./ReportSection.vue";
import { t } from "../../i18n";

const { report } = defineProps<{ report: WorkReport }>();
const emit = defineEmits<{
  "open-report-session": [sessionId: string | undefined];
}>();
</script>

<template>
  <UiStack
    id="report-panel-risks"
    tag="section"
    class="report-chapter"
    role="tabpanel"
    aria-labelledby="report-tab-risks"
  >
    <p class="report-chapter__lead">{{ t("reports.risksAreListedNotJudged") }}</p>
    <ReportSection :title="t('reports.dataRisks')" :count="report.risks.length">
      <p v-if="report.risks.length === 0" class="report-chapter__muted">{{ t("reports.noDataRisksDetected") }}</p>
      <div v-else role="list" :aria-label="t('reports.reportRisksList')">
        <div v-for="insight in report.risks" :key="insight.label + insight.detail" role="listitem">
          <UiBoxRow
            clickable
            :title="insight.label"
            :meta="t('reports.sourceSessionCount', { length: insight.sourceSessionIds.length })"
            @select="emit('open-report-session', insight.sourceSessionIds[0])"
          >
            <template #labels
              ><UiLabel tone="attention">{{ insightKindLabels[insight.kind] }}</UiLabel></template
            >
            <p class="reports__row-detail">{{ insight.detail }}</p>
          </UiBoxRow>
        </div>
      </div>
    </ReportSection>
    <ReportSection
      :title="t('reports.decisionsAwaitingYou')"
      :count="report.agentAutonomousDecisions.pending"
      data-testid="report-agent-autonomous-decisions"
    >
      <UiFlash
        v-if="report.agentAutonomousDecisions.pending > report.agentAutonomousDecisions.pendingItems.length"
        tone="attention"
      >
        {{
          t("reports.showingTheLatestOfAwaiting", {
            length: report.agentAutonomousDecisions.pendingItems.length,
            pending: report.agentAutonomousDecisions.pending,
          })
        }}
      </UiFlash>
      <p v-if="report.agentAutonomousDecisions.total === 0" class="report-chapter__muted">
        {{ t("reports.noAgentAutonomousDecisionsIn") }} {{ t("reports.onlyDecisionsWhoseSourceIs") }}
      </p>
      <p v-else-if="report.agentAutonomousDecisions.pendingItems.length === 0" class="report-chapter__muted">
        {{ t("reports.allAutonomousDecisionsThisPeriod") }}
        {{ t("reports.decisions0AwaitingConfirmation", { total: report.agentAutonomousDecisions.total }) }}
      </p>
      <div v-else role="list" :aria-label="t('reports.agentAutonomousDecisionsToConfirm')">
        <div v-for="decision in report.agentAutonomousDecisions.pendingItems" :key="decision.id" role="listitem">
          <UiBoxRow clickable :title="decision.text" @select="emit('open-report-session', decision.sessionId)">
            <template #labels
              ><UiLabel tone="attention">{{ t("common.unconfirmed") }}</UiLabel></template
            >
            <template #meta>{{ t("reports.openSourceSession", { sessionTitle: decision.sessionTitle }) }}</template>
          </UiBoxRow>
        </div>
      </div>
    </ReportSection>
    <ReportSection :title="t('reports.decisionsAndClosingEvents')" :count="report.decisions.length">
      <p v-if="report.decisions.length === 0" class="report-chapter__muted">
        {{ t("reports.noDecisionEventsInThis") }} {{ t("reports.sourcesAreKeptHereOnce") }}
      </p>
      <div v-else role="list" :aria-label="t('reports.reportDecisionsList')">
        <div v-for="(decision, index) in report.decisions" :key="index" role="listitem">
          <UiBoxRow clickable :title="decision.summary" @select="emit('open-report-session', decision.sessionId)">
            <template #meta
              >{{ decision.sessionTitle }} ·
              <time :title="formatDate(decision.occurredAt)">{{ formatRelative(decision.occurredAt) }}</time></template
            >
          </UiBoxRow>
        </div>
      </div>
    </ReportSection>
  </UiStack>
</template>

<style scoped>
.report-chapter {
  gap: var(--space-6);
}

.report-chapter__lead,
.report-chapter__muted,
.reports__row-detail {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
