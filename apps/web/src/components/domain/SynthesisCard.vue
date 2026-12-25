<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed } from "vue";
import { PhClockCounterClockwise, PhArrowCounterClockwise, PhSparkle, PhTrash } from "@phosphor-icons/vue";
import type { WorkReportPeriod, ReportSummary } from "@work-intelligence/core";
import { useActiveRequestWatch } from "../../composables/useActiveRequestWatch";
import { useToast } from "../../composables/useToast";
import { reportSynthesisInstruction, useReportsStore } from "../../stores/reports";
import { useSessionsStore } from "../../stores/sessions";
import { formatDate, formatRelative } from "../../utils/format";
import { requestStatus } from "../../utils/status";
import { viewerTimeZone } from "../../utils/time-zone";
import UiBox from "../ui/UiBox.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import VirtualList from "../VirtualList.vue";
import AgentHandoffNotice from "./AgentHandoffNotice.vue";
import StatusLabel from "./StatusLabel.vue";
import SynthesisPresentation from "./SynthesisPresentation.vue";
import { t } from "../../i18n";

/** Numbers shown elsewhere on the page never come from the Agent-written synthesis. */
const reportsStore = useReportsStore();
const {
  report,
  reportPeriod,
  reportDate,
  reportRange,
  reportProjectId,
  reportSynthesisRequest: request,
  reportSynthesisSummary: summary,
  reportSynthesisOtherZoneSummary: otherZoneSummary,
  reportSynthesisForeignZone: foreignZone,
  reportSynthesisCalendarKey: calendarKey,
  reportSynthesisHistory: history,
  reportSynthesisLoaded,
  reportSynthesisLoading,
  reportSynthesisCreating,
  reportSynthesisRetrying,
  reportSynthesisCancelling,
  reportSynthesisError,
  reportSynthesisIsActive: isActive,
  reportSynthesisCanRetry: canRetry,
} = storeToRefs(reportsStore);
const {
  refreshReportSynthesis,
  selectReportSynthesisVersion,
  createReportSynthesisRequest,
  retryReportSynthesisRequest,
  cancelReportSynthesisRequest,
  deleteReportSynthesisVersion,
} = reportsStore;
const sessionsStore = useSessionsStore();
const { openSessionDetail } = sessionsStore;
const { showToast } = useToast();

useActiveRequestWatch({
  requests: () => (request.value ? [request.value] : []),
  check: refreshReportSynthesis,
  scope: () =>
    `${reportPeriod.value}|${reportDate.value}|${reportRange.value.from}|${reportRange.value.to}|${reportProjectId.value}`,
  onSettled: (_request, status) => {
    if (status === "completed") {
      showToast(t("reports.theAgentFinishedTheAi"), "success");
    } else if (status === "failed") {
      showToast(t("reports.theAiReportSynthesisDid"), "danger");
    }
  },
});

const grainHints: Record<WorkReportPeriod, string> = {
  day: t("reports.dailyReportGroupedByTask"),
  week: t("reports.weeklyReportGroupedByFeature"),
  month: t("reports.monthlyReportGroupedByProject"),
  quarter: t("reports.quarterlyReportGroupedByInitiative"),
  year: t("reports.annualReportGroupedByMajor"),
  custom: t("reports.customRangeGroupedByWork"),
};

/** Nothing requested and nothing saved: one line and one button instead of a card. */
const showBanner = computed(
  () =>
    reportSynthesisLoaded.value && !reportSynthesisError.value && !summary.value && !isActive.value && !canRetry.value,
);

const pendingMessage = computed(() => {
  const status = request.value?.status;
  if (status === "pending") {
    return t("reports.pasteTheInstructionBelowInto");
  }
  if (status === "processing") {
    return t("reports.theAgentHasStartedThe");
  }
  if (status === "failed" || status === "cancelled") {
    return t("reports.thisCleanupDidNotFinish");
  }
  return t("reports.thisReportHasNoAi");
});

function openSources(sessionIds: string[]): void {
  void openSessionDetail(sessionIds[0], { origin: { kind: "list", ids: sessionIds } });
}

