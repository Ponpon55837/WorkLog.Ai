<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { useProjectDataTransferStore } from "../../stores/project-data-transfer";
import { leftOutText } from "../../utils/labels";
import { totalCount } from "../../utils/project-data-import";
import { t } from "../../i18n";

const { importResult, importResultTakeBack } = storeToRefs(useProjectDataTransferStore());

const listed = (names: readonly string[]) => names.join(t("common.listSeparator"));

const lines = computed(() => {
  const result = importResult.value;
  if (!result) return [];
  const returned = result.selectedProjects.filter(({ id }) => importResultTakeBack.value.includes(id));
  const stayedOut = result.selectedProjects.flatMap(({ name, deletedHere }) =>
    deletedHere ? [t("importPutBack.projectRecords", { name, count: totalCount(deletedHere) })] : [],
  );
  const alone = result.deletedAlone;
  return [
    returned.length > 0 && t("importPutBack.resultReturned", { names: listed(returned.map(({ name }) => name)) }),
    stayedOut.length > 0 && t("importPutBack.resultStayedOut", { names: listed(stayedOut) }),
    totalCount(alone) > 0 && t("importPutBack.aloneOut", { records: leftOutText(alone) }),
  ].filter((line) => line !== false);
});
</script>

<template>
  <ul v-if="lines.length > 0" class="import-put-back-result" data-testid="import-put-back-result">
    <li v-for="line in lines" :key="line">{{ line }}</li>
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
