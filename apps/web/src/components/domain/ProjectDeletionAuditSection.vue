<script setup lang="ts">
import type { ProjectDeletionAuditRecord, ProjectDeletionCounts } from "@work-intelligence/core";
import { PhArrowsClockwise } from "@phosphor-icons/vue";
import UiBox from "../ui/UiBox.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import VirtualList from "../VirtualList.vue";
import { formatDayTime } from "../../utils/format";
import { projectDeletionCountLabels } from "../../utils/labels";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

defineProps<{
  items: ProjectDeletionAuditRecord[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
}>();

const emit = defineEmits<{ retry: [] }>();

function countEntries(
  counts: ProjectDeletionCounts,
): Array<{ key: keyof ProjectDeletionCounts; label: string; count: number }> {
  return (Object.keys(projectDeletionCountLabels) as Array<keyof ProjectDeletionCounts>).map((key) => ({
    key,
    label: projectDeletionCountLabels[key],
    count: counts[key],
  }));
}
</script>

<template>
  <UiBox data-testid="project-deletion-audit">
    <UiFlash v-if="error" tone="danger" :title="t('projects.couldNotLoadDeletionHistory')">
      {{ error }}
      <template #actions>
        <UiButton size="sm" :icon="PhArrowsClockwise" @click="emit('retry')">{{ t("common.retry") }}</UiButton>
      </template>
    </UiFlash>
    <UiSkeleton v-if="loading && items.length === 0" variant="row" :count="2" />
    <p v-else-if="nothingListed({ rows: items.length, read: loaded, error })" class="manage-note">
      {{ t("projects.noDeletionHistory") }}
    </p>
    <VirtualList
      v-else-if="items.length > 0"
      :items="items"
      :enabled="true"
      fit-viewport
      fit-viewport-to-panel
      fill-available-space
      :estimate-item-height="96"
      :label="t('projects.deletedProjectRecordsList')"
    >
      <template #default="{ item }">
        <UiBoxRow>
          <template #title>
            <time :datetime="item.deletedAt" :title="item.deletedAt">{{ formatDayTime(item.deletedAt) }}</time>
          </template>
          <template #meta
            ><code>{{ item.projectId }}</code></template
          >
          <p v-if="!item.deletedCounts" class="manage-note" data-testid="deletion-unreadable">
            {{ t("unreadable.deletedCounts") }}
          </p>
          <dl v-else class="project-deletion-audit__counts">
            <div
              v-for="entry in countEntries(item.deletedCounts)"
              :key="entry.key"
              class="project-deletion-audit__count"
            >
              <dt>{{ entry.label }}</dt>
              <dd>{{ entry.count }}</dd>
            </div>
          </dl>
        </UiBoxRow>
      </template>
    </VirtualList>
  </UiBox>
</template>

<style scoped>
.project-deletion-audit__counts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-2) var(--space-4);
  margin-top: var(--space-3);
}

.project-deletion-audit__count {
  min-width: 0;
}

.project-deletion-audit__count dt {
  overflow-wrap: anywhere;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.project-deletion-audit__count dd {
  color: var(--fg);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 959px) {
  .project-deletion-audit__counts {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 639px) {
  .project-deletion-audit__counts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