/** A version of the viewer's group needs no zone; another calendar's version is named by its label. */
function versionMeta(version: ReportSummary): string {
  const zone =
    version.calendarKey === undefined
      ? ` · ${t("reports.timeZoneNotRecorded")}`
      : version.calendarKey === calendarKey.value
        ? ""
        : ` · ${version.timeZone ?? ""}`;
  return `${formatRelative(version.createdAt)} · ${version.generatedByAgent}${zone}${version.isCurrent ? t("reports.currentVersion") : ""}`;
}
</script>

<template>
  <div v-if="showBanner" class="synthesis__pending synthesis__banner" data-testid="report-synthesis">
    <PhSparkle :size="18" aria-hidden="true" />
    <p>{{ pendingMessage }}</p>
    <p v-if="otherZoneSummary" class="synthesis__note" data-testid="report-synthesis-other-zone">
      {{ t("reports.synthesisOfOtherZone", { zone: otherZoneSummary.timeZone, viewerZone: viewerTimeZone() }) }}
      <UiButton size="sm" @click="selectReportSynthesisVersion(otherZoneSummary)">{{
        t("reports.showSynthesisOfOtherZone", { zone: otherZoneSummary.timeZone })
      }}</UiButton>
    </p>
    <UiButton
      variant="primary"
      :icon="PhSparkle"
      :loading="reportSynthesisCreating"
      :disabled="!report || reportSynthesisLoading"
      @click="createReportSynthesisRequest"
    >
      {{ t("reports.askAgentToSynthesizeThis") }}
    </UiButton>
  </div>
  <UiBox v-else data-testid="report-synthesis">
    <template #header>
      <UiBoxTitle :icon="PhSparkle" :title="summary?.title ?? t('reports.aiReportSynthesis')">
        <StatusLabel v-if="request" :status="requestStatus[request.status]" />
      </UiBoxTitle>
    </template>

    <div class="synthesis">
      <UiFlash v-if="reportSynthesisError" tone="danger">{{ reportSynthesisError }}</UiFlash>
      <UiSkeleton
        v-if="!reportSynthesisLoaded && !reportSynthesisError"
        variant="text"
        :count="3"
        :label="t('reports.loadingSynthesis')"
      />

      <AgentHandoffNotice
        v-if="reportSynthesisLoaded && !reportSynthesisError && (!summary || isActive || canRetry)"
        :message="pendingMessage"
        :command="isActive ? reportSynthesisInstruction() : undefined"
        :success-message="t('reports.naturalLanguageSynthesisInstructionCopied')"
        :cancel-label="isActive ? t('reports.cancelThisCleanup') : undefined"
        :cancel-loading="reportSynthesisCancelling"
        @cancel="cancelReportSynthesisRequest"
      >
        <p v-if="request?.failureReason" class="synthesis__failure">{{ request.failureReason }}</p>
        <p v-if="summary && isActive" class="synthesis__note">{{ t("reports.thePreviousSynthesisIsKept") }}</p>
        <template #actions>
          <UiButton
            v-if="canRetry"
            variant="primary"
            :icon="PhArrowCounterClockwise"
            :loading="reportSynthesisRetrying"
            :disabled="reportSynthesisLoading || !reportSynthesisLoaded || !!reportSynthesisError"
            @click="retryReportSynthesisRequest"
            >{{ t("reports.retryThisCleanup") }}</UiButton
          >
          <UiButton
            v-else-if="!isActive"
            variant="primary"
            :icon="PhSparkle"
            :loading="reportSynthesisCreating"
            :disabled="!report || reportSynthesisLoading || !reportSynthesisLoaded || !!reportSynthesisError"
            @click="createReportSynthesisRequest"
          >
            {{ summary ? t("reports.reSynthesizeThisReport") : t("reports.askAgentToSynthesizeThis") }}
          </UiButton>
        </template>
      </AgentHandoffNotice>

      <template v-if="summary">
        <UiFlash v-if="foreignZone" tone="attention" data-testid="report-synthesis-foreign-zone">
          {{ t("reports.synthesisWrittenForZone", { zone: foreignZone, viewerZone: viewerTimeZone() }) }}
        </UiFlash>
        <SynthesisPresentation
          :summary="summary"
          :theme-hint="grainHints[summary.period]"
          @open-sources="openSources"
        />
        <UiFlash v-if="report" :title="t('reports.sourceCoverage')" data-testid="report-source-coverage">
          {{
            t("reports.sourceCoverageDetail", {
              date: formatDate(summary.createdAt),
              used: summary.sourceSessionIds.length,
              total: report.totals.sessions,
            })
          }}
        </UiFlash>
        <div class="synthesis__footer">
          <UiLabel>{{ t("reports.sourceSessions", { length: summary.sourceSessionIds.length }) }}</UiLabel>
          <UiLabel
            >{{ summary.generatedByAgent
            }}<template v-if="summary.generatedByModel"> · {{ summary.generatedByModel }}</template></UiLabel
          >
          <UiLabel>prompt {{ summary.promptVersion }}</UiLabel>
          <time :datetime="summary.createdAt" :title="formatDate(summary.createdAt)">{{
            formatRelative(summary.createdAt)
          }}</time>
          <UiButton
            v-if="!isActive && !canRetry"
            class="synthesis__rerun"
            :disabled="!report || reportSynthesisLoading || !reportSynthesisLoaded || !!reportSynthesisError"
            size="sm"
            :icon="PhSparkle"
            :loading="reportSynthesisCreating"
            @click="createReportSynthesisRequest"
            >{{ t("reports.regenerateSynthesis") }}</UiButton
          >
        </div>
        <UiDisclosure
          v-if="history.length > 1"
          :icon="PhClockCounterClockwise"
          :title="t('reports.pastVersions')"
          :count="history.length"
          data-testid="report-synthesis-history"
        >
          <VirtualList
            class="synthesis__versions"
            :items="history"
            :enabled="true"
            :estimate-item-height="64"
            max-height="min(28vh, 240px)"
            :label="t('reports.reportSynthesisVersionList')"
          >
            <template #default="{ item: version }">
              <div
                class="synthesis__version-row"
                data-testid="report-synthesis-version"
                :class="{ 'is-selected': version.id === summary.id }"
              >
                <button
                  type="button"
                  class="synthesis__version"
                  :aria-pressed="version.id === summary.id"
                  @click="selectReportSynthesisVersion(version)"
                >
                  <strong>{{ version.title }}</strong>
                  <small>{{ versionMeta(version) }}</small>
                </button>
                <UiIconButton
                  :icon="PhTrash"
                  :label="t('reports.removeVersion', { title: version.title })"
                  size="sm"
                  variant="danger"
                  @click="deleteReportSynthesisVersion(version)"
                />
              </div>
            </template>
          </VirtualList>
        </UiDisclosure>
      </template>
    </div>
  </UiBox>
</template>

<style scoped>
.synthesis {
  display: grid;
  gap: var(--space-4);
  padding: var(--space-4);
}

.synthesis__pending {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-3);
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.synthesis__banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3) var(--space-2) var(--space-4);
  border: 1px solid var(--border-muted);
  background: var(--bg-surface);
}

.synthesis__banner > p {
  flex: 1 1 280px;
  min-width: 0;
}

.synthesis__banner > svg {
  flex: none;
}

.synthesis__failure,
.synthesis__note {
  margin: 0;
  font-size: var(--text-sm);
}

.synthesis__failure {
  color: var(--danger);
}

.synthesis__note {
  color: var(--fg-muted);
}

.synthesis__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.synthesis__rerun {
  margin-left: auto;
}

.synthesis__versions {
  margin: 0;
  padding: 0;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
}

.synthesis__versions :deep(.virtual-list-item + .virtual-list-item) {
  border-top: 1px solid var(--border-muted);
}

.synthesis__version-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
}

.synthesis__version-row.is-selected {
  box-shadow: inset 2px 0 0 var(--accent);
}

.synthesis__version {
  display: grid;
  flex: 1;
  gap: 2px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--fg);
  text-align: left;
}

.synthesis__version small {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
