<script setup lang="ts">
import { computed } from "vue";
import type { IconComponent } from "../ui/types";
import UiSelect from "../ui/UiSelect.vue";
import { useProjectOptions } from "../../composables/useProjectOptions";
import { t } from "../../i18n";

/** Project picker fed by the projects store, so the chosen project never narrows what else is listed. */
const props = withDefaults(
  defineProps<{
    label?: string;
    icon?: IconComponent;
    size?: "md" | "sm";
    allLabel?: string;
    scope?: "tracked" | "all";
  }>(),
  { size: "sm", scope: "tracked" },
);

const model = defineModel<string>({ default: "" });

const items = useProjectOptions({
  allLabel: () => props.allLabel ?? t(props.scope === "all" ? "common.allProjects" : "common.allTrackedProjects"),
  scope: () => props.scope,
});
const selectLabel = computed(() => props.label ?? t("common.project"));
</script>

<template>
  <UiSelect v-model="model" :options="items" :label="selectLabel" :icon="icon" :size="size" default-value="" />
</template>
