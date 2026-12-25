<script setup lang="ts">
import { computed } from "vue";
import UiSelect from "../ui/UiSelect.vue";
import { PhClipboardText, PhLinkSimple } from "@phosphor-icons/vue";
import type { ReportEvidence, WorkReport } from "@work-intelligence/core";
import type { ListPageSize } from "../../utils/labels";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiPagination from "../ui/UiPagination.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { evidenceKindLabels } from "../../utils/labels";
import { sessionVerificationVisual } from "../../utils/status";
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
  { value: "" as const, label: t("reports.allEvidenceKinds") },
  ...(Object.keys(evidenceKindLabels) as ReportEvidence["kind"][]).map((evidenceKind) => ({
    value: evidenceKind,
    label: evidenceKindLabels[evidenceKind],
  })),
];
const sessionsById = computed(() => new Map(report.sessions.map((session) => [session.id, session])));

/**
 * What a row is called and says. The server's words for the generated kinds name fields of the record, so the page
 * says them in its own; the export keeps the server's.
 */
const rows = computed(() =>
  report.evidence.map((item) => {
    const session = sessionsById.value.get(item.sessionId);
    if (item.kind === "verification") {
      // With neither a summary nor gaps the server's detail only says that a status was given.
      const told = !session || session.verification?.summary || session.verification?.gaps?.length;
      const title = session ? sessionVerificationVisual(session).label : t("common.verification");
      return { item, title: `${t("common.verification")}：${title}`, detail: told ? item.detail : "" };
    }
    if (item.kind === "changed-files") return { item, title: t("reports.changedFiles"), detail: item.detail };
    if (item.kind === "handoff")
      return { item, title: t("reports.evidenceHandoff"), detail: t("reports.evidenceHandoffSaved") };
    return { item, title: item.label, detail: item.detail };
  }),
);
</script>

<template>
  <section id="report-panel-evidence" class="reports__panel" role="tabpanel" aria-labelledby="report-tab-evidence">
    <div class="reports__evidence-kinds">
      <UiSelect v-model="kind" :label="t('common.kind')" default-value="" :options="evidenceKindItems" size="sm" />
    </div>
    <p v-if="!query.trim() && (kind === '' || kind === 'event')" class="reports__evidence-hint">
      {{ t("reports.eventsShowOnlyTheFirst") }}
    </p>
    <UiSkeleton v-if="loading && report.evidence.length === 0" />
    <UiEmptyState
      v-else-if="!unavailable && report.evidence.length === 0"
      compact
      :icon="PhLinkSimple"
      :title="t('reports.noEvidenceToShowYet')"
      :description="t('reports.onceSessionsProvideHandoffsVerification')"
    />
    <div v-else-if="report.evidence.length > 0" role="list" :aria-label="t('reports.reportEvidenceList')">
      <div v-for="({ item, title, detail }, index) in rows" :key="index" role="listitem">
        <UiBoxRow clickable :title="title" @select="emit('open', item)">
          <template #leading><PhClipboardText :size="18" aria-hidden="true" /></template>
          <template #meta>
            <code v-if="item.reference">{{ item.reference }}</code>
            <template v-if="item.reference && item.projectName"> · </template>{{ item.projectName }}
          </template>
          <p v-if="detail" class="reports__row-detail">{{ detail }}</p>
          <template #trailing
            ><span class="reports__row-source">{{ item.sessionTitle }}</span></template
          >
        </UiBoxRow>
      </div>
    </div>
    <UiPagination
      v-if="!unavailable"
      v-model:page-size="pageSize"
      :page-info="report.evidencePageInfo"
      :size-label="t('reports.reportEvidencePerPage')"
      @page="emit('page', $event)"
    />
  </section>
</template>

<style scoped>
.reports__panel {
  display: grid;
  gap: var(--space-4);
}

.reports__evidence-hint {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.reports__row-detail {
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.reports__row-source {
  display: block;
  max-width: 14em;
  text-align: right;
  font-size: var(--text-sm);
}

.reports__evidence-kinds :deep(.ui-select) {
  display: flex;
  max-width: none;
}

.reports__panel :deep(.ui-box-row) {
  margin-inline: calc(-1 * var(--space-2));
  padding-inline: var(--space-2);
  border-radius: var(--radius);
}
</style>
