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
import { sessionMarkdown } from "../../utils/session-markdown";
import UiSidePanel from "../ui/UiSidePanel.vue";
import SessionAgentReads from "./SessionAgentReads.vue";
import SessionPanelActivity from "./SessionPanelActivity.vue";
import SessionPanelHeader from "./SessionPanelHeader.vue";
import SessionPanelSide from "./SessionPanelSide.vue";
import SessionPanelSummary from "./SessionPanelSummary.vue";
import { t } from "../../i18n";

const route = useRoute();
const dock = useReaderDock();
const full = useReaderFull();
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
  return `${index + 1}${more} / ${total}${more}`;
});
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
    :take-focus="!previewing"
    @close="closeSessionDetail"
  >
    <template v-if="selectedDetail && session" #header>
      <SessionPanelHeader
        :detail="selectedDetail"
        :position="position"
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
      />
      <SessionPanelActivity :detail="selectedDetail" @void-record="openVoidDialog" @restore-record="restoreRecord" />
      <SessionAgentReads />
    </div>

    <template v-if="selectedDetail && session" #side>
      <div @pointerdown="commitPreview" @focusin="commitPreview">
        <SessionPanelSide :detail="selectedDetail" @add-link="openLinkDialog" @remove-link="removeLink" />
      </div>
    </template>

    <template #footer>
      <div class="session-panel__footer">
        <span class="session-panel__keys"
          ><kbd>J</kbd> / <kbd>K</kbd> {{ t("session.previousNext") }} <kbd>Esc</kbd> {{ t("common.close") }}</span
        >
        <span v-if="positionText" :title="positionIsLowerBound ? t('session.positionIsALowerBound') : undefined">{{
          positionText
        }}</span>
      </div>
    </template>
  </UiSidePanel>
</template>

<style scoped>
.session-panel {
  display: grid;
  gap: var(--space-6);
}

.session-panel__footer {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
}

@media (hover: none) and (pointer: coarse) {
  .session-panel__keys {
    display: none;
  }
}
</style>
