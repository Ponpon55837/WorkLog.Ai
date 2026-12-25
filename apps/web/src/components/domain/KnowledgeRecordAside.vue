<script setup lang="ts">
import { useTemplateRef } from "vue";
import type { KnowledgeRecord } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { knowledgeKindLabels } from "../../utils/labels";
import KnowledgeRecordHistory from "./KnowledgeRecordHistory.vue";
import { t } from "../../i18n";

/** The column beside one Knowledge: its facts, then what was recorded about it. */
defineProps<{ item: KnowledgeRecord }>();

const history = useTemplateRef<InstanceType<typeof KnowledgeRecordHistory>>("history");

function reveal(section: "feedback" | "history"): void {
  void history.value?.reveal(section);
}

defineExpose({ reveal });
</script>

<template>
  <dl class="record-facts">
    <dt>{{ t("common.project") }}</dt>
    <dd>{{ item.projectName ?? item.projectId }}</dd>
    <dt>{{ t("common.kind") }}</dt>
    <dd>{{ knowledgeKindLabels[item.kind] }}</dd>
    <dt>{{ t("knowledge.updatedLabel") }}</dt>
    <dd>
      <time :datetime="item.updatedAt" :title="formatDate(item.updatedAt)">{{ formatRelative(item.updatedAt) }}</time>
    </dd>
  </dl>
  <KnowledgeRecordHistory ref="history" :key="item.id" :knowledge-id="item.id" />
</template>

<style scoped>
.record-facts {
  display: grid;
  gap: var(--space-1);
  margin: 0;
}

.record-facts dt {
  margin-top: var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.record-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
