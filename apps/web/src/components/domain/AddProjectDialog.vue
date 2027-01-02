<script setup lang="ts">
import { ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhFolderOpen } from "@phosphor-icons/vue";
import { TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import { useDraftGuard } from "../../composables/useDraftGuard";
import { useProjectsStore } from "../../stores/projects";
import { t } from "../../i18n";

const open = defineModel<boolean>("open", { required: true });

const projectsStore = useProjectsStore();
const { addingProject } = storeToRefs(projectsStore);
const { addProject, pickProjectFolder } = projectsStore;

const projectName = ref("");
const projectRoot = ref("");
const pickingFolder = ref(false);
/** Moves on when the dialog closes, so a folder picked before that is dropped. */
let dialogSession = 0;

const { requestClose } = useDraftGuard({
  dirty: () => open.value && Boolean(projectName.value || projectRoot.value),
  discard: closeEmpty,
  busy: () => addingProject.value,
  subject: ["project"],
});

function closeEmpty(): void {
  if (addingProject.value) return;
  projectName.value = "";
  projectRoot.value = "";
  open.value = false;
}

async function submit(): Promise<void> {
  if (await addProject({ name: projectName.value, rootPath: projectRoot.value })) closeEmpty();
}

async function pickFolder(): Promise<void> {
  pickingFolder.value = true;
  const session = dialogSession;
  try {
    const selection = await pickProjectFolder();
    if (selection && session === dialogSession) {
      projectRoot.value = selection.path;
      if (!projectName.value.trim()) {
        projectName.value = selection.name;
      }
    }
  } finally {
    pickingFolder.value = false;
  }
}

watch(open, () => (dialogSession += 1));
</script>

<template>
  <UiDialog
    :open="open"
    :title="t('common.addProject')"
    :description="t('projects.theRegistryLivesOnlyIn')"
    :saving="addingProject"
    @close="requestClose"
  >
    <form id="add-project-form" class="add-project" data-testid="add-project-form" @submit.prevent="submit">
      <UiField :label="t('projects.projectName')">
        <UiTextInput
          v-model="projectName"
          :maxlength="TEXT_LIMITS.projectName"
          :placeholder="t('projects.eGAssistantConsole')"
          required
          autofocus
        />
      </UiField>
      <UiField
        :label="t('projects.workspaceRoot')"
        :hint="pickingFolder ? t('projects.chooseAFolderInThe') : t('projects.pressChooseFolderToPick')"
      >
        <div class="add-project__root">
          <UiTextInput
            v-model="projectRoot"
            :maxlength="TEXT_LIMITS.folder"
            :placeholder="t('projects.workspaceRootPlaceholder')"
            mono
            required
          />
          <UiButton :icon="PhFolderOpen" :loading="pickingFolder" @click.prevent="pickFolder">{{
            t("projects.chooseFolder")
          }}</UiButton>
        </div>
      </UiField>
    </form>
    <template #footer>
      <UiButton :disabled="addingProject" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton variant="primary" type="submit" form="add-project-form" :loading="addingProject">{{
        t("common.addProject")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.add-project {
  display: grid;
  gap: var(--space-4);
}

.add-project__root {
  display: flex;
  gap: var(--space-2);
}

.add-project__root > :first-child {
  flex: 1;
  min-width: 0;
}

@media (max-width: 639px) {
  .add-project__root {
    flex-direction: column;
  }
}
</style>
