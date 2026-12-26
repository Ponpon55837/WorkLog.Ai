<script setup lang="ts">
import { computed } from "vue";
import type { ProjectDataTable } from "@work-intelligence/core";
import { formatDate } from "../../utils/format";
import { projectDataTableLabels } from "../../utils/labels";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import VirtualList from "../VirtualList.vue";
import { t } from "../../i18n";

export type ImportSide = "file" | "local";
/** One question of the import preview: rows whose two copies have no order and that are answered together. */
export interface ImportQuestion {
  keys: string[];
  table: ProjectDataTable;
  title: string;
  fileUpdatedAt: string;
  localUpdatedAt: string;
}

const props = defineProps<{ questions: readonly ImportQuestion[] }>();
/** key -> side; a key that is not in it stays as it is here and is asked again by the next import. */
const choices = defineModel<Record<string, ImportSide>>({ required: true });

/** Above this the list scrolls, so the questions are no longer all in view at once. */
const ALL_IN_VIEW = 4;
const offersAll = computed(() => props.questions.length > ALL_IN_VIEW);
const sides = computed(() => [
  { value: "file" as const, label: t("projects.useFileCopy") },
  { value: "local" as const, label: t("projects.keepLocalCopy") },
]);
const groups = computed(() => {
  const later = (question: ImportQuestion) => Date.parse(question.fileUpdatedAt) > Date.parse(question.localUpdatedAt);
  return [
    { id: "file", label: t("projects.fileCopyUpdatedLater"), questions: props.questions.filter(later) },
    {
      id: "local",
      label: t("projects.localCopyUpdatedLater"),
      questions: props.questions.filter((each) => !later(each)),
    },
  ].filter((group) => group.questions.length > 0);
});
const chosen = computed(() => {
  const of = (side: ImportSide) => props.questions.filter((question) => sideOf(question) === side).length;
  return { file: of("file"), local: of("local"), open: props.questions.filter((each) => !sideOf(each)).length };
});

function sideOf(question: ImportQuestion): ImportSide | undefined {
  return choices.value[question.keys[0] ?? ""];
}

/** The one way to answer, for one question or for all of a group. */
function choose(questions: readonly ImportQuestion[], side: ImportSide): void {
  const keys = questions.flatMap((question) => question.keys);
  choices.value = { ...choices.value, ...Object.fromEntries(keys.map((key) => [key, side])) };
}
</script>

<template>
  <section class="import-questions" data-testid="project-import-questions">
    <h3 class="import-questions__title">{{ t("projects.undecidedTitle", { count: questions.length }) }}</h3>
    <p class="import-questions__hint">{{ t("projects.undecidedHint") }}</p>
    <div v-for="group in groups" :key="group.id" class="import-questions__group">
      <div class="import-questions__head">
        <h4>{{ t("projects.questionGroup", { label: group.label, count: group.questions.length }) }}</h4>
        <div v-if="offersAll" class="import-questions__all">
          <UiButton size="sm" @click="choose(group.questions, 'file')">{{
            t("projects.useFileCopyForAll", { count: group.questions.length })
          }}</UiButton>
          <UiButton size="sm" @click="choose(group.questions, 'local')">{{
            t("projects.keepLocalCopyForAll", { count: group.questions.length })
          }}</UiButton>
        </div>
      </div>
      <VirtualList
        :items="group.questions"
        :item-key="(question) => question.keys[0] ?? ''"
        :enabled="group.questions.length > ALL_IN_VIEW"
        :estimate-item-height="68"
        max-height="min(40vh, 280px)"
        :label="group.label"
      >
        <template #default="{ item }">
          <UiBoxRow :title="item.title" wrap-trailing>
            <p class="import-questions__meta">
              {{
                t("projects.questionMeta", {
                  table: projectDataTableLabels[item.table],
                  file: formatDate(item.fileUpdatedAt),
                  local: formatDate(item.localUpdatedAt),
                })
              }}
            </p>
            <template #trailing>
              <UiSegmentedControl
                size="sm"
                :label="t('projects.whichCopyToKeep', { title: item.title })"
                :options="sides"
                :model-value="(sideOf(item) ?? '') as ImportSide"
                @update:model-value="choose([item], $event)"
              />
            </template>
          </UiBoxRow>
        </template>
      </VirtualList>
    </div>
    <div class="import-questions__summary" role="status" data-testid="project-import-questions-summary">
      <p>{{ t("projects.questionsChosen", chosen) }}</p>
      <UiButton v-if="chosen.file + chosen.local > 0" size="sm" @click="choices = {}">{{
        t("projects.clearChoices")
      }}</UiButton>
    </div>
    <p v-if="chosen.file + chosen.local > 0" class="import-questions__hint">
      {{ t("projects.replacedCopyHint") }}
    </p>
  </section>
</template>

<style scoped>
.import-questions {
  margin-top: var(--space-4);
}

.import-questions__title {
  font-size: var(--text-md);
}

.import-questions__hint {
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* Not the row's own meta line: that is cut on a phone, and the second time is what one compares. */
.import-questions__meta {
  margin-top: 2px;
  color: var(--fg-muted);
  font-size: var(--text-xs);
}

.import-questions__group {
  margin-top: var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.import-questions__head,
.import-questions__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.import-questions__head {
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--border);
}

.import-questions__head h4 {
  font-size: var(--text-sm);
}

.import-questions__all {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.import-questions__summary {
  margin-top: var(--space-3);
  font-size: var(--text-sm);
}
</style>
