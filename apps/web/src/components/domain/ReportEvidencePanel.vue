<script setup lang="ts">
import { Link } from "lucide-vue-next";
import type { ReportEvidence, WorkReport } from "@work-intelligence/core";
import type { ListPageSize } from "../../utils/labels";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiBox from "../ui/UiBox.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiPagination from "../ui/UiPagination.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import VirtualList from "../VirtualList.vue";
import { evidenceKindLabels } from "../../utils/labels";
import { reportScopeId } from "../../utils/report";
import { t } from "../../i18n";

const {
  report,
  loading,
  unavailable = false,
  query = "",
} = defineProps<{
  report: WorkReport;
  loading: boolean;
  /** No list for the applied filter: neither a count nor "nothing to show" would be true. */
  unavailable?: boolean;
  query?: string;
}>();
const emit = defineEmits<{
  page: [page: number];
  open: [evidence: ReportEvidence];
}>();
const pageSize = defineModel<ListPageSize>("pageSize", { required: true });
const kind = defineModel<ReportEvidence["kind"] | "">("kind", { required: true });
const evidenceKindItems = [
  { value: "" as const, label: t("common.allKinds") },
  ...(Object.keys(evidenceKindLabels) as ReportEvidence["kind"][]).map((evidenceKind) => ({
    value: evidenceKind,
    label: evidenceKindLabels[evidenceKind],
  })),
];
const evidenceLetters: Record<ReportEvidence["kind"], string> = {
  handoff: "H",
  verification: "V",
  "changed-files": "F",
  event: "E",
  attached: "A",
};
</script>

<template>
  <section id="report-panel-evidence" class="reports__panel" role="tabpanel" aria-labelledby="report-tab-evidence">
    <UiBox sticky-header>
      <template #header>
        <UiBoxTitle
          :title="t('common.sourceEvidence')"
          :count="unavailable ? undefined : report.evidencePageInfo.total"
        />
        <UiActionMenu
          v-model="kind"
          :label="t('common.kind')"
          :header="t('reports.filterEvidenceKind')"
          default-value=""
          align="end"
          :items="evidenceKindItems"
        />
      </template>
      <p v-if="!query.trim() && (kind === '' || kind === 'event')" class="reports__evidence-hint">
        {{ t("reports.eventsShowOnlyTheFirst") }}
      </p>
      <UiSkeleton v-if="loading && report.evidence.length === 0" />
      <UiEmptyState
        v-else-if="!unavailable && report.evidence.length === 0"
        compact
        :icon="Link"
        :title="t('reports.noEvidenceToShowYet')"
        :description="t('reports.onceSessionsProvideHandoffsVerification')"
      />
      <VirtualList
        v-else-if="report.evidence.length > 0"
        :items="report.evidence"
        :list-id="`${reportScopeId(report)}|${kind}|${query}|${report.evidencePageInfo.page}`"
        :enabled="true"
        fit-viewport
        fit-viewport-to-panel
        fill-available-space
        :estimate-item-height="72"
        :label="t('reports.reportEvidenceList')"
      >
        <template #default="{ item }">
          <UiBoxRow clickable :title="item.label" @select="emit('open', item)">
            <template #leading
              ><span class="reports__evidence-kind" aria-hidden="true">{{
                evidenceLetters[item.kind as ReportEvidence["kind"]]
              }}</span></template
            >
            <template #labels
              ><UiLabel>{{ evidenceKindLabels[item.kind as ReportEvidence["kind"]] }}</UiLabel></template
            >
            <template #meta
              >{{ item.sessionTitle }}<template v-if="item.projectName"> · {{ item.projectName }}</template
              ><template v-if="item.reference"> · {{ item.reference }}</template></template
            >
            <p class="reports__row-detail">{{ item.detail }}</p>
          </UiBoxRow>
        </template>
      </VirtualList>
      <template v-if="!unavailable" #footer>
        <UiPagination
          v-model:page-size="pageSize"
          :page-info="report.evidencePageInfo"
          :size-label="t('reports.reportEvidencePerPage')"
          @page="emit('page', $event)"
        />
      </template>
    </UiBox>
  </section>
</template>

<style scoped>
.reports__panel {
  display: grid;
  gap: var(--space-4);
}

.reports__evidence-hint {
  margin: 0;
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--border-muted);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.reports__row-detail {
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.reports__evidence-kind {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  color: var(--fg-muted);
  font: 700 11px var(--font-mono);
}
</style>
