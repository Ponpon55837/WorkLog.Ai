<script setup lang="ts">
import { ref } from "vue";
import { PhCaretRight } from "@phosphor-icons/vue";
import type { RelationNode } from "../../composables/useSessionRelations";
import UiIconButton from "../ui/UiIconButton.vue";
import { t } from "../../i18n";

/** The records hanging under one, each with its own folded branch when it leads further. */
defineProps<{ nodes: readonly RelationNode[] }>();

const grown = ref(new Set<string>());

function toggle(key: string): void {
  if (!grown.value.delete(key)) grown.value.add(key);
}
</script>

<template>
  <ul class="relation-branch">
    <li v-for="node in nodes" :key="node.key">
      <div class="relation-branch__leaf">
        <RouterLink :to="node.to" :title="node.hint" :data-testid="node.testid">
          <component :is="node.icon" :size="18" aria-hidden="true" />
          <span
            >{{ node.title }}<small>{{ node.relation }}</small></span
          >
        </RouterLink>
        <UiIconButton
          v-if="node.nodes?.length"
          class="relation-branch__grow"
          :icon="PhCaretRight"
          :label="t('session.growRelations', { title: node.title })"
          :aria-expanded="grown.has(node.key)"
          @click="toggle(node.key)"
        />
      </div>
      <RelationBranch v-if="node.nodes && grown.has(node.key)" :nodes="node.nodes" />
    </li>
  </ul>
</template>

<style scoped>
.relation-branch {
  margin: 0 0 0 var(--space-4);
  padding: 0;
  list-style: none;
}

.relation-branch li {
  position: relative;
  padding-left: var(--space-6);
}

/* One elbow from the line above down to each record, and the line on to the next. */
.relation-branch li::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: var(--space-4);
  height: 24px;
  border: solid var(--border);
  border-width: 0 0 1px 1px;
  border-bottom-left-radius: var(--radius-sm);
}

.relation-branch li:not(:last-child)::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-left: 1px solid var(--border);
}

.relation-branch__leaf {
  display: flex;
  align-items: center;
  min-height: 48px;
}

.relation-branch a {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr);
  column-gap: var(--space-3);
  align-items: center;
  min-width: 0;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  color: var(--fg);
}

.relation-branch a:hover {
  background: color-mix(in srgb, var(--fg) 8%, transparent);
  text-decoration: none;
}

.relation-branch a svg {
  justify-self: center;
  color: var(--fg-muted);
}

.relation-branch small {
  display: block;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.relation-branch__grow :deep(svg) {
  transition: transform var(--duration-fast) var(--ease-out);
}

.relation-branch__grow[aria-expanded="true"] :deep(svg) {
  transform: rotate(90deg);
}
</style>
