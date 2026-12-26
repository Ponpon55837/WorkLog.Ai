<script setup lang="ts">
import type { RelationNode } from "../../composables/useSessionRelations";
import type { IconComponent } from "../ui/types";
import RelationBranch from "./RelationBranch.vue";

/** The record being read, and hanging under it the records it leads to. */
defineProps<{ icon: IconComponent; title: string; nodes: readonly RelationNode[] }>();
</script>

<template>
  <div class="relation-tree">
    <p class="relation-tree__root">
      <component :is="icon" :size="18" aria-hidden="true" /><span>{{ title }}</span>
    </p>
    <RelationBranch :nodes="nodes" />
  </div>
</template>

<style scoped>
.relation-tree {
  font-size: var(--text-md);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.relation-tree__root {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 40px;
  margin: 0;
  color: var(--fg-muted);
}

.relation-tree__root svg {
  flex: none;
}
</style>
