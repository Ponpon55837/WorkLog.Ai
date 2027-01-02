<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import UiSelect from "../ui/UiSelect.vue";
import { PhInfo, PhLinkSimple } from "@phosphor-icons/vue";
import type { ReportEvidence, ReportSource, WorkSessionRecord } from "@work-intelligence/core";
import { changedPaths } from "../../utils/changed-files";
import type { ReportList } from "../../composables/useReportLists";
import { useReportsStore } from "../../stores/reports";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import ReportListFoot from "./ReportListFoot.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { evidenceKindLabels } from "../../utils/labels";
import {
  partiallyVerifiedStatus,
  sessionVerificationVisual,
  unreadableStatus,
  verificationStatus,
} from "../../utils/status";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

const { list, query = "" } = defineProps<{ list: ReportList<ReportSource>; query?: string }>();
const emit = defineEmits<{ open: [evidence: ReportEvidence] }>();
const kind = defineModel<ReportEvidence["kind"] | "">("kind", { required: true });
const evidenceKindItems = [
  { value: "" as const, label: t("reports.allEvidenceKinds") },
  ...(Object.keys(evidenceKindLabels) as ReportEvidence["kind"][]).map((evidenceKind) => ({
    value: evidenceKind,
    label: evidenceKindLabels[evidenceKind],
  })),
];
const reportsStore = useReportsStore();

/**
 * What a row says and, under it, where it can be checked. The server's words for the generated kinds name fields of the
 * record, so the page says them in its own; the export keeps the server's.
 */
const rows = computed(() =>
  list.items.flatMap(({ session, evidence }) =>
    evidence.map((item) => ({ item, title: evidenceTitle(item, session), reference: item.reference ?? "" })),
  ),
);

function evidenceTitle(item: ReportEvidence, session: WorkSessionRecord): string {
  if (item.kind === "verification") {
    const result = resultName(session);
    const told = session.verification?.summary || session.verification?.gaps?.join(t("session.comma"));
    return told ? `${result}：${told}` : result;
  }
  if (item.kind === "changed-files") {
    const count = changedPaths(session).length;
    return count ? t("reports.changedFilesCount", { count }) : t("reports.changedFiles");
  }
  return item.kind === "handoff" ? t("reports.handoffSaved") : item.detail;
}

function resultName(session: WorkSessionRecord): string {
  const { label } = sessionVerificationVisual(session);
  if (label === verificationStatus.passed.label) return t("reports.groupPassed");
  if (label === verificationStatus.failed.label) return t("reports.groupFailed");
  return label === partiallyVerifiedStatus.label || label === unreadableStatus.label ? label : t("reports.notChecked");
}

onMounted(() => reportsStore.setReportEvidenceActive(true));
onBeforeUnmount(() => reportsStore.setReportEvidenceActive(false));
</script>

<template>
  <section id="report-panel-evidence" class="reports__panel" role="tabpanel" aria-labelledby="report-tab-evidence">
    <div class="reports__evidence-kinds">
      <UiSelect v-model="kind" :label="t('common.kind')" default-value="" :options="evidenceKindItems" size="sm" />
      <span
        v-if="!query.trim() && (kind === '' || kind === 'event')"
        class="reports__evidence-hint"
        role="img"
        tabindex="0"
        :title="t('reports.eventsShowOnlyTheFirst')"
        :aria-label="t('reports.eventsShowOnlyTheFirst')"
      >
        <PhInfo :size="16" aria-hidden="true" />
      </span>
    </div>
    <UiSkeleton v-if="!list.loaded && !list.error" />
    <UiEmptyState
      v-else-if="nothingListed({ rows: list.total, read: list.loaded, error: list.error })"
      compact
      :icon="PhLinkSimple"
      :title="t('reports.noEvidenceToShowYet')"
      :description="t('reports.onceSessionsProvideHandoffsVerification')"
    />
    <div v-else-if="rows.length > 0" role="list" :aria-label="t('reports.reportEvidenceList')">
      <div v-for="({ item, title, reference }, index) in rows" :key="index" role="listitem">
        <UiBoxRow clickable :title="title" @select="emit('open', item)">
          <template v-if="reference" #meta
            ><code>{{ reference }}</code></template
          >
          <template #trailing
            ><span class="reports__row-source">{{ item.sessionTitle }}</span></template
          >
        </UiBoxRow>
      </div>
    </div>
    <ReportListFoot name="evidence" :list="list" :shown="rows.length" />
  </section>
</template>

<style scoped>
.reports__panel {
  display: grid;
  gap: var(--space-4);
}

.reports__evidence-kinds {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.reports__evidence-hint {
  display: inline-flex;
  flex: none;
  color: var(--fg-muted);
}

.reports__row-source {
  display: block;
  max-width: 14em;
  text-align: right;
  color: var(--accent);
  font-size: var(--text-sm);
}

.reports__evidence-kinds :deep(.ui-select) {
  display: flex;
  flex: 1;
  max-width: none;
}

.reports__panel :deep(.ui-box-row) {
  margin-inline: calc(-1 * var(--space-2));
  padding-inline: var(--space-2);
  border-radius: var(--radius);
}
</style>
