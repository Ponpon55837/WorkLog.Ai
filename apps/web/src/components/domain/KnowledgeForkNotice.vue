<script setup lang="ts">
import type { KnowledgeForkMark } from "@work-intelligence/core";
import { PhWarning } from "@phosphor-icons/vue";
import { knowledgeRoute } from "../../utils/knowledge-route";
import { t } from "../../i18n";

/** Says that other rules hold beside the one being read, with the way to where that is decided. */
defineProps<{ projectId: string; mark: KnowledgeForkMark }>();
</script>

<template>
  <div class="reader-caution" data-testid="knowledge-fork-notice">
    <PhWarning :size="18" aria-hidden="true" />
    <p>
      {{ t("knowledge.fork.others", { count: mark.total }) }}
      <RouterLink :to="knowledgeRoute(projectId, mark.sourceId)">{{ t("knowledge.fork.decide") }}</RouterLink>
    </p>
  </div>
</template>
