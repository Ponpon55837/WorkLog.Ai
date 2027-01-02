<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, useTemplateRef } from "vue";
import { PhArrowCounterClockwise, PhSparkle, PhTrash } from "@phosphor-icons/vue";
import type { ReportSummary } from "@work-intelligence/core";
import { useActiveRequestWatch } from "../../composables/useActiveRequestWatch";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { useToast } from "../../composables/useToast";
import { reportSynthesisInstruction, useReportsStore } from "../../stores/reports";
import { useSessionsStore } from "../../stores/sessions";
import { formatDate, formatPointerTime, formatRelative } from "../../utils/format";
import { listCount } from "../../utils/list-count";
import { requestStatus } from "../../utils/status";
import { viewerTimeZone } from "../../utils/time-zone";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLoadMore from "../ui/UiLoadMore.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import AgentHandoffNotice from "./AgentHandoffNotice.vue";
import ReportSourceNotices from "./ReportSourceNotices.vue";
import SynthesisPresentation from "./SynthesisPresentation.vue";
import { t } from "../../i18n";

/** The head of the overview article and everything about its synthesis. The numbers below never come from it. */
defineProps<{ versionOptions: ReadonlyArray<{ value: "agent" | "raw"; label: string }> }>();
const version = defineModel<"agent" | "raw">("version", { required: true });
defineSlots<{
  raw(): unknown;
}>();

