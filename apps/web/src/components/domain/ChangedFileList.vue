<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { PhArrowSquareOut } from "@phosphor-icons/vue";
import type { ChangedFileChangeStatus, ProjectRecord, WorkSessionRecord } from "@work-intelligence/core";
import { usePreferencesStore } from "../../stores/preferences";
import { editorFileUrl, editorProtocolLabels } from "../../utils/code-links";
import { changedFileChangeStatusLabels, changedFileSourceLabels } from "../../utils/labels";
import VirtualList from "../VirtualList.vue";
import { t } from "../../i18n";

const props = defineProps<{
  session: WorkSessionRecord;
  project?: ProjectRecord;
  /** Only the paths: no source of each, no note, no mark for a change nothing was said about. */
  plain?: boolean;
}>();

const statusLetter: Record<ChangedFileChangeStatus, string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

const { editor } = storeToRefs(usePreferencesStore());

const rows = computed(() => {
  const changes = new Map(props.session.changedFileChanges.map((change) => [change.path, change]));
  const renamedFrom = new Set(
    props.session.changedFileChanges.flatMap((change) => (change.previousPath ? [change.previousPath] : [])),
  );
  return props.session.changedFiles
    .filter((path) => !renamedFrom.has(path))
    .map((path) => {
      const change = changes.get(path);
      const provenance = props.session.changedFilesProvenance.find((item) => item.path === path);
      return {
        path,
        status: change?.status,
        previousPath: change?.previousPath,
        sources:
          provenance?.sources.map((source) => changedFileSourceLabels[source]).join(" · ") ||
          t("common.noSourceProvided"),
        editorUrl:
          props.project?.status === "tracked" && change?.status !== "deleted"
            ? editorFileUrl(editor.value, props.project.rootPath, path)
            : undefined,
      };
    });
});
</script>

<template>
  <div class="changed-files">
    <VirtualList
      :items="rows"
      :enabled="rows.length > 10"
      :estimate-item-height="40"
      max-height="min(40vh, 400px)"
      :label="t('session.sessionChangedFilesList')"
    >
      <template #default="{ item: row }">
        <div class="changed-files__row">
          <span
            v-if="!plain || row.status"
            :class="['changed-files__badge', row.status && `is-${row.status}`]"
            :title="row.status ? changedFileChangeStatusLabels[row.status] : t('session.changeTypeNotProvided')"
            ><span aria-hidden="true">{{ row.status ? statusLetter[row.status] : "·" }}</span
            ><span class="sr-only">{{
              row.status ? changedFileChangeStatusLabels[row.status] : t("session.changeTypeNotProvided")
            }}</span></span
          >
          <code class="changed-files__path"
            >{{ row.path
            }}<span v-if="row.previousPath" class="changed-files__prev"> ← {{ row.previousPath }}</span></code
          >
          <span v-if="!plain" class="changed-files__source">{{ row.sources }}</span>
          <a
            v-if="row.editorUrl"
            class="changed-files__open"
            :href="row.editorUrl"
            rel="noopener noreferrer"
            :aria-label="t('session.openIn', { value: editorProtocolLabels[editor], path: row.path })"
            :title="t('session.openIn', { value: editorProtocolLabels[editor], path: row.path })"
            data-testid="open-in-editor"
            ><PhArrowSquareOut :size="16" aria-hidden="true"
          /></a>
        </div>
      </template>
    </VirtualList>
    <p v-if="!rows.length" class="changed-files__empty">{{ t("session.noFileMetadataProvidedYet") }}</p>
    <p v-if="!plain" class="changed-files__note">{{ t("session.changedFilesAreNotGit") }}</p>
  </div>
</template>

<style scoped>
.changed-files {
  container: changed-files / inline-size;
}

.changed-files__open {
  display: inline-flex;
  padding: var(--space-1);
  color: var(--accent);
}

.changed-files__row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-3);
  border-top: 1px solid var(--border-muted);
}

.changed-files__row:first-child {
  border-top: 0;
}

.changed-files__row:hover {
  background: color-mix(in srgb, var(--bg-muted) 55%, var(--bg-surface));
}

.changed-files__badge {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 600;
}

.changed-files__badge.is-added {
  border-color: var(--success);
  color: var(--success);
}
.changed-files__badge.is-modified {
  border-color: var(--attention);
  color: var(--attention);
}
.changed-files__badge.is-deleted {
  border-color: var(--danger);
  color: var(--danger);
}
.changed-files__badge.is-renamed {
  border-color: var(--done);
  color: var(--done);
}

.changed-files__path {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.changed-files__prev {
  color: var(--fg-muted);
}

.changed-files__source,
.changed-files__empty,
.changed-files__note {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.changed-files__source {
  flex: 0 0 auto;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

/* Beside a record the column is narrow: the sources take the line under the path. */
@container changed-files (max-width: 519px) {
  .changed-files__row {
    flex-wrap: wrap;
  }

  .changed-files__path {
    flex-basis: calc(100% - 64px);
  }

  .changed-files__source {
    order: 1;
    flex-basis: 100%;
    padding-left: 24px;
    text-align: left;
  }
}

.changed-files__empty,
.changed-files__note {
  padding: 6px var(--space-3);
}

.changed-files__note {
  border-top: 1px solid var(--border-muted);
  color: var(--fg-muted);
}
</style>
