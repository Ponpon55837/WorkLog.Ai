<script setup lang="ts">
import { onBeforeUnmount, watch } from "vue";
import { PhMagnifyingGlass } from "@phosphor-icons/vue";
import { useSessionLinks } from "../../composables/useSessionLinks";
import { formatRelative } from "../../utils/format";
import { sessionLinkOptions } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import { useProjectsStore } from "../../stores/projects";
import { t } from "../../i18n";

const {
  linkSource,
  linkQuery,
  linkCandidates,
  linkCandidatesLoading,
  noLinkCandidates,
  linkTargetId,
  linkDirection,
  linkSaving,
  linkError,
  closeLinkDialog,
  searchLinkCandidates,
  saveLink,
} = useSessionLinks();

const projectsStore = useProjectsStore();
let timer: number | undefined;
watch(linkQuery, () => {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void searchLinkCandidates(), 300);
});
onBeforeUnmount(() => window.clearTimeout(timer));
</script>

<template>
  <UiDialog
    :open="Boolean(linkSource)"
    :title="t('session.addSessionLink')"
    :description="linkSource?.title"
    :saving="linkSaving"
    @close="closeLinkDialog"
  >
    <form id="session-link-form" class="session-link" @submit.prevent="saveLink">
      <UiFlash v-if="linkError" tone="danger">{{ linkError }}</UiFlash>
      <UiTextInput
        v-model="linkQuery"
        type="search"
        :icon="PhMagnifyingGlass"
        :label="t('session.searchForASessionTo')"
        :placeholder="t('common.searchTitleSummaryOrEvent')"
        autofocus
      />
      <UiSkeleton v-if="linkCandidatesLoading && linkCandidates.length === 0" :count="3" />
      <UiEmptyState
        v-else-if="noLinkCandidates"
        compact
        :title="t('session.noMatchingSessions')"
        :description="t('session.tryADifferentKeyword')"
      />
      <fieldset v-else-if="linkCandidates.length > 0" class="session-link__candidates">
        <legend class="session-link__legend">{{ t("session.chooseSession") }}</legend>
        <label v-for="candidate in linkCandidates" :key="candidate.id" class="session-link__candidate">
          <input v-model="linkTargetId" type="radio" name="link-target" :value="candidate.id" />
          <span class="session-link__candidate-text">
            <strong>{{ candidate.title }}</strong>
            <span
              >{{ projectsStore.displayName(candidate.projectId, candidate.projectName ?? "") }} ·
              {{ formatRelative(candidate.completedAt) }}</span
            >
          </span>
        </label>
      </fieldset>
      <UiField :label="t('common.relationships')"
        ><UiSelect v-model="linkDirection" :label="t('common.relationships')" :options="sessionLinkOptions"
      /></UiField>
    </form>
    <template #footer>
      <UiButton :disabled="linkSaving" @click="closeLinkDialog">{{ t("common.cancel") }}</UiButton>
      <UiButton variant="primary" type="submit" form="session-link-form" :loading="linkSaving">{{
        t("session.createLink")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.session-link {
  display: grid;
  gap: var(--space-4);
}

.session-link__candidates {
  display: grid;
  max-height: 280px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.session-link__legend {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}

.session-link__candidate {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--border-muted);
  cursor: pointer;
}

.session-link__candidate:first-of-type {
  border-top: 0;
}

.session-link__candidate:hover {
  background: color-mix(in srgb, var(--bg-muted) 55%, var(--bg-surface));
}

.session-link__candidate:has(input:checked) {
  background: var(--bg-canvas);
}

.session-link__candidate input {
  margin-top: 3px;
  accent-color: var(--accent);
}

.session-link__candidate-text {
  display: grid;
  gap: 2px;
  min-width: 0;
  font-size: var(--text-sm);
}

.session-link__candidate-text strong {
  color: var(--fg);
  font-weight: 500;
  overflow-wrap: anywhere;
}

.session-link__candidate-text span {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
