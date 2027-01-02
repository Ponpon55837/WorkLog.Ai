<script setup lang="ts">
import { ref, watch } from "vue";
import { isSafeRepositoryUrl, type ProjectRecord } from "@work-intelligence/core";
import { useDialogSave } from "../../composables/useDialogSave";
import { useDraftBaseline, useDraftGuard } from "../../composables/useDraftGuard";
import { useProjectsStore } from "../../stores/projects";
import { TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import { t } from "../../i18n";

const props = defineProps<{ project: ProjectRecord | null }>();
const emit = defineEmits<{ close: [] }>();

const maxUrlLength = TEXT_LIMITS.repositoryUrl;

const projectsStore = useProjectsStore();
const { saving, closeWanted, error, close, save } = useDialogSave(() => emit("close"));

const url = ref("");
/** The stored URL as this dialog last told of it. */
let shown: string | null = null;

const { requestClose } = useDraftGuard({
  dirty: useDraftBaseline(
    () => Boolean(props.project),
    () => url.value,
  ),
  discard: close,
  busy: () => saving.value,
  subject: ["project"],
});

async function submit(): Promise<void> {
  const project = props.project;
  if (!project) return;
  const value = url.value.trim();
  if (value && !isSafeRepositoryUrl(value)) {
    error.value = t("projects.enterAUrlThatStarts");
    return;
  }
  await save(() => projectsStore.updateProjectRepository(project, value, shown, (current) => (shown = current)));
}

watch(
  () => props.project,
  (project) => {
    url.value = project?.repositoryUrl ?? "";
    shown = project?.repositoryUrl ?? null;
    error.value = "";
  },
);
</script>

<template>
  <UiDialog
    :open="Boolean(project)"
    :title="t('projects.repositoryUrl')"
    :description="t('projects.whenASessionRecordsA', { value: project?.name ?? '' })"
    :saving="saving"
    closes-once-saved
    @close="requestClose"
  >
    <form id="project-repository-form" class="repository-form" @submit.prevent="submit">
      <UiFlash v-if="error" tone="danger">{{ error }}</UiFlash>
      <UiField :label="t('projects.url')" :hint="t('projects.onlyHttpsIsAcceptedE')">
        <UiTextInput
          v-model="url"
          mono
          autofocus
          :maxlength="maxUrlLength"
          placeholder="https://github.com/owner/repo"
        />
      </UiField>
    </form>
    <template #footer>
      <UiButton :loading="closeWanted" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton variant="primary" type="submit" form="project-repository-form" :loading="saving">{{
        t("common.save")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.repository-form {
  display: grid;
  gap: var(--space-4);
}
</style>
