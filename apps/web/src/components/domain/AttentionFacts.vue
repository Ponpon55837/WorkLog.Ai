<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import type { AttentionItem } from "@work-intelligence/core";
import { useAttentionDetailStore } from "../../stores/attention-detail";
import { useProjectsStore } from "../../stores/projects";
import { formatDate, formatDayTime } from "../../utils/format";
import { t } from "../../i18n";

/** Where a pointer comes from and when it last changed; known from the pointer alone. */
const props = defineProps<{ item: AttentionItem }>();

const { projects } = storeToRefs(useProjectsStore());
const { answer } = storeToRefs(useAttentionDetailStore());

// Where a piece of knowledge applies is read with its record; only that record's answer counts.
const paths = computed(() =>
  answer.value?.kind === "knowledge" && answer.value.knowledge.id === props.item.sourceId
    ? answer.value.knowledge.appliesTo
    : undefined,
);

const projectName = computed(
  () =>
    props.item.projectName ||
    projects.value.find((project) => project.id === props.item.projectId)?.name ||
    t("common.allProjects"),
);
// What a person is asked about was raised at a time; a record that already existed was updated.
const timeLabel = computed(() =>
  props.item.kind === "decision" || props.item.kind === "outstanding"
    ? t("attention.raisedLabel")
    : t("attention.updatedLabel"),
);
</script>

<template>
  <dl class="attention-facts" data-testid="attention-facts">
    <div>
      <dt>{{ t("common.project") }}</dt>
      <dd>{{ projectName }}</dd>
    </div>
    <div>
      <dt>{{ timeLabel }}</dt>
      <dd>
        <time :datetime="item.updatedAt" :title="formatDate(item.updatedAt)">{{ formatDayTime(item.updatedAt) }}</time>
      </dd>
    </div>
    <div v-if="(item.count ?? 1) > 1">
      <dt>{{ t("attention.countLabel") }}</dt>
      <dd>{{ item.count }}</dd>
    </div>
    <div v-if="paths">
      <dt>{{ t("knowledge.appliesToPaths") }}</dt>
      <dd v-for="pattern in paths" :key="pattern">
        <code>{{ pattern }}</code>
      </dd>
      <dd v-if="!paths.length">{{ t("attention.detail.noPaths") }}</dd>
    </div>
    <div v-if="item.preference?.snoozedUntil">
      <dt>{{ t("attention.snoozedLabel") }}</dt>
      <dd>{{ formatDate(item.preference.snoozedUntil) }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.attention-facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: var(--space-4);
  margin: 0;
  overflow-wrap: anywhere;
}

.attention-facts dt {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention-facts time {
  display: block;
}

.attention-facts dd {
  margin: 0;
}
</style>
