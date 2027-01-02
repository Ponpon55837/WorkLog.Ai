<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { storeToRefs } from "pinia";
import type { ProjectDataImportHistoryItem, ProjectDataImportStrategy } from "@work-intelligence/core";
import { useProjectDataTransferStore } from "../../stores/project-data-transfer";
import { t, translatedRecord } from "../../i18n";
import { formatDayTime } from "../../utils/format";
import { differencesResultText, importLeftOutText, projectDataTableLabels } from "../../utils/labels";
import {
  importBreakdown,
  importCountKinds,
  importTotals,
  recordedTotal,
  totalCount,
  type ImportBreakdownRow,
  type ImportCountKind,
} from "../../utils/project-data-import";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";

type ReadableImport = Extract<ProjectDataImportHistoryItem, { unreadable?: never }>;

const strategyLabels: Record<ProjectDataImportStrategy, string> = translatedRecord({
  "newer-wins": "projects.importStrategyNewerWins",
  merge: "projects.importStrategyMerge",
});

// The preview's labels say what will happen; these say what did.
const countLabels: Record<ImportCountKind, string> = translatedRecord({
  additions: "common.added",
  updates: "projects.importHistoryUpdated",
  keptLocal: "projects.keptLocal",
  skipped: "projects.skipped",
  conflicts: "projects.conflicts",
});

const transferStore = useProjectDataTransferStore();
const { importHistory, importHistoryError } = storeToRefs(transferStore);
const { setImportHistoryActive, loadImportHistory } = transferStore;

function recorded(value: number | null): string {
  return value === null ? t("projects.importHistoryNotRecorded") : String(value);
}

function countsLine(row: ImportBreakdownRow): string {
  return importCountKinds
    .filter((kind) => row.counts[kind] !== undefined)
    .map((kind) => `${countLabels[kind]} ${row.counts[kind]}`)
    .join(" · ");
}

function totalsLine(item: ReadableImport): string {
  const totals = importTotals(item, item.taken);
  return importCountKinds.map((kind) => `${countLabels[kind]} ${recorded(item[kind] && totals[kind])}`).join(" · ");
}

/** What the import took of the records that differed, and what it left out; nothing of what it did not record. */
function differenceLines({ taken, deletedHere, deletedAlone }: ReadableImport): string[] {
  const differed = taken ? taken.file + taken.local + taken.undecided > 0 : false;
  const leftOut = importLeftOutText(totalCount(deletedHere ?? {}), totalCount(deletedAlone ?? {}));
  return [...(taken && differed ? [differencesResultText(taken)] : []), ...(leftOut ? [leftOut] : [])];
}

onMounted(() => setImportHistoryActive(true));
onBeforeUnmount(() => setImportHistoryActive(false));
</script>

<template>
  <UiDisclosure :title="t('projects.recentImports')" data-testid="project-import-history">
    <div class="import-history">
      <UiFlash v-if="importHistoryError" tone="danger">
        {{ importHistoryError }}
        <template #actions>
          <UiButton size="sm" @click="loadImportHistory">{{ t("common.retry") }}</UiButton>
        </template>
      </UiFlash>
      <UiSkeleton v-if="!importHistory && !importHistoryError" :count="2" :label="t('projects.loadingImportHistory')" />
      <p v-else-if="importHistory && importHistory.items.length === 0">{{ t("projects.noImportsYet") }}</p>
      <template v-else-if="importHistory">
        <ul class="import-history__list">
          <li v-for="(item, index) in importHistory.items" :key="index" data-testid="project-import-history-item">
            <p class="import-history__head">
              <time :datetime="item.importedAt">{{ formatDayTime(item.importedAt) }}</time>
              <span v-if="!item.unreadable">{{
                t("projects.importHistoryStrategy", {
                  strategy: item.strategy ? strategyLabels[item.strategy] : t("projects.importHistoryNotRecorded"),
                })
              }}</span>
              <span v-if="item.sameSourceAsPrevious">{{ t("projects.importHistorySameFile") }}</span>
              <span v-if="!item.unreadable && item.changed === false">{{
                t("projects.importHistoryWroteNothing")
              }}</span>
            </p>
            <p v-if="item.unreadable">{{ t("projects.importHistoryUnreadable") }}</p>
            <template v-else>
              <p data-testid="project-import-history-totals">
                {{ totalsLine(item) }}
              </p>
              <p
                v-for="line in differenceLines(item)"
                :key="line"
                class="import-history__line"
                data-testid="project-import-history-line"
              >
                {{ line }}
              </p>
              <UiDisclosure :title="t('projects.breakdownByRecordType')">
                <ul class="import-history__detail">
                  <li v-for="row in importBreakdown(item)" :key="row.table">
                    {{ projectDataTableLabels[row.table] }}：{{ countsLine(row) }}
                  </li>
                  <li>
                    {{ t("projects.importHistoryRenumbered", { value: recorded(recordedTotal(item.renumbered)) }) }}
                  </li>
                  <li>
                    {{
                      t("projects.importHistoryReplacedLocal", { value: recorded(recordedTotal(item.replacedLocal)) })
                    }}
                  </li>
                </ul>
              </UiDisclosure>
            </template>
          </li>
        </ul>
        <p v-if="importHistory.hasOlder">
          {{ t("projects.importHistoryLimit", { count: importHistory.items.length }) }}
        </p>
      </template>
    </div>
  </UiDisclosure>
</template>

<style scoped>
.import-history {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-3);
}

.import-history__list,
.import-history__detail {
  display: grid;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.import-history__detail {
  gap: var(--space-1);
  padding: var(--space-3);
}

.import-history__line {
  color: var(--fg-muted);
}

.import-history__head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  font-weight: 600;
}
</style>
