<script setup lang="ts">
import { computed, useId } from "vue";
import { storeToRefs } from "pinia";
import type { ProjectDataImportPreview } from "@work-intelligence/core";
import { useProjectDataTransferStore } from "../../stores/project-data-transfer";
import { totalCount } from "../../utils/project-data-import";
import { leftOutText } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import UiCheckbox from "../ui/UiCheckbox.vue";
import UiSpinner from "../ui/UiSpinner.vue";
import VirtualList from "../VirtualList.vue";
import { t } from "../../i18n";

const scrollAfter = 4;

const transferStore = useProjectDataTransferStore();
const {
  importProjectsDeletedHere: projects,
  importTakeBack,
  importPreview,
  importPreviewLoading,
  importApplying,
} = storeToRefs(transferStore);
const { choosePutBack, previewProjectDataImport } = transferStore;

const rowId = useId();

const chosen = computed(() => new Set(importTakeBack.value));
const alone = computed(() => {
  const counts = importPreview.value?.deletedAlone ?? {};
  return totalCount(counts) > 0 ? t("importPutBack.aloneOut", { records: leftOutText(counts) }) : "";
});

function outcomeOf(project: ProjectDataImportPreview["selectedProjects"][number]): string {
  if (!importPreview.value) return t("importPutBack.waiting");
  if (!chosen.value.has(project.id)) {
    return t("importPutBack.staysOut", { records: leftOutText(project.deletedHere ?? {}) });
  }
  if (project.resolution === "existing") return t("importPutBack.willJoin", { path: project.rootPath });
  return project.resolution === "new" ? t("importPutBack.willReturn") : t("importPutBack.cannotReturn");
}
</script>

<template>
  <div
    v-if="projects.length > 0"
    class="import-put-back"
    role="region"
    tabindex="-1"
    :aria-label="t('importPutBack.title')"
    data-testid="import-put-back"
  >
    <h3>{{ t("importPutBack.title") }}</h3>
    <p class="import-put-back__note">{{ t("importPutBack.intro") }}</p>
    <VirtualList
      :items="projects"
      :item-key="(project) => project.id"
      :enabled="projects.length > scrollAfter"
      :estimate-item-height="84"
      max-height="min(40vh, 336px)"
      :label="t('importPutBack.list')"
    >
      <template #default="{ item, index }">
        <label class="import-put-back__row">
          <UiCheckbox
            :model-value="chosen.has(item.id)"
            :label="t('importPutBack.putBack', { name: transferStore.importName(item.id, item.name) })"
            :disabled="importApplying"
            :aria-describedby="`${rowId}-${index}`"
            @update:model-value="choosePutBack(item.id, $event)"
          />
          <span class="import-put-back__text">
            <span class="import-put-back__name">{{ transferStore.importName(item.id, item.name) }}</span>
            <span class="import-put-back__note">{{ item.sourceRootPath }}</span>
            <span :id="`${rowId}-${index}`" class="import-put-back__outcome">{{ outcomeOf(item) }}</span>
          </span>
        </label>
      </template>
    </VirtualList>
    <div class="import-put-back__status" role="status">
      <template v-if="importPreviewLoading">
        <UiSpinner :size="14" :label="t('importPutBack.loading')" aria-hidden="true" />
        <span>{{ t("importPutBack.loading") }}</span>
      </template>
      <template v-else-if="!importPreview">
        <span>{{ t("importPutBack.failed") }}</span>
        <UiButton size="sm" @click="previewProjectDataImport">{{ t("projects.previewAgain") }}</UiButton>
      </template>
      <span v-else-if="alone" data-testid="import-deleted-alone">{{ alone }}</span>
    </div>
  </div>
  <p v-else-if="alone" class="import-put-back__alone" data-testid="import-deleted-alone">{{ alone }}</p>
</template>

<style scoped>
.import-put-back {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--border-muted);
  scroll-margin-top: calc(var(--page-toolbar-height, 0px) + var(--space-2));
}

.import-put-back:focus {
  outline: none;
}

.import-put-back__note,
.import-put-back__status,
.import-put-back__alone {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.import-put-back__alone {
  margin-top: var(--space-4);
}

.import-put-back__row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3) 0;
  border-top: 1px solid var(--border-muted);
  cursor: pointer;
}

.import-put-back__row:hover {
  background: color-mix(in srgb, var(--bg-muted) 55%, var(--bg-surface));
}

.import-put-back__text {
  display: grid;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.import-put-back__name {
  font-weight: 500;
}

.import-put-back__outcome {
  font-size: var(--text-sm);
}

.import-put-back__status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.import-put-back__status:empty {
  display: none;
}
</style>
