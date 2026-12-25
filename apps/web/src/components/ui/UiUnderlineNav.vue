<script setup lang="ts" generic="T extends string">
import type { SelectOption } from "./types";
import UiSegmentedControl from "./UiSegmentedControl.vue";

/** A page's tabs: UiSegmentedControl with the spacing a page gives them. */
defineProps<{ items: readonly SelectOption<T>[]; label: string; idPrefix: string }>();
const model = defineModel<T>({ required: true });
</script>

<template>
  <UiSegmentedControl v-model="model" class="ui-underline-nav" :options="items" :label="label" :id-prefix="idPrefix" />
</template>

<style scoped>
.ui-underline-nav {
  margin-bottom: var(--space-6);
}
</style>
