<script setup lang="ts">
import { storeToRefs } from "pinia";
import { PhClockCounterClockwise } from "@phosphor-icons/vue";
import type { SessionDetail } from "@work-intelligence/core";
import { useSessionRelations } from "../../composables/useSessionRelations";
import { useSessionsStore } from "../../stores/sessions";
import RelationTree from "./RelationTree.vue";
import { t } from "../../i18n";

const props = defineProps<{ detail: SessionDetail }>();

const { selectedLinks } = storeToRefs(useSessionsStore());
const nodes = useSessionRelations(
  () => props.detail,
  () => selectedLinks.value,
);
</script>

<template>
  <section class="reader-section" data-testid="session-relations">
    <h3>{{ t("session.relations") }}</h3>
    <RelationTree v-if="nodes.length" :icon="PhClockCounterClockwise" :title="detail.session.title" :nodes="nodes" />
    <p v-else class="reader-text session-relations__none">{{ t("session.noRelations") }}</p>
  </section>
</template>

<style scoped>
.session-relations__none {
  color: var(--fg-muted);
}
</style>