const reportsStore = useReportsStore();
const {
  report,
  reportPeriod,
  reportDate,
  reportRange,
  reportProjectId,
  reportSynthesisRequest: request,
  reportSynthesisSummary: summary,
  linkedSummaryId,
  reportSynthesisLinkUnavailable: linkUnavailable,
  reportSynthesisOtherZoneSummary: otherZoneSummary,
  reportSynthesisForeignZone: foreignZone,
  reportSynthesisCalendarKey: calendarKey,
  reportSynthesisHistory: history,
  reportSynthesisHistoryTotal: historyTotal,
  reportSynthesisHistoryHasMore: historyHasMore,
  reportSynthesisHistoryLoading: historyLoading,
  reportSynthesisHistoryError: historyError,
  reportSynthesisLoaded,
  reportSynthesisPending,
  reportSynthesisLoading,
  reportSynthesisCreating,
  reportSynthesisRetrying,
  reportSynthesisCancelling,
  reportSynthesisError,
  reportSynthesisIsActive: isActive,
  reportSynthesisCanRetry: canRetry,
  removingSummaryIds,
} = storeToRefs(reportsStore);
const {
  refreshReportSynthesis,
  selectReportSynthesisVersion,
  createReportSynthesisRequest,
  retryReportSynthesisRequest,
  cancelReportSynthesisRequest,
  deleteReportSynthesisVersion,
  loadMoreReportSynthesisHistory,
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

const versionList = useTemplateRef<HTMLElement>("versionList");
const newVersions = useFirstNewRow(
  () => history.value.map((item) => item.id),
  (id) => versionList.value?.querySelector<HTMLElement>(`[data-version-id="${CSS.escape(id)}"]`)?.focus(),
);

/** Nothing requested and nothing saved: one line and one button, in the open. */
const showBanner = computed(
  () =>
    reportSynthesisLoaded.value &&
    !reportSynthesisError.value &&
    !summary.value &&
    !linkedSummaryId.value &&
    !isActive.value &&
    !canRetry.value,
);
/** The period's own text stands in for a synthesis there is none of, never for a linked one that is not there. */
const showRaw = computed(() => (summary.value ? version.value === "raw" : !linkedSummaryId.value));
/** How many Sessions the synthesis names; undefined where its list cannot be read. */
const sourcesUsed = computed(() =>
  summary.value && !summary.value.unreadable?.includes("sourceSessionIds")
    ? summary.value.sourceSessionIds.length
    : undefined,
);
/** A synthesis written from fewer Sessions than the period has now. */
const partialCoverage = computed(() =>
  Boolean(report.value && sourcesUsed.value !== undefined && sourcesUsed.value < report.value.totals.sessions),
);
const versionsListed = computed(() =>
  listCount({ listed: history.value.length, total: historyTotal.value, complete: !historyHasMore.value }),
);
const title = computed(
  () => summary.value?.title ?? t("reports.completedTitle", { count: report.value?.totals.sessions ?? 0 }),
);
const coverage = computed(() =>
  summary.value && report.value && sourcesUsed.value !== undefined
    ? t("reports.sourceCoverageDetail", {
        date: formatDate(summary.value.createdAt),
        used: sourcesUsed.value,
        total: report.value.totals.sessions,
      })
    : "",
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

function loadMoreVersions(): void {
  newVersions.expect();
  void loadMoreReportSynthesisHistory();
}

function openSources(sessionIds: string[], startId = sessionIds[0]): void {
  void openSessionDetail(startId, { origin: { kind: "list", ids: sessionIds } });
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
  <div class="synthesis" data-testid="report-synthesis">
    <h2 class="reader-title reader-title--major synthesis__title" data-report-title tabindex="-1">{{ title }}</h2>
    <p v-if="summary" class="synthesis__meta">
      {{ t("reports.synthesizedByAgent")
      }}<time :datetime="summary.createdAt" :title="formatDate(summary.createdAt)">{{
        formatPointerTime(summary.createdAt, true)
      }}</time>
    </p>

    <UiFlash v-if="reportSynthesisError" tone="danger">{{ reportSynthesisError }}</UiFlash>
    <UiSkeleton v-if="reportSynthesisPending" variant="text" :count="3" :label="t('reports.loadingSynthesis')" />
    <AgentHandoffNotice
      v-if="reportSynthesisLoaded && !reportSynthesisError && (isActive || canRetry)"
      :status="request ? requestStatus[request.status] : undefined"
      :message="pendingMessage"
      :command="isActive ? reportSynthesisInstruction() : undefined"
      :success-message="t('reports.naturalLanguageSynthesisInstructionCopied')"
      :cancel-label="isActive ? t('reports.cancelThisCleanup') : undefined"
      :cancel-loading="reportSynthesisCancelling"
      @cancel="cancelReportSynthesisRequest"
    >
      <p v-if="request?.failureReason" class="synthesis__failure">{{ request.failureReason }}</p>
      <p v-if="summary && isActive" class="synthesis__note">{{ t("reports.thePreviousSynthesisIsKept") }}</p>
      <template v-if="canRetry" #actions>
        <UiButton
          variant="primary"
          :icon="PhArrowCounterClockwise"
          :loading="reportSynthesisRetrying"
          :disabled="reportSynthesisLoading"
          @click="retryReportSynthesisRequest"
          >{{ t("reports.retryThisCleanup") }}</UiButton
        >
      </template>
    </AgentHandoffNotice>
    <UiFlash v-if="summary && foreignZone" tone="attention" data-testid="report-synthesis-foreign-zone">
      {{ t("reports.synthesisWrittenForZone", { zone: foreignZone, viewerZone: viewerTimeZone() }) }}
    </UiFlash>
    <UiFlash v-if="partialCoverage" tone="attention" data-testid="report-partial-coverage">
      {{ coverage }}
    </UiFlash>
    <UiFlash v-if="linkUnavailable" tone="attention" data-testid="report-link-unavailable">
      {{ t("reports.linkedReportUnavailable") }}
      <!-- The flash lays its body out as a grid, which would stretch a button standing in it directly. -->
      <div>
        <UiButton size="sm" @click="linkedSummaryId = ''">{{ t("reports.showCurrentVersion") }}</UiButton>
      </div>
    </UiFlash>
    <ReportSourceNotices v-if="summary" @open-sources="openSources" />

    <template v-if="showBanner">
      <p class="synthesis__note">{{ pendingMessage }}</p>
      <p v-if="otherZoneSummary" class="synthesis__note" data-testid="report-synthesis-other-zone">
        {{ t("reports.synthesisOfOtherZone", { zone: otherZoneSummary.timeZone, viewerZone: viewerTimeZone() }) }}
        <UiButton size="sm" @click="selectReportSynthesisVersion(otherZoneSummary)">{{
          t("reports.showSynthesisOfOtherZone", { zone: otherZoneSummary.timeZone })
        }}</UiButton>
      </p>
      <p v-if="report" class="synthesis__note">{{ t("reports.datesUseTimezone", { timezone: report.timezone }) }}</p>
      <div>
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
    </template>

    <template v-if="summary">
      <UiDisclosure
        flat
        :title="t('reports.pastVersions')"
        :count="versionsListed.count"
        data-testid="report-synthesis-history"
      >
        <ul ref="versionList" class="synthesis__versions" :aria-label="t('reports.reportSynthesisVersionList')">
          <li
            v-for="item in history"
            :key="item.id"
            class="synthesis__version-row"
            data-testid="report-synthesis-version"
            :class="{ 'is-selected': item.id === summary.id }"
          >
            <button
              type="button"
              class="synthesis__version"
              :data-version-id="item.id"
              :aria-pressed="item.id === summary.id"
              @click="selectReportSynthesisVersion(item)"
            >
              <strong>{{ item.title }}</strong>
              <small>{{ versionMeta(item) }}</small>
            </button>
            <UiIconButton
              :icon="PhTrash"
              :label="t('reports.removeVersion', { title: item.title })"
              size="sm"
              variant="danger"
              :loading="removingSummaryIds.includes(item.id)"
              @click="deleteReportSynthesisVersion(item)"
            />
          </li>
        </ul>
        <UiFlash v-if="historyError" tone="danger">{{ historyError }}</UiFlash>
        <UiLoadMore
          v-if="historyHasMore"
          name="report-synthesis-history"
          :shown="history.length"
          :total="versionsListed.count"
          :has-more="historyHasMore"
          :loading="historyLoading"
          @more="loadMoreVersions"
        />
      </UiDisclosure>
      <SynthesisPresentation
        :summary="summary"
        :sessions="report?.sessions ?? []"
        :show-body="version === 'agent'"
        @open-sources="openSources"
      >
        <template #between>
          <UiDisclosure flat :title="t('reports.regenerateSection')" data-testid="report-regenerate">
            <div class="synthesis__regenerate">
              <p class="synthesis__note">
                {{ t("reports.regenerateKeeps") }}
                <template v-if="report">{{ t("reports.datesUseTimezone", { timezone: report.timezone }) }}</template>
              </p>
              <div v-if="!isActive && !canRetry">
                <UiButton
                  :icon="PhSparkle"
                  :loading="reportSynthesisCreating"
                  :disabled="!report || reportSynthesisLoading || !reportSynthesisLoaded || !!reportSynthesisError"
                  @click="createReportSynthesisRequest"
                >
                  {{ t("reports.reSynthesizeThisReport") }}
                </UiButton>
              </div>
              <p v-if="coverage" class="synthesis__note" data-testid="report-source-coverage">
                {{ t("reports.sourceCoverage") }}：{{ coverage }}
              </p>
              <p class="synthesis__note">
                <template v-if="sourcesUsed !== undefined"
                  >{{ t("reports.sourceSessions", { length: summary.sourceSessionIds.length }) }} ·</template
                >
                {{ summary.generatedByAgent
                }}<template v-if="summary.generatedByModel"> · {{ summary.generatedByModel }}</template>
              </p>
            </div>
          </UiDisclosure>
          <div class="synthesis__switch">
            <UiSegmentedControl v-model="version" :options="versionOptions" :label="t('reports.reportVersion')" />
          </div>
        </template>
      </SynthesisPresentation>
    </template>
    <div v-if="showRaw" :data-held="reportSynthesisPending"><slot name="raw" /></div>
  </div>
</template>

<style scoped>
.synthesis {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
}

.synthesis__title {
  text-wrap: balance;
}

.synthesis__title:focus {
  outline: none;
}

.synthesis__meta,
.synthesis__failure,
.synthesis__note {
  margin: 0;
  font-size: var(--text-sm);
}

.synthesis__meta,
.synthesis__note {
  color: var(--fg-muted);
}

.synthesis__failure {
  color: var(--danger);
}

.synthesis__meta {
  margin-top: calc(-1 * var(--space-1));
  font-size: var(--text-md);
}

/* The three folds over the report stand together, clear of its title. */
.synthesis > [data-testid="report-synthesis-history"] {
  margin-top: var(--space-4);
  margin-bottom: calc(-1 * var(--space-3));
}

.synthesis .ui-disclosure[data-testid="report-regenerate"] {
  margin-top: 0;
}

.synthesis__regenerate {
  display: grid;
  gap: var(--space-2);
}

.synthesis__switch {
  display: flex;
  margin-top: var(--space-2);
}

.synthesis__versions {
  margin: 0;
  padding: 0;
  list-style: none;
}

.synthesis__version-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2);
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
  overflow-wrap: anywhere;
}

.synthesis__version small {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
