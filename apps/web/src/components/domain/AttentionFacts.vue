<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import type { AttentionItem } from "@work-intelligence/core";
import { useAttentionDetailStore } from "../../stores/attention-detail";
import { useProjectsStore } from "../../stores/projects";
import RecordFacts from "./RecordFacts.vue";
import { formatCount, formatDate } from "../../utils/format";
import { datedFact, type RecordFact } from "../../utils/record-facts";
import { t } from "../../i18n";

/** Where a pointer comes from and when it last changed; known from the pointer alone. */
const props = defineProps<{ item: AttentionItem; placement: "under" | "beside" }>();

const projectsStore = useProjectsStore();
const { projects } = storeToRefs(projectsStore);
const { answer } = storeToRefs(useAttentionDetailStore());

// Where a piece of knowledge applies is read with its record; only that record's answer counts.
const paths = computed(() =>
  answer.value?.kind === "knowledge" && answer.value.knowledge.id === props.item.sourceId
    ? answer.value.knowledge.appliesTo
    : undefined,
);

const projectName = computed(() => {
  const name = props.item.projectName || projects.value.find((project) => project.id === props.item.projectId)?.name;
  return projectsStore.displayName(props.item.projectId ?? "", name || t("common.allProjects"));
});
// What a person is asked about was raised at a time; a record that already existed was updated.
const timeLabel = computed(() =>
  props.item.kind === "decision" || props.item.kind === "outstanding"
    ? t("attention.raisedLabel")
    : t("attention.updatedLabel"),
);
const facts = computed<RecordFact[]>(() => {
  const { count = 1, preference, undetermined, updatedAt } = props.item;
  return [
    { label: t("common.project"), text: projectName.value },
    datedFact(timeLabel.value, updatedAt),
    ...(count > 1 ? [{ label: t("attention.countLabel"), text: String(count) }] : []),
    ...(paths.value
      ? [
          {
            label: t("knowledge.appliesToPaths"),
            text: t("attention.detail.noPaths"),
            code: paths.value,
          },
        ]
      : []),
    ...(preference?.snoozedUntil
      ? [{ label: t("attention.snoozedLabel"), text: formatDate(preference.snoozedUntil) }]
      : []),
    ...(undetermined ? [{ label: t("attention.relatedLabel"), text: undeterminedText(undetermined) }] : []),
  ];
});

/** `pending`: the server cannot count them yet, so no number is made up. */
function undeterminedText(count: NonNullable<AttentionItem["undetermined"]>): string {
  return count === "pending"
    ? t("attention.relatedUndetermined")
    : t("attention.relatedUndeterminedCount", { count: formatCount(count) });
}
</script>

<template>
  <RecordFacts :facts="facts" :placement="placement" data-testid="attention-facts" />
</template>
