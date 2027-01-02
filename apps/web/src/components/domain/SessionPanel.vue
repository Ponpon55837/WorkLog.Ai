<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { router } from "../../router";
import { useReaderDock, useReaderFull } from "../../composables/useReaderDock";
import { useRecordVoid } from "../../composables/useRecordVoid";
import { useSessionEditor } from "../../composables/useSessionEditor";
import { useSessionLinks } from "../../composables/useSessionLinks";
import { watchFullTarget, watchKeyHints } from "../../composables/useShellKeys";
import { useToast } from "../../composables/useToast";
import { useSessionsStore } from "../../stores/sessions";
import { changedPaths } from "../../utils/changed-files";
import { listPosition } from "../../utils/list-position";
import { sessionMarkdown } from "../../utils/session-markdown";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiSidePanel from "../ui/UiSidePanel.vue";
import ChangedFileList from "./ChangedFileList.vue";
import SessionDecisions from "./SessionDecisions.vue";
import SessionPanelHeader from "./SessionPanelHeader.vue";
import SessionPanelSide from "./SessionPanelSide.vue";
import SessionPanelSummary from "./SessionPanelSummary.vue";
import SessionRelations from "./SessionRelations.vue";
import { t } from "../../i18n";

const route = useRoute();
const dock = useReaderDock();
const full = useReaderFull();
const sessionsStore = useSessionsStore();
const { selectedDetail, position, hasPrevious, hasNext, placeKnown, leftFilter, previewing } =
  storeToRefs(sessionsStore);
const { closeSessionDetail, openAdjacentSession, commitPreview } = sessionsStore;
const { openSessionEditor } = useSessionEditor();
const { deletingSessionIds, openVoidDialog, restoreRecord, deleteVoidedSession } = useRecordVoid();
const { openLinkDialog, removeLink } = useSessionLinks();

watchFullTarget(() => Boolean(selectedDetail.value));
watchKeyHints(() => (selectedDetail.value ? ["step", "back"] : []));

const body = ref<HTMLElement | null>(null);

const session = computed(() => selectedDetail.value?.session);
const positionText = computed(() => {
  if (leftFilter.value) return t("session.noLongerInTheFilter");
  return placeKnown.value ? listPosition(position.value.index + 1, position.value.total) : "";
});
const files = computed(() => (session.value ? changedPaths(session.value) : []));
const decisions = computed(() => selectedDetail.value?.decisions.filter((item) => !item.retiredAt) ?? []);
const isDiagramOpen = computed(() =>
  selectedDetail.value?.diagrams.some((item) => item.id === route.query.diagram && !item.voided),
);

function copyLink(): void {
  // A previewed Session is not in the address, so the link names it itself.
  const { query } = router.currentRoute.value;
  const { href } = router.resolve({ query: { ...query, session: session.value?.id } });
  void useToast().copyWithToast(new URL(href, window.location.href).href, t("session.sessionLinkCopied"));
}

function copyMarkdown(): void {
  if (!selectedDetail.value) return;
  void useToast().copyWithToast(sessionMarkdown(selectedDetail.value), t("session.markdownCopied"));
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || !session.value || isDiagramOpen.value) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("input, textarea, select, [contenteditable='true']")) {
    return;
  }
  if (event.key !== "j" && event.key !== "k") return;
  // The move can close this panel, and the page behind it must not take the same key press for its own.
  event.preventDefault();
  openAdjacentSession(event.key === "j" ? 1 : -1);
}

// `?session=` and the selection are kept in step by `useSessionAddress` in the app shell, not here: this panel mounts
// lazily, after a Session may already be selected.
watch(
  () => session.value?.id,
  async () => {
    await nextTick();
    const panel = body.value?.closest<HTMLElement>(".ui-side-panel");
    // The text and the column beside it scroll on their own, or together where the panel is narrow.
    panel
      ?.querySelectorAll(".ui-side-panel__content, .ui-side-panel__body, .ui-side-panel__side")
      .forEach((column) => column.scrollTo({ top: 0 }));
    // The panel stays open while one Session replaces another; focus left on a control that went away must stay inside,
    // or Esc and the Tab trap no longer reach the panel.
    // Docked, focus may be on the list, which it has every right to be.
    const lost = dock.value ? document.activeElement === document.body : !panel?.contains(document.activeElement);
    if (panel && lost && !previewing.value) panel.focus();
  },
);
watch(
  () => Boolean(selectedDetail.value),
  (open) => {
    if (!open) full.value = false;
  },
);
// Reading on the full page is choosing the record, as any other use of the panel is.
watch(full, (on) => {
  if (on) commitPreview();
});

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <UiSidePanel
    side-column
    :open="Boolean(selectedDetail)"
    :label="t('session.sessionDetails')"
    :width="760"
    storage-key="session"
    :dock="dock"
    split="wide"
    plain-header
    :take-focus="!previewing"
    @close="closeSessionDetail"
  >
    <template v-if="selectedDetail && session" #header>
      <SessionPanelHeader
        :detail="selectedDetail"
        :has-previous="hasPrevious"
        :has-next="hasNext"
        :place="positionText"
        @pointerdown="commitPreview"
        @focusin="commitPreview"
        @previous="openAdjacentSession(-1)"
        @next="openAdjacentSession(1)"
        @edit="openSessionEditor"
        @void-record="openVoidDialog"
        @copy-link="copyLink"
        @copy-markdown="copyMarkdown"
        @close="closeSessionDetail"
      />
    </template>

    <template #default>
      <div
        v-if="selectedDetail && session"
        ref="body"
        class="session-panel"
        @pointerdown="commitPreview"
        @focusin="commitPreview"
      >
        <SessionPanelSummary
          :detail="selectedDetail"
          :deleting="deletingSessionIds.includes(session.id)"
          @restore-record="restoreRecord"
          @delete-record="deleteVoidedSession"
        >
          <template v-if="decisions.length" #decisions>
            <SessionDecisions :decisions="decisions" :project-root="selectedDetail.project.rootPath" />
          </template>
          <template #after>
            <UiDisclosure
              v-if="files.length"
              :key="session.id"
              flat
              heading
              class="session-panel__files"
              :title="t('session.sectionChangedFiles')"
              :count="files.length"
              data-testid="session-changed-files"
            >
              <ChangedFileList :session="session" :project="selectedDetail.project" />
            </UiDisclosure>
            <SessionRelations :detail="selectedDetail" />
          </template>
        </SessionPanelSummary>
      </div>
    </template>

    <template v-if="selectedDetail && session" #side="{ beside }">
      <div @pointerdown="commitPreview" @focusin="commitPreview">
        <SessionPanelSide
          :detail="selectedDetail"
          :beside="beside"
          @add-link="openLinkDialog"
          @remove-link="removeLink"
          @void-record="openVoidDialog"
          @restore-record="restoreRecord"
        />
      </div>
    </template>
  </UiSidePanel>
</template>

<style scoped>
.session-panel__files {
  margin-top: var(--space-8);
}

/* The facts stand in the right margin at these widths; UiSidePanel splits from 1100px. */
@container side-panel (min-width: 900px) and (max-width: 1099.98px) {
  .session-panel {
    min-height: 320px;
    padding-right: calc(176px + var(--space-12));
  }
}
</style>
