<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { useProjectDataTransferStore } from "../../stores/project-data-transfer";
import { deletedAloneText } from "../../utils/labels";
import { deletedAlone, hasDeletedRows } from "../../utils/project-data-import";
import { t } from "../../i18n";

const { importResult, importResultTakeBack } = storeToRefs(useProjectDataTransferStore());

const lines = computed(() => {
  const result = importResult.value;
  if (!result) return [];
  const projects = result.selectedProjects;
  const returned = namesOf(projects.filter(({ id }) => importResultTakeBack.value.includes(id)));
  const stayedOut = namesOf(projects.filter(({ deletedHere }) => deletedHere));
  return [
    returned && t("importPutBack.resultReturned", { names: returned }),
    stayedOut && t("importPutBack.resultStayedOut", { names: stayedOut }),
    deletedAloneText(deletedAlone(result)),
    hasDeletedRows(result) && t("importPutBack.resultConflictsInclude"),
  ].filter(Boolean);
});

function namesOf(projects: ReadonlyArray<{ name: string }>): string {
  return projects.map(({ name }) => name).join(t("common.listSeparator"));
}
</script>

<template>
  <ul v-if="lines.length > 0" class="import-put-back-result" data-testid="import-put-back-result">
    <li v-for="line in lines" :key="String(line)">{{ line }}</li>
  </ul>
</template>

<style scoped>
.import-put-back-result {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}
</style>
