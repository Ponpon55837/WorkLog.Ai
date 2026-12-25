<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { useReaderDock } from "../../composables/useReaderDock";
import { useRecordVoid } from "../../composables/useRecordVoid";
import { useSessionEditor } from "../../composables/useSessionEditor";
import { useSessionLinks } from "../../composables/useSessionLinks";
import { useToast } from "../../composables/useToast";
import { useSessionsStore } from "../../stores/sessions";
import { sessionMarkdown } from "../../utils/session-markdown";
import UiSidePanel from "../ui/UiSidePanel.vue";
import SessionAgentReads from "./SessionAgentReads.vue";
import SessionFacts from "./SessionFacts.vue";
import SessionPanelActivity from "./SessionPanelActivity.vue";
import SessionPanelHeader from "./SessionPanelHeader.vue";
import SessionPanelSummary from "./SessionPanelSummary.vue";
import { t } from "../../i18n";

const route = useRoute();
const sessionsStore = useSessionsStore();
const { selectedDetail, position, positionIsLowerBound, leftFilter } = storeToRefs(sessionsStore);
const { closeSessionDetail, openAdjacentSession } = sessionsStore;
const { openSessionEditor } = useSessionEditor();
const { openVoidDialog, restoreRecord, deleteVoidedSession } = useRecordVoid();
const { openLinkDialog, removeLink } = useSessionLinks();
const dock = useReaderDock();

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
  void useToast().copyWithToast(window.location.href, t("session.sessionLinkCopied"));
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
    // The panel stays open while one Session replaces another; focus left on a control that went away must stay inside,
    // or Esc and the Tab trap no longer reach the panel.
    const panel = body.value?.closest<HTMLElement>(".ui-side-panel");
    for (const element of panel?.querySelectorAll(
      ".ui-side-panel__content, .ui-side-panel__body, .ui-side-panel__side",
    ) ?? [])
      element.scrollTo({ top: 0 });
    // Beside the list, focus still on the list stays there.
    const current = document.activeElement;
    if (panel && !panel.contains(current) && (!dock.value || current === document.body)) panel.focus();
  },
);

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
    @close="closeSessionDetail"
  >
    <template v-if="selectedDetail && session" #header>
      <SessionPanelHeader
        :detail="selectedDetail"
        :position="position"
        @previous="openAdjacentSession(-1)"
        @next="openAdjacentSession(1)"
        @edit="openSessionEditor"
        @void-record="openVoidDialog"
        @copy-link="copyLink"
        @copy-markdown="copyMarkdown"
        @add-link="openLinkDialog"
        @close="closeSessionDetail"
      />
    </template>

    <div v-if="selectedDetail && session" ref="body" class="session-panel">
      <SessionPanelSummary
        :detail="selectedDetail"
        @restore-record="restoreRecord"
        @delete-record="deleteVoidedSession"
      />
    </div>

    <template v-if="selectedDetail && session" #side>
      <div class="session-panel">
        <SessionFacts :detail="selectedDetail" />
        <SessionPanelActivity
          :detail="selectedDetail"
          @void-record="openVoidDialog"
          @restore-record="restoreRecord"
          @add-link="openLinkDialog"
          @remove-link="removeLink"
        />
        <SessionAgentReads />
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
