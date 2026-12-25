<script setup lang="ts">
import { computed, ref } from "vue";
import { PhCaretLeft, PhCaretRight } from "@phosphor-icons/vue";
import type { PageInfo } from "@work-intelligence/core";
import { listPageSizeOptions, type ListPageSize } from "../../utils/labels";
import UiButton from "./UiButton.vue";
import UiSelect from "./UiSelect.vue";
import { t } from "../../i18n";

const props = defineProps<{
  pageInfo: PageInfo;
  sizeLabel: string;
  pageSizeOptions?: readonly { value: ListPageSize; label: string }[];
  /** One line for a narrow column: the step buttons show only their arrows. */
  compact?: boolean;
}>();
const emit = defineEmits<{ page: [page: number] }>();
const pageSize = defineModel<ListPageSize>("pageSize", { required: true });
const root = ref<HTMLElement | null>(null);

const sizeOptions = computed(
  () => props.pageSizeOptions ?? listPageSizeOptions.map((option) => ({ value: option.value, label: option.label })),
);

function goTo(page: number): void {
  emit("page", page);
  const list = root.value?.closest<HTMLElement>(".ui-box");
  const scroller = list?.closest<HTMLElement>("main");
  if (list && scroller && list.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
    list.scrollIntoView({ block: "start" });
  }
}
</script>

<template>
  <div ref="root" :class="['ui-pagination', { 'ui-pagination--compact': compact }]">
    <span class="ui-pagination__summary">
      {{ t("ui.showingOf", { from: pageInfo.from, to: pageInfo.to, total: pageInfo.total }) }}
      <span v-if="pageInfo.truncated"> {{ t("ui.allIsCappedAtPer", { pageSize: pageInfo.pageSize }) }}</span>
    </span>
    <span class="ui-pagination__size">
      <template v-if="!compact">{{ t("ui.perPage") }}</template>
      <UiSelect v-model="pageSize" :options="sizeOptions" :label="sizeLabel" size="sm" />
    </span>
    <span v-if="pageInfo.totalPages > 1" class="ui-pagination__pages">
      <UiButton
        size="sm"
        :icon="PhCaretLeft"
        :icon-only="compact"
        :label="t('ui.previousPage')"
        :disabled="!pageInfo.hasPrevious"
        @click="goTo(pageInfo.page - 1)"
      />
      <span v-if="compact" :title="t('ui.page', { page: pageInfo.page, totalPages: pageInfo.totalPages })"
        >{{ pageInfo.page }} / {{ pageInfo.totalPages }}</span
      >
      <span v-else>{{ t("ui.page", { page: pageInfo.page, totalPages: pageInfo.totalPages }) }}</span>
      <UiButton
        size="sm"
        :icon="compact ? PhCaretRight : undefined"
        :trailing-icon="compact ? undefined : PhCaretRight"
        :icon-only="compact"
        :label="t('ui.nextPage')"
        :disabled="!pageInfo.hasNext"
        @click="goTo(pageInfo.page + 1)"
      />
    </span>
  </div>
</template>

<style scoped>
.ui-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
  width: 100%;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-pagination__size,
.ui-pagination__pages {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.ui-pagination__summary {
  flex: 1 1 auto;
}

.ui-pagination--compact {
  gap: var(--space-2);
}
</style>
