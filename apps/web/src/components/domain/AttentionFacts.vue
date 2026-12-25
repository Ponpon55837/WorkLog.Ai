<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import type { AttentionItem } from "@work-intelligence/core";
import { useProjectsStore } from "../../stores/projects";
import { formatDate, formatPointerTime } from "../../utils/format";
import { t } from "../../i18n";

/** Where a pointer comes from and when it last changed; known from the pointer alone. */
const props = defineProps<{ item: AttentionItem }>();

const { projects } = storeToRefs(useProjectsStore());

const projectName = computed(
  () =>
    props.item.projectName ||
    projects.value.find((project) => project.id === props.item.projectId)?.name ||
    t("common.allTrackedProjects"),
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
        <time :datetime="item.updatedAt" :title="formatDate(item.updatedAt)">{{
          formatPointerTime(item.updatedAt, true)
        }}</time>
      </dd>
    </div>
    <div v-if="(item.count ?? 1) > 1">
      <dt>{{ t("attention.countLabel") }}</dt>
      <dd>{{ item.count }}</dd>
    </div>
    <div v-if="item.preference?.snoozedUntil">
      <dt>{{ t("attention.snoozedLabel") }}</dt>
      <dd>{{ formatDate(item.preference.snoozedUntil) }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.attention-facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-8);
  margin: 0;
  overflow-wrap: anywhere;
}

.attention-facts dt {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention-facts dd {
  margin: 0;
}
</style>
