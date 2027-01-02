<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { PhArrowSquareOut, PhWarning } from "@phosphor-icons/vue";
import type { ProjectRecord, WorkSessionRecord } from "@work-intelligence/core";
import { usePreferencesStore } from "../../stores/preferences";
import { changedPaths } from "../../utils/changed-files";
import { editorFileUrl, editorProtocolLabels } from "../../utils/code-links";
import { changedFileSourceLabels } from "../../utils/labels";
import { ownEntry } from "../../utils/own-entry";
import VirtualList from "../VirtualList.vue";
import ChangeMark from "./ChangeMark.vue";
import { t } from "../../i18n";

const props = defineProps<{
  session: WorkSessionRecord;
  project?: ProjectRecord;
  /** Only the files: the heading above them says where they come from. */
  bare?: boolean;
}>();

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
        provenance?.sources
          .map((source) => ownEntry(changedFileSourceLabels, source, t("common.unknown")))
          .join(" · ") || t("common.noSourceProvided"),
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
      :list-id="session.id"
      :enabled="rows.length > 10"
      :estimate-item-height="32"
      max-height="min(40vh, 400px)"
      :label="t('session.sessionChangedFilesList')"
    >
      <template #default="{ item: row }">
        <div class="changed-files__row" :title="row.sources">
          <ChangeMark v-if="hasStatus" class="changed-files__mark" :status="row.status" />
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
    <p v-if="!rows.length" class="changed-files__empty">
      {{ t(session.unreadable?.includes("changedFiles") ? "unreadable.files" : "session.noFileMetadataProvidedYet") }}
    </p>
  </div>
</template>

<style scoped>
.changed-files__row {
  display: flex;
  align-items: center;
  padding: var(--space-1) 0;
  font-size: var(--text-md);
}

.changed-files__mark {
  margin-right: var(--space-2);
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
