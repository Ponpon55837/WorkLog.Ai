<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { PhFolderOpen } from "@phosphor-icons/vue";
import type { ProjectListRecord } from "@work-intelligence/core";
import type { ProjectGitSourceChange } from "../../api/projects";
import { useProjectsStore } from "../../stores/projects";
import { projectGitFollowText, projectGitSourceText } from "../../utils/session-git";
import UiButton from "../ui/UiButton.vue";
import UiCheckbox from "../ui/UiCheckbox.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import { t } from "../../i18n";

const props = defineProps<{ project: ProjectListRecord | null }>();
const emit = defineEmits<{ close: [] }>();

const projectsStore = useProjectsStore();

const folder = ref("");
/** The checkbox's own value: a native checkbox flips before the server answers, so it is set back from the answer. */
const following = ref(false);
const saving = ref(false);
/** Asked to close while a save runs: it closes once saved, and stays with the reason when the save fails. */
const closeWanted = ref(false);
const pickingFolder = ref(false);
const error = ref("");
/** Moves on when the dialog closes or turns to another project, so a folder picked before that is dropped. */
let dialogSession = 0;

const source = computed(() => props.project?.gitSource);
/** Only a stored checkout is sure to be refused; what the folder is now, the server answers when asked. */
const followBlocked = computed(() => {
  const value = source.value;
  return value && !value.followWorktrees && value.checkoutRoot !== undefined
    ? t("projects.gitFollowBlockedBySubfolder")
    : "";
});

function close(): void {
  if (saving.value) closeWanted.value = true;
  else emit("close");
}

/**
 * A control disabled while its task runs drops focus to the page. The focus trap keeps Esc and Tab working; this puts
 * focus back on the control the user was on.
 */
async function keepingFocus(task: () => Promise<void>): Promise<void> {
  const origin = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
  await task();
  await nextTick();
  if (origin?.isConnected && document.activeElement === document.body && !origin.matches(":disabled")) origin.focus();
}

async function save(change: ProjectGitSourceChange): Promise<void> {
  const project = props.project;
  if (!project || saving.value) return;
  await keepingFocus(async () => {
    saving.value = true;
    error.value = "";
    const failure = await projectsStore.updateProjectGitSource(project, change);
    error.value = failure ?? "";
    if (failure === null) folder.value = "";
    following.value = source.value?.followWorktrees ?? false;
    saving.value = false;
  });
  const closes = closeWanted.value && !error.value;
  closeWanted.value = false;
  if (closes) emit("close");
}

async function useFolder(): Promise<void> {
  const checkoutRoot = folder.value.trim();
  if (checkoutRoot) await save({ checkoutRoot });
}

async function pickFolder(): Promise<void> {
  await keepingFocus(async () => {
    pickingFolder.value = true;
    const session = dialogSession;
    try {
      const selection = await projectsStore.pickProjectFolder();
      if (selection && session === dialogSession) folder.value = selection.path;
    } finally {
      pickingFolder.value = false;
    }
  });
}

watch(
  () => props.project?.id,
  () => {
    dialogSession += 1;
    folder.value = "";
    error.value = "";
  },
);

watch(
  () => source.value?.followWorktrees,
  (value) => {
    following.value = value ?? false;
  },
  { immediate: true },
);
</script>

<template>
  <UiDialog
    :open="Boolean(project)"
    :title="t('projects.gitSource')"
    :description="t('projects.gitSourceDescription', { value: project?.name ?? '' })"
    @close="close"
  >
    <div v-if="source" class="git-source">
      <UiFlash v-if="error" tone="danger">{{ error }}</UiFlash>
      <div class="git-source__status" data-testid="git-source-status">
        <p :class="{ 'git-source__invalid': source.state === 'invalid' }">{{ projectGitSourceText(source) }}</p>
        <p class="git-source__muted">{{ projectGitFollowText(source) }}</p>
        <dl v-if="source.checkoutRoot !== undefined" class="git-source__paths">
          <dt>{{ t("projects.gitCheckoutLocation") }}</dt>
          <dd>
            <code data-testid="git-source-checkout">{{ source.checkoutRoot }}</code>
          </dd>
          <template v-if="source.subtree !== undefined">
            <dt>{{ t("projects.gitSubtree") }}</dt>
            <dd>
              <code data-testid="git-source-subtree">{{ source.subtree }}</code>
            </dd>
          </template>
        </dl>
      </div>
      <form class="git-source__form" data-testid="git-source-form" @submit.prevent="useFolder">
        <UiField
          :label="t('projects.gitContainingCheckout')"
          :hint="pickingFolder ? t('projects.chooseAFolderInThe') : t('projects.gitContainingCheckoutHint')"
        >
          <div class="git-source__folder">
            <UiTextInput v-model="folder" :placeholder="t('projects.workspaceRootPlaceholder')" mono />
            <UiButton :icon="PhFolderOpen" :loading="pickingFolder" :disabled="saving" @click.prevent="pickFolder">{{
              t("projects.chooseFolder")
            }}</UiButton>
          </div>
        </UiField>
        <div class="git-source__actions">
          <UiButton type="submit" :disabled="saving || !folder.trim()">{{ t("projects.gitUseFolder") }}</UiButton>
          <UiButton v-if="source.checkoutRoot !== undefined" :disabled="saving" @click="save({ checkoutRoot: null })">{{
            t("projects.gitClearFolder")
          }}</UiButton>
        </div>
      </form>
      <div class="git-source__follow">
        <label class="git-source__check">
          <UiCheckbox
            v-model="following"
            :label="t('projects.gitFollowWorktrees')"
            :disabled="saving || Boolean(followBlocked)"
            @change="save({ followWorktrees: following })"
          />
          <span>{{ t("projects.gitFollowWorktrees") }}</span>
        </label>
        <p class="git-source__muted" data-testid="git-source-follow-note">
          {{ followBlocked || t("projects.gitFollowHint") }}
        </p>
      </div>
    </div>
    <template #footer>
      <UiButton :loading="closeWanted" @click="close">{{ t("common.close") }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.git-source,
.git-source__form {
  display: grid;
  gap: var(--space-4);
}

.git-source__status {
  display: grid;
  gap: var(--space-1);
  min-width: 0;
}

.git-source__invalid {
  color: var(--attention);
}

.git-source__muted {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.git-source__paths {
  display: grid;
  gap: var(--space-1);
  margin: var(--space-2) 0 0;
  font-size: var(--text-sm);
}

.git-source__paths dt {
  color: var(--fg-muted);
}

.git-source__paths dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.git-source__folder,
.git-source__actions,
.git-source__check {
  display: flex;
  gap: var(--space-2);
}

.git-source__actions {
  flex-wrap: wrap;
}

.git-source__check {
  align-items: center;
}

.git-source__folder > :first-child {
  flex: 1;
  min-width: 0;
}

@media (max-width: 639px) {
  .git-source__folder {
    flex-direction: column;
  }

  .git-source__folder > :first-child {
    flex: none;
  }
}
</style>
