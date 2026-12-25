<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { router } from "../../router";
import { useReaderDock, useReaderFull } from "../../composables/useReaderDock";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useRecordVoid } from "../../composables/useRecordVoid";
import { useSessionEditor } from "../../composables/useSessionEditor";
import { useSessionLinks } from "../../composables/useSessionLinks";
import { watchFullTarget, watchKeyHints } from "../../composables/useShellKeys";
import { useToast } from "../../composables/useToast";
import { useSessionsStore } from "../../stores/sessions";
import { sessionMarkdown } from "../../utils/session-markdown";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiSidePanel from "../ui/UiSidePanel.vue";
import ChangedFileList from "./ChangedFileList.vue";
import SessionDecisions from "./SessionDecisions.vue";
import SessionPanelFacts from "./SessionPanelFacts.vue";
import SessionPanelHeader from "./SessionPanelHeader.vue";
import SessionPanelSide from "./SessionPanelSide.vue";
import SessionPanelSummary from "./SessionPanelSummary.vue";
import { t } from "../../i18n";

const route = useRoute();
const dock = useReaderDock();
const full = useReaderFull();
const wide = useMediaQuery("(min-width: 768px)");
const sessionsStore = useSessionsStore();
const { selectedDetail, position, positionIsLowerBound, leftFilter, previewing } = storeToRefs(sessionsStore);
const { closeSessionDetail, openAdjacentSession, commitPreview } = sessionsStore;
const { openSessionEditor } = useSessionEditor();
const { openVoidDialog, restoreRecord, deleteVoidedSession } = useRecordVoid();
const { openLinkDialog, removeLink } = useSessionLinks();

watchFullTarget(() => Boolean(selectedDetail.value));
watchKeyHints(() => (selectedDetail.value ? ["step", "back"] : []));

const body = ref<HTMLElement | null>(null);

const session = computed(() => selectedDetail.value?.session);
const positionText = computed(() => {
  if (leftFilter.value) return t("session.noLongerInTheFilter");
  const { index, total } = position.value;
  if (index < 0) return "";
  const more = positionIsLowerBound.value ? "+" : "";
  return t("session.readerPosition", { index: `${index + 1}${more}`, total: `${total}${more}` });
});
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
  if (!session.value || isDiagramOpen.value || event.metaKey || event.ctrlKey || event.altKey) {
    return;
  }
  const target = event.target as HTMLElement | null;
  if (target?.closest("input, textarea, select, [contenteditable='true']")) {
    return;
  }
  if (event.key === "j") {
    openAdjacentSession(1);
  } else if (event.key === "k") {
    openAdjacentSession(-1);
  }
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
    :open="Boolean(selectedDetail)"
    :label="t('session.sessionDetails')"
    :width="760"
    storage-key="session"
    :dock="dock"
    :full="full"
    split="wide"
    plain-header
    :take-focus="!previewing"
    @close="closeSessionDetail"
  >
    <template v-if="selectedDetail && session" #header>
      <SessionPanelHeader
        :detail="selectedDetail"
        :position="position"
        :place="positionText"
        :place-note="positionIsLowerBound ? t('session.positionIsALowerBound') : undefined"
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

    <template #default="{ beside }">
      <div
        v-if="selectedDetail && session"
        ref="body"
        class="session-panel"
        @pointerdown="commitPreview"
        @focusin="commitPreview"
      >
        <SessionPanelSummary
          :detail="selectedDetail"
          @restore-record="restoreRecord"
          @delete-record="deleteVoidedSession"
        >
          <!-- Without a column beside the text, the facts stand under the title. -->
          <SessionPanelFacts v-if="!beside" :detail="selectedDetail" />
          <template v-if="decisions.length" #decisions>
            <SessionDecisions :decisions="decisions" :project-root="selectedDetail.project.rootPath" />
          </template>
          <template v-if="session.changedFiles.length" #after>
            <UiDisclosure
              :key="session.id"
              flat
              heading
              open
              :title="t('session.sectionChangedFiles')"
              :count="session.changedFiles.length"
              data-testid="session-changed-files"
            >
              <ChangedFileList :session="session" :project="selectedDetail.project" />
            </UiDisclosure>
          </template>
        </SessionPanelSummary>
      </div>
    </template>

    <template v-if="selectedDetail && session" #side="{ beside }">
      <div @pointerdown="commitPreview" @focusin="commitPreview">
        <SessionPanelSide
          :detail="selectedDetail"
          :show-facts="beside"
          @add-link="openLinkDialog"
          @remove-link="removeLink"
          @void-record="openVoidDialog"
          @restore-record="restoreRecord"
        />
      </div>
    </template>

    <!-- Over the page the shell's key hints are behind the panel; docked, they are in view. -->
    <template v-if="!dock && wide" #footer>
      <div class="session-panel__keys">
        <kbd>J</kbd> / <kbd>K</kbd> {{ t("session.previousNext") }} <kbd>Esc</kbd> {{ t("common.close") }}
      </div>
    </template>
  </UiSidePanel>
</template>

<style scoped>
.session-panel {
  display: grid;
  gap: var(--space-6);
}

/* From this width the facts stand in a column of their own beside the text; UiSidePanel splits from 1100px. */
@container side-panel (min-width: 900px) and (max-width: 1099.98px) {
  .session-panel {
    position: relative;
    min-height: 320px;
    padding-right: calc(176px + var(--space-12));
  }

  .session-panel > :deep(.session-facts) {
    position: absolute;
    top: 0;
    right: 0;
    width: 176px;
  }

  .session-panel > :deep(.session-facts dl) {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (hover: none) and (pointer: coarse) {
  .session-panel__keys {
    display: none;
  }
}
</style>
