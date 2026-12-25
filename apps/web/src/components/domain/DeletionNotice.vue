<script setup lang="ts">
import { RouterLink } from "vue-router";
import { storeToRefs } from "pinia";
import UiFlash from "../ui/UiFlash.vue";
import { useProjectsStore } from "../../stores/projects";
import { withRewriteNote } from "../../utils/format";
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
    <template #actions>
      <RouterLink :to="{ name: 'projects', params: { tab: 'backup' } }">{{
        t("projects.goToBackupManagement")
      }}</RouterLink>
    </template>
  </UiFlash>
</template>
