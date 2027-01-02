<script setup lang="ts">
import { storeToRefs } from "pinia";
import { PhClockCounterClockwise } from "@phosphor-icons/vue";
import type { SessionDetail } from "@work-intelligence/core";
import { useSessionRelations } from "../../composables/useSessionRelations";
import { useSessionsStore } from "../../stores/sessions";
import RelationTree from "./RelationTree.vue";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

const props = defineProps<{ detail: SessionDetail }>();

const { selectedLinks, linksHaveMore, linksError } = storeToRefs(useSessionsStore());
const nodes = useSessionRelations(
  () => props.detail,
  () => selectedLinks.value,
);
</script>

<template>
  <section class="reader-section" data-testid="session-relations">
    <h3>{{ t("session.relations") }}</h3>
    <RelationTree v-if="nodes.length" :icon="PhClockCounterClockwise" :title="detail.session.title" :nodes="nodes" />
    <p
      v-else-if="nothingListed({ rows: nodes.length, read: !linksHaveMore, error: linksError })"
      class="reader-text session-relations__none"
    >
      {{ t("session.noRelations") }}
    </p>
  </section>
</template>

<style scoped>
.session-relations__none {
  color: var(--fg-muted);
}
</style>
