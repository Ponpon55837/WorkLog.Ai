<script setup lang="ts">
import { computed, reactive, watch } from "vue";
import { storeToRefs } from "pinia";
import type { ImportDifferenceOrigin, ImportTake } from "@work-intelligence/core";
import { useImportDifferencesStore } from "../../stores/import-differences";
import { useProjectDataTransferStore } from "../../stores/project-data-transfer";
import { formatCount } from "../../utils/format";
import { chosenSide, countDifferences, differenceKey, type DifferenceScope } from "../../utils/import-differences";
import { differencesText, projectDataTableLabels } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import VirtualList from "../VirtualList.vue";
import ImportDifferenceItem from "./ImportDifferenceItem.vue";
import { t } from "../../i18n";

const scrollAfter = 6;

const transferStore = useProjectDataTransferStore();
const { importPreview, importProjects, importApplying } = storeToRefs(transferStore);
const store = useImportDifferencesStore();
const {
  differences,
  choices,
  choicesDropped,
  scope,
  total,
  inScope,
  taken,
  waits,
  rule,
  picked,
  rows,
  rowsRead,
  rowsError,
  outdated,
  hasMore,
  loadingMore,
  moreError,
} = storeToRefs(store);

/** Kept here, because a row that scrolls out of the list is taken off the page. */
const opened = reactive(new Set<string>());

const listId = computed(() => JSON.stringify([differences.value?.digest, scope.value]));
const projectNames = computed(() => new Map(importProjects.value.map(({ id, name }) => [id, name])));
const origins = computed(() => {
  const counts: Record<ImportDifferenceOrigin, number> = { both_changed: 0, order_unknown: 0 };
  for (const { origin, count } of differences.value?.groups ?? []) counts[origin] += count;
  return counts;
});
const projectOptions = computed(() => {
  const ids = [...new Set((differences.value?.groups ?? []).map(({ projectId }) => projectId))];
  return [
    { value: "", label: t("importDifferences.allProjects") },
    ...ids.map((id) => option(id, projectNames.value.get(id) ?? id, { projectId: id, table: scope.value.table })),
  ];
});
const kindOptions = computed(() => {
  const tables = [...new Set((differences.value?.groups ?? []).map(({ table }) => table))];
  return [
    { value: "" as const, label: t("importDifferences.allKinds") },
    ...tables.map((table) => option(table, projectDataTableLabels[table], { projectId: scope.value.projectId, table })),
  ];
});
const takeOptions = computed((): Array<{ value: ImportTake; label: string }> => [
  { value: "newer", label: t("importDifferences.takeNewer") },
  { value: "local", label: t("importDifferences.takeLocal") },
  { value: "file", label: t("importDifferences.takeFile") },
]);
const bulkText = computed(() => {
  const count = formatCount(inScope.value);
  return inScope.value === total.value
    ? t("importDifferences.bulkAll", { count })
    : t("importDifferences.bulkScope", { count });
});

function option<T extends string>(value: T, name: string, covered: DifferenceScope): { value: T; label: string } {
  const count = differences.value ? countDifferences(differences.value, covered) : 0;
  return { value, label: t("importDifferences.optionCount", { name, count: formatCount(count) }) };
}

function setOpen(key: string, open: boolean): void {
  if (open) opened.add(key);
  else opened.delete(key);
}

watch(listId, () => opened.clear());
</script>

