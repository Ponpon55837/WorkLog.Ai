<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { PhArrowSquareOut, PhWarning } from "@phosphor-icons/vue";
import type { ChangedFileChangeStatus, ProjectRecord, WorkSessionRecord } from "@work-intelligence/core";
import { usePreferencesStore } from "../../stores/preferences";
import { changedPaths } from "../../utils/changed-files";
import { editorFileUrl, editorProtocolLabels } from "../../utils/code-links";
import { changedFileChangeStatusLabels, changedFileSourceLabels } from "../../utils/labels";
import VirtualList from "../VirtualList.vue";
import { t } from "../../i18n";

const props = defineProps<{
  session: WorkSessionRecord;
  project?: ProjectRecord;
  /** Only the files: the heading above them says where they come from. */
  bare?: boolean;
}>();

const statusLetter: Record<ChangedFileChangeStatus, string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

const { editor } = storeToRefs(usePreferencesStore());

const rows = computed(() => {
  const changes = new Map(props.session.changedFileChanges.map((change) => [change.path, change]));
  return changedPaths(props.session).map((path) => {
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

// Without any change type there is no column for one, rather than a row of empty boxes.
const hasStatus = computed(() => rows.value.some((row) => row.status));
</script>

<template>
  <div>
    <p v-if="!bare" class="reader-caution">
      <PhWarning :size="18" aria-hidden="true" />{{ t("session.changedFilesAreNotGit") }}
    </p>
    <VirtualList
      :items="rows"
      :enabled="rows.length > 10"
      :estimate-item-height="32"
      max-height="min(40vh, 400px)"
      :label="t('session.sessionChangedFilesList')"
    >
      <template #default="{ item: row }">
        <div class="changed-files__row" :title="row.sources">
          <span
            v-if="hasStatus"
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
          <span class="sr-only">{{ row.sources }}</span>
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
  </div>
</template>

<style scoped>
.changed-files__row {
  display: flex;
  align-items: center;
  padding: var(--space-1) 0;
  font-size: var(--text-md);
}

.changed-files__badge {
  display: grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-right: var(--space-2);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  color: var(--fg-muted);
  font: 600 var(--text-sm) / 1 var(--font-mono);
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

.changed-files__prev,
.changed-files__empty {
  color: var(--fg-muted);
}

.changed-files__open {
  display: inline-flex;
  margin-block: calc(-1 * var(--space-1));
  padding: var(--space-1);
  color: var(--accent);
}
</style>
