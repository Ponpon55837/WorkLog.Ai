<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ProjectRecord } from "@work-intelligence/core";
import { useDialogSave } from "../../composables/useDialogSave";
import { useDraftBaseline, useDraftGuard } from "../../composables/useDraftGuard";
import { useToast } from "../../composables/useToast";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { errorMessage } from "../../utils/format";
import { TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import UiTextarea from "../ui/UiTextarea.vue";
import { useProjectsStore } from "../../stores/projects";
import { t } from "../../i18n";

const props = defineProps<{ open: boolean; projects: readonly ProjectRecord[]; defaultProjectId?: string }>();
const emit = defineEmits<{ close: [] }>();

const slugPattern = /^[a-z0-9][a-z0-9-]{1,39}$/;

const projectsStore = useProjectsStore();
const pagesStore = useKnowledgePagesStore();
const { showToast } = useToast();
const { saving, closeWanted, error, close, save } = useDialogSave(() => emit("close"));

const form = ref({ slug: "", title: "", question: "" });
const projectId = ref("");

const { requestClose } = useDraftGuard({
  dirty: useDraftBaseline(
    () => props.open,
    () => [form.value, projectId.value],
  ),
  discard: close,
  busy: () => saving.value,
  subject: ["project"],
});

const project = computed(() => props.projects.find((item) => item.id === projectId.value));
const projectOptions = computed(() => [
  { value: "", label: t("knowledge.chooseProject") },
  ...props.projects.map((item) => ({ value: item.id, label: projectsStore.displayName(item.id, item.name) })),
]);

function initialProjectId(): string {
  const preferred = props.projects.find((item) => item.id === props.defaultProjectId);
  return (preferred ?? (props.projects.length === 1 ? props.projects[0] : undefined))?.id ?? "";
}

/** Answers `null` when the page was asked for, otherwise why not. */
async function requestPage(projectRoot: string, slug: string): Promise<string | null> {
  try {
    const result = await pagesStore.requestUpdate({
      projectRoot,
      slug,
      title: form.value.title.trim(),
      question: form.value.question.trim(),
    });
    if (result.outcome !== "knowledge_page_update_requested") {
      return result.reason ?? t("knowledge.couldNotCreateTheKnowledge");
    }
    showToast(t("knowledge.createdAndAskedTheAgent", { title: result.page.title }), "success");
    return null;
  } catch (caught) {
    return errorMessage(caught, t("knowledge.couldNotCreateTheKnowledge"));
  }
}

async function submit(): Promise<void> {
  const projectRoot = project.value?.rootPath;
  if (!projectRoot) {
    error.value = t("knowledge.chooseProject");
    return;
  }
  const slug = form.value.slug.trim();
  if (!slugPattern.test(slug)) {
    error.value = t("knowledge.slugsNeed240Lowercase");
    return;
  }
  await save(() => requestPage(projectRoot, slug));
}

watch(
  () => props.projects,
  () => {
    if (projectId.value && !project.value) projectId.value = initialProjectId();
  },
);

watch(
  () => props.open,
  (open) => {
    if (open) {
      form.value = { slug: "", title: "", question: "" };
      projectId.value = initialProjectId();
      error.value = "";
    }
  },
);
</script>

<template>
  <UiDialog
    :open="open"
    :title="t('knowledge.customKnowledgePage')"
    :description="
      t('knowledge.theAgentWritesThePage', {
        value: project?.name ?? t('common.trackedProjects'),
      })
    "
    :saving="saving"
    closes-once-saved
    @close="requestClose"
  >
    <form id="knowledge-page-request-form" class="page-request" @submit.prevent="submit">
      <UiFlash v-if="error" tone="danger">{{ error }}</UiFlash>
      <UiField v-if="projects.length > 1" :label="t('knowledge.createInProject')"
        ><UiSelect v-model="projectId" :options="projectOptions" :label="t('knowledge.createInProject')"
      /></UiField>
      <UiField :label="t('knowledge.title')"
        ><UiTextInput v-model="form.title" :maxlength="TEXT_LIMITS.pageTitle" required autofocus
      /></UiField>
      <UiField :label="t('knowledge.slug')" :hint="t('knowledge.usedInTheUrlAnd')">
        <UiTextInput v-model="form.slug" :maxlength="TEXT_LIMITS.pageSlug" required mono />
      </UiField>
      <UiField :label="t('knowledge.theQuestionThisPageAnswers')">
        <UiTextarea v-model="form.question" :rows="3" :maxlength="TEXT_LIMITS.pageQuestion" required />
      </UiField>
    </form>
    <template #footer>
      <UiButton :loading="closeWanted" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton variant="primary" type="submit" form="knowledge-page-request-form" :loading="saving">{{
        t("knowledge.createAndRequestWriting")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.page-request {
  display: grid;
  gap: var(--space-4);
}
</style>
