<script setup lang="ts">
import { PhDotsThreeVertical, PhPath } from "@phosphor-icons/vue";
import { useGraphStore } from "../../stores/graph";
import UiActionMenu from "../ui/UiActionMenu.vue";
import { t } from "../../i18n";

/** What the page can do besides reading; it stands in the reader's bar, or in the list's head on a narrow screen. */
const graphStore = useGraphStore();

const items = [{ value: "path" as const, label: t("threads.findConnection"), icon: PhPath }];

function choose(): void {
  graphStore.pathFinderOpen = true;
}
</script>

<template>
  <UiActionMenu
    :label="t('threads.moreActions')"
    :items="items"
    :icon="PhDotsThreeVertical"
    align="end"
    size="sm"
    icon-only
    @select="choose"
  />
</template>
