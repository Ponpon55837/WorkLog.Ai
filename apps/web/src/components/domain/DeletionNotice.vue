<script setup lang="ts">
import { RouterLink } from "vue-router";
import { storeToRefs } from "pinia";
import UiFlash from "../ui/UiFlash.vue";
import { useProjectsStore } from "../../stores/projects";
import { formatCount, undeterminedReportsNote, withRewriteNote } from "../../utils/format";
import { t } from "../../i18n";

/** Stays until dismissed: the deleted project's backup, and whether the content left the database file. */
const projectsStore = useProjectsStore();
const { deletionNotice } = storeToRefs(projectsStore);
</script>

<template>
  <UiFlash
    v-if="deletionNotice"
    tone="attention"
    :title="t('projects.projectDataDeletedTheBackup')"
    dismissible
    @dismiss="projectsStore.dismissDeletionNotice"
  >
    {{
      withRewriteNote(
        t("projects.thePreDeletionBackupOf", {
          projectName: deletionNotice.projectName,
          backupFileName: deletionNotice.backupFileName,
        }),
        deletionNotice.fileRewritten,
      )
    }}
    <p v-if="deletionNotice.keptByRestore" data-testid="deletion-kept-by-restore">
      {{
        t("projects.keptByRestoreMayHoldProject", {
          count: formatCount(deletionNotice.keptByRestore.count),
          folder: deletionNotice.keptByRestore.folder,
        })
      }}
    </p>
    <p v-if="deletionNotice.undeterminedReports" data-testid="deletion-undetermined-reports">
      {{ undeterminedReportsNote(deletionNotice.undeterminedReports) }}
    </p>
    <template #actions>
      <RouterLink :to="{ name: 'projects', params: { tab: 'backup' } }">{{
        t("projects.goToBackupManagement")
      }}</RouterLink>
    </template>
  </UiFlash>
</template>