<template>
  <div
    v-if="importPreview && differences && taken"
    class="import-differences"
    role="region"
    tabindex="-1"
    :aria-label="t('importDifferences.title')"
    data-testid="import-differences"
  >
    <h3>{{ t("importDifferences.title") }}</h3>
    <ul class="import-differences__note import-differences__origins">
      <li v-if="origins.both_changed > 0">
        {{ t("importDifferences.bothChanged", { count: formatCount(origins.both_changed) }) }}
      </li>
      <li v-if="origins.order_unknown > 0">
        {{ t("importDifferences.orderUnknown", { count: formatCount(origins.order_unknown) }) }}
      </li>
    </ul>
    <p class="import-differences__note">
      {{
        differences.preselected === "newer" ? t("importDifferences.preselected") : t("importDifferences.notPreselected")
      }}
    </p>
    <p class="import-differences__note">{{ t("importDifferences.apartFromStrategy") }}</p>
    <UiFlash v-if="choicesDropped" tone="attention" data-testid="import-differences-dropped">{{
      t("importDifferences.dropped")
    }}</UiFlash>

    <div class="import-differences__bulk">
      <div v-if="projectOptions.length > 2 || kindOptions.length > 2" class="import-differences__scope">
        <UiSelect
          v-if="projectOptions.length > 2"
          :model-value="scope.projectId"
          :options="projectOptions"
          :label="t('importDifferences.project')"
          default-value=""
          @update:model-value="store.chooseScope({ projectId: $event })"
        />
        <UiSelect
          v-if="kindOptions.length > 2"
          :model-value="scope.table"
          :options="kindOptions"
          :label="t('importDifferences.kind')"
          default-value=""
          @update:model-value="store.chooseScope({ table: $event })"
        />
      </div>
      <fieldset v-if="inScope > 0" class="import-differences__all" :disabled="importApplying">
        <span class="import-differences__covers" data-testid="import-differences-covers">{{ bulkText }}</span>
        <UiSegmentedControl
          :model-value="rule ?? 'undecided'"
          :options="takeOptions"
          :label="`${t('importDifferences.bulkLabel')} · ${bulkText}`"
          @update:model-value="store.chooseAll($event)"
        />
        <span v-if="hasMore || !rule" class="import-differences__note">
          {{ hasMore ? t("importDifferences.bulkCovers") : "" }}
          {{ rule ? "" : t("importDifferences.bulkMixed") }}
        </span>
      </fieldset>
      <p v-if="picked > 0" class="import-differences__note" data-testid="import-differences-picked">
        {{ t("importDifferences.picked", { count: picked }) }}
        <UiButton variant="link" size="sm" :disabled="importApplying" @click="store.dropPicks">{{
          t("importDifferences.dropPicks", { count: picked })
        }}</UiButton>
      </p>
    </div>

    <UiFlash v-if="outdated" tone="attention" data-testid="import-differences-outdated">
      {{ t("importDifferences.outdated") }}
      <template #actions>
        <UiButton size="sm" @click="transferStore.previewProjectDataImport">{{ t("projects.previewAgain") }}</UiButton>
      </template>
    </UiFlash>
    <UiFlash v-else-if="rowsError" tone="danger" data-testid="import-differences-failed">
      {{ rowsError }} {{ t("importDifferences.blocked") }}
      <template #actions>
        <UiButton size="sm" @click="store.reloadRows">{{ t("common.retry") }}</UiButton>
      </template>
    </UiFlash>
    <UiSkeleton v-else-if="!rowsRead" :count="3" :label="t('importDifferences.loadingRows')" />
    <UiEmptyState v-else-if="rows.length === 0 && !hasMore" compact :title="t('importDifferences.noneInScope')" />
    <template v-else>
      <VirtualList
        :items="rows"
        :item-key="differenceKey"
        :list-id="listId"
        :enabled="rows.length > scrollAfter"
        :estimate-item-height="112"
        max-height="min(70vh, 640px)"
        :label="t('importDifferences.list')"
      >
        <template #default="{ item }">
          <ImportDifferenceItem
            :row="item"
            :project-name="projectNames.get(item.projectId) ?? item.projectId"
            :side="chosenSide(differences, choices, item)"
            :waits-for="waits?.get(differenceKey(item))"
            :picked="choices.picks.has(differenceKey(item))"
            :open="opened.has(differenceKey(item))"
            :disabled="importApplying"
            @choose="store.chooseOne(item, $event)"
            @update:open="setOpen(differenceKey(item), $event)"
          />
        </template>
      </VirtualList>
      <div class="import-differences__foot">
        <span data-testid="import-differences-shown">{{
          t("attention.shownOf", { shown: formatCount(rows.length), count: formatCount(inScope) })
        }}</span>
        <UiButton v-if="hasMore" size="sm" :loading="loadingMore" @click="store.loadMore">{{
          t("attention.loadMore")
        }}</UiButton>
      </div>
      <UiFlash v-if="moreError" tone="danger">{{ moreError }}</UiFlash>
    </template>
    <p role="status" data-testid="import-differences-summary">{{ differencesText(taken) }}</p>
  </div>
</template>

<style scoped>
.import-differences {
  display: grid;
  gap: var(--space-3);
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--border-muted);
  scroll-margin-top: calc(var(--page-toolbar-height, 0px) + var(--space-2));
}

.import-differences:focus {
  outline: none;
}

.import-differences__note {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.import-differences__origins {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding-left: var(--space-4);
}

.import-differences__bulk {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-canvas);
}

.import-differences__scope,
.import-differences__all,
.import-differences__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
}

.import-differences__all {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.import-differences__covers {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.import-differences__foot {
  justify-content: space-between;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
