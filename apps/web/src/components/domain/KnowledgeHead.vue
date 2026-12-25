<script setup lang="ts" generic="T extends string">
import PageHeader from "../layout/PageHeader.vue";
import UiUnderlineNav from "../ui/UiUnderlineNav.vue";
import type { SelectOption } from "../ui/types";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import { t } from "../../i18n";

/** The head of a Knowledge list column: the title, the project choice and the tabs. */
defineProps<{ tabs: readonly SelectOption<T>[] }>();
const tab = defineModel<T>("tab", { required: true });
const projectId = defineModel<string>("projectId", { required: true });
</script>

<template>
  <PageHeader class="knowledge-head">
    <template #actions><ProjectFilterSelect v-model="projectId" /></template>
  </PageHeader>
  <UiUnderlineNav v-model="tab" :items="tabs" :label="t('knowledge.workKnowledgeTabs')" id-prefix="knowledge" />
</template>

<style scoped>
/* The head sits in a narrow column: the project choice stays beside the title. */
.knowledge-head :deep(.page-header__copy) {
  flex-basis: 0;
}

.knowledge-head :deep(.page-header__actions) {
  flex: 0 1 auto;
}

/* The three tabs and their counts fit the list column without scrolling. */
.knowledge-head ~ :deep(.ui-underline-nav .ui-underline-nav__track) {
  gap: var(--space-1);
}

.knowledge-head ~ :deep(.ui-underline-nav button) {
  padding: 0 var(--space-1);
}
</style>
