<script setup lang="ts" generic="T extends string">
import PageHeader from "../layout/PageHeader.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import type { SelectOption } from "../ui/types";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import { t } from "../../i18n";

/** The head of a Knowledge list column: the title, the project choice and the tabs. */
defineProps<{ tabs: readonly SelectOption<T>[] }>();
const tab = defineModel<T>("tab", { required: true });
const projectId = defineModel<string>("projectId", { required: true });
</script>

<template>
  <PageHeader class="knowledge-head" :title="t('nav.knowledge')">
    <template #actions><ProjectFilterSelect v-model="projectId" /></template>
  </PageHeader>
  <UiSegmentedControl v-model="tab" :options="tabs" :label="t('knowledge.workKnowledgeTabs')" id-prefix="knowledge" />
</template>

<style scoped>
/* The head sits in a narrow column: the project choice stays beside the title. */
.knowledge-head :deep(.page-header__copy) {
  flex-basis: 0;
}

.knowledge-head :deep(.page-header__actions) {
  flex: 0 1 auto;
}

.knowledge-head ~ :deep(.ui-segmented--tabs) {
  margin-bottom: var(--space-2);
}

/* Three tabs of one width inside the list column; a longer label takes what it needs from the others. */
.knowledge-head ~ :deep(.ui-segmented--tabs button) {
  flex: 1 1 0;
  min-width: max-content;
  padding: 0 var(--space-1);
}
</style>
