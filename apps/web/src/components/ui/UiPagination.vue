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
  /** The sizes offered, when not the usual ones. */
  pageSizes?: readonly ListPageSize[];
}>();
const emit = defineEmits<{ page: [page: number] }>();
const pageSize = defineModel<ListPageSize>("pageSize", { required: true });
const root = ref<HTMLElement | null>(null);

const sizeOptions = computed(() =>
  (props.pageSizes ?? listPageSizeOptions.map((option) => option.value)).map((value) => ({
    value,
    label: value === "all" ? t("ui.perPageAll") : t("ui.perPageOption", { size: value }),
  })),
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
  <div ref="root" class="ui-pagination">
    <UiSelect v-model="pageSize" :options="sizeOptions" :label="sizeLabel" size="sm" />
    <span class="ui-pagination__end">
      <span class="ui-pagination__summary">
        {{ t("ui.showingOf", { from: pageInfo.from, to: pageInfo.to, total: pageInfo.total }) }}
        <span v-if="pageInfo.truncated"> {{ t("ui.allIsCappedAtPer", { pageSize: pageInfo.pageSize }) }}</span>
      </span>
      <span v-if="pageInfo.totalPages > 1" class="ui-pagination__pages">
        <UiButton
          size="sm"
          :icon="PhCaretLeft"
          icon-only
          :label="t('ui.previousPage')"
          data-repeat="previous-page"
          :disabled="!pageInfo.hasPrevious"
          @click="goTo(pageInfo.page - 1)"
        />
        <UiButton
          size="sm"
          :icon="PhCaretRight"
          icon-only
          :label="t('ui.nextPage')"
          data-repeat="next-page"
          :disabled="!pageInfo.hasNext"
          @click="goTo(pageInfo.page + 1)"
        />
      </span>
    </span>
  </div>
</template>

<style scoped>
.ui-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  padding: 0 var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* The agreed pager's choice is 96px, whatever the fonts make its words; a longer choice may still take more. */
.ui-pagination > .ui-select {
  min-width: 96px;
}

.ui-pagination__end {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-left: auto;
}

.ui-pagination__pages {
  display: inline-flex;
  gap: var(--space-1);
}
</style>
