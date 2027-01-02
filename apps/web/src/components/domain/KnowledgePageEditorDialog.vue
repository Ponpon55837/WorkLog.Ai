<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from "vue";
import { PhPlus, PhTrash } from "@phosphor-icons/vue";
import { KNOWLEDGE_PAGE_INSUFFICIENT, type KnowledgePageRecord } from "@work-intelligence/core";
import { useDraftCopy } from "../../composables/useDraftCopy";
import { mayDiscard, useDraftGuard } from "../../composables/useDraftGuard";
import { useToast } from "../../composables/useToast";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { focusPlace } from "../../utils/focus-place";
import { errorMessage } from "../../utils/format";
import {
  formatKnowledgePageDraftText,
  mergeKnowledgePageDraft,
  splitSourceIds,
  type KnowledgePageMergeSnapshot,
  type MergedKnowledgePageSection,
  type MergeStructureConflict,
} from "../../utils/knowledge-page-merge";
import { LIST_LIMITS, overListLimitText, TEXT_LIMITS } from "../../utils/text-limits";
import UiButton from "../ui/UiButton.vue";
import UiDialog from "../ui/UiDialog.vue";
import UiField from "../ui/UiField.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import UiTextarea from "../ui/UiTextarea.vue";
import KnowledgePageLatestValue from "./KnowledgePageLatestValue.vue";
import KnowledgePageLimitNotice from "./KnowledgePageLimitNotice.vue";
import { t } from "../../i18n";

type SectionField = "heading" | "content" | "sources";

interface SectionDraft {
  key: number;
  heading: string;
  content: string;
  sources: string;
  /** Index of the section in `base` this one came from; null for a section added in the editor. */
  baseIndex: number | null;
  fromVersion: number | null;
  latestHeading: string | null;
  latestContent: string | null;
  latestSources: string | null;
  structure: MergeStructureConflict | null;
}

interface PreMergeDraft {
  title: string;
  sections: SectionDraft[];
  base: KnowledgePageMergeSnapshot;
  baseVersion: number;
}

interface MergeNotice {
  version: number;
  orderNote: boolean;
  identical: boolean;
}

const props = defineProps<{ open: boolean; page: KnowledgePageRecord | null }>();
const emit = defineEmits<{ close: [] }>();

const maxSections = 12;
const latestFieldKeys = {
  heading: "latestHeading",
  content: "latestContent",
  sources: "latestSources",
} as const;

const pagesStore = useKnowledgePagesStore();
const { showToast } = useToast();
const { copyFallback, copyDraft, selectAll } = useDraftCopy(() => draftText());

const form = useTemplateRef<HTMLElement>("form");
const title = ref("");
const titleLatest = ref<string | null>(null);
const sections = ref<SectionDraft[]>([]);
const saving = ref(false);
const error = ref("");
/** The version the draft started from; a background refresh of the page must not move it. */
const baseVersion = ref(0);
/** The requests shown when the dialog opened: one that arrives while the user writes is not answered by the save. */
let seenRequestIds: string[] = [];
/** Deep copy taken when the dialog opens or a merge lands; `props.page` changes under a version conflict. */
const base = ref<KnowledgePageMergeSnapshot>({ title: "", sections: [] });
const conflictVersion = ref<number | null>(null);
const loadingLatest = ref(false);
const loadError = ref(false);
const preMerge = ref<PreMergeDraft | null>(null);
const mergeNotice = ref<MergeNotice | null>(null);
/** The draft as the merge left it, before its writer went on. */
let mergedDraft = "";
const unmatchedVersion = ref<number | null>(null);
let lastKey = 0;
/** Counts every time the dialog opens, so a response from an earlier edit session can tell it is stale. */
let editSession = 0;
/** Identifies the newest "view latest" request; only that request may write its result back. */
let latestRequest = 0;

const { requestClose } = useDraftGuard({
  dirty: isDirty,
  discard: () => {
    if (!saving.value) emit("close");
  },
  busy: () => saving.value,
  subject: ["knowledgePage", "project"],
});

/** Measured as `save` sends them, trimmed, so the notice and the refusal agree on the size. */
const trimmedSections = computed(() =>
  sections.value.map((section) => ({ heading: section.heading.trim(), content: section.content.trim() })),
);
const openConflicts = computed(() => {
  let count = titleLatest.value === null ? 0 : 1;
  for (const section of sections.value) {
    if (section.latestHeading !== null) count += 1;
    if (section.latestContent !== null) count += 1;
    if (section.latestSources !== null) count += 1;
    if (section.structure) count += 1;
  }
  return count;
});
const canCopyDraft = computed(
  () => conflictVersion.value !== null || mergeNotice.value !== null || unmatchedVersion.value !== null,
);

/** The draft as it would be saved, to tell whether it holds anything the base does not. */
function comparable(snapshot: KnowledgePageMergeSnapshot): string {
  return JSON.stringify([
    snapshot.title.trim(),
    snapshot.sections.map((section) => [section.heading.trim(), section.content.trim(), section.sourceSessionIds]),
  ]);
}

function comparableDraft(): string {
  return comparable({
    title: title.value,
    sections: sections.value.map((section) => ({ ...section, sourceSessionIds: splitSourceIds(section.sources) })),
  });
}

function isDirty(): boolean {
  return props.open && comparableDraft() !== comparable(base.value);
}

function snapshotOf(page: Pick<KnowledgePageRecord, "title" | "sections">): KnowledgePageMergeSnapshot {
  return {
    title: page.title,
    sections: page.sections.map((section) => ({
      heading: section.heading,
      content: section.content,
      sourceSessionIds: [...section.sourceSessionIds],
    })),
  };
}

function cloneSnapshot(snapshot: KnowledgePageMergeSnapshot): KnowledgePageMergeSnapshot {
  return {
    title: snapshot.title,
    sections: snapshot.sections.map((section) => ({ ...section, sourceSessionIds: [...section.sourceSessionIds] })),
  };
}

function blankSection(baseIndex: number | null): SectionDraft {
  return {
    key: ++lastKey,
    heading: "",
    content: "",
    sources: "",
    baseIndex,
    fromVersion: null,
    latestHeading: null,
    latestContent: null,
    latestSources: null,
    structure: null,
  };
}

function draftFromMerged(section: MergedKnowledgePageSection, version: number): SectionDraft {
  return {
    key: ++lastKey,
    heading: section.heading,
    content: section.content,
    sources: section.sources.join("\n"),
    baseIndex: section.baseIndex,
    fromVersion: section.fromLatest ? version : null,
    latestHeading: section.headingConflict?.latest ?? null,
    latestContent: section.contentConflict?.latest ?? null,
    latestSources: section.sourcesConflict ? section.sourcesConflict.latest.join("\n") : null,
    structure: section.structureConflict,
  };
}

function copyOfSection(section: SectionDraft): SectionDraft {
  return { ...section };
}

function draftText(): string {
  return formatKnowledgePageDraftText(title.value, sections.value);
}

function addSection(): void {
  sections.value.push(blankSection(null));
}

function removeSection(index: number): void {
  sections.value.splice(index, 1);
  void focusPlace(form.value, "[data-remove]", index);
}

function setTitle(value: string): void {
  title.value = value;
  titleLatest.value = null;
}

function setField(section: SectionDraft, field: SectionField, value: string): void {
  section[field] = value;
  section[latestFieldKeys[field]] = null;
}

function useLatestField(section: SectionDraft, field: SectionField): void {
  const latest = section[latestFieldKeys[field]];
  if (latest !== null) setField(section, field, latest);
}

function keepMineField(section: SectionDraft, field: SectionField): void {
  section[latestFieldKeys[field]] = null;
}

function useLatestTitle(): void {
  if (titleLatest.value !== null) setTitle(titleLatest.value);
}

function resolveStructure(index: number, keep: boolean): void {
  const section = sections.value[index];
  if (!section) return;
  if (keep) section.structure = null;
  else sections.value.splice(index, 1);
}

function resetMergeState(): void {
  conflictVersion.value = null;
  loadError.value = false;
  preMerge.value = null;
  mergeNotice.value = null;
  unmatchedVersion.value = null;
  copyFallback.value = "";
  titleLatest.value = null;
}

async function restoreDraft(): Promise<void> {
  const saved = preMerge.value;
  if (!saved) return;
  // Going back drops what was written, or taken from the latest version, since the merge.
  if (!(await mayDiscard(comparableDraft() !== mergedDraft))) return;
  const lastVersion = baseVersion.value;
  title.value = saved.title;
  sections.value = saved.sections.map(copyOfSection);
  base.value = cloneSnapshot(saved.base);
  baseVersion.value = saved.baseVersion;
  resetMergeState();
  conflictVersion.value = lastVersion;
}

async function loadLatest(): Promise<void> {
  const page = props.page;
  if (!page || loadingLatest.value) return;
  const session = editSession;
  const request = ++latestRequest;
  const isStale = () => session !== editSession || request !== latestRequest;
  loadingLatest.value = true;
  loadError.value = false;
  try {
    const latest = await pagesStore.loadLatestPage(page.id);
    if (isStale() || !props.open) return;
    if (!latest || latest.version < (conflictVersion.value ?? 0)) {
      loadError.value = true;
      return;
    }
    const result = mergeKnowledgePageDraft(
      base.value,
      {
        title: title.value,
        sections: sections.value.map((section) => ({
          heading: section.heading,
          content: section.content,
          sources: section.sources,
          baseIndex: section.baseIndex,
        })),
      },
      snapshotOf(latest),
    );
    if (result.kind === "manual") {
      conflictVersion.value = null;
      unmatchedVersion.value = latest.version;
      return;
    }
    preMerge.value = {
      title: title.value,
      sections: sections.value.map(copyOfSection),
      base: cloneSnapshot(base.value),
      baseVersion: baseVersion.value,
    };
    title.value = result.title;
    titleLatest.value = result.titleConflict?.latest ?? null;
    sections.value = result.sections.map((section) => draftFromMerged(section, latest.version));
    if (sections.value.length === 0) addSection();
    base.value = snapshotOf(latest);
    baseVersion.value = latest.version;
    conflictVersion.value = null;
    unmatchedVersion.value = null;
    mergedDraft = comparableDraft();
    mergeNotice.value = { version: latest.version, orderNote: result.orderNote, identical: result.identicalToLatest };
  } catch {
    if (!isStale()) loadError.value = true;
  } finally {
    if (!isStale()) loadingLatest.value = false;
  }
}

/** The first section that cites more Sessions than one can hold; empty when none does. */
function tooManySources(payload: ReadonlyArray<{ sourceSessionIds: string[] }>): string {
  const index = payload.findIndex(({ sourceSessionIds }) =>
    overListLimitText("", sourceSessionIds, LIST_LIMITS.pageSources),
  );
  const field = `${t("knowledge.section", { value: index + 1 })} · ${t("knowledge.sourceSessionId")}`;
  return overListLimitText(field, payload[index]?.sourceSessionIds, LIST_LIMITS.pageSources);
}

async function save(): Promise<void> {
  const page = props.page;
  if (!page || openConflicts.value > 0) return;
  const payload = sections.value.map((section) => ({
    heading: section.heading.trim(),
    content: section.content.trim(),
    sourceSessionIds: splitSourceIds(section.sources),
  }));
  if (payload.length === 0 || payload.some((section) => !section.heading || !section.content)) {
    error.value = t("knowledge.everySectionNeedsATitle");
    return;
  }
  if (
    payload.some((section) => section.sourceSessionIds.length === 0 && section.content !== KNOWLEDGE_PAGE_INSUFFICIENT)
  ) {
    error.value = t("knowledge.everySectionMustListIts", {
      KNOWLEDGE_PAGE_INSUFFICIENT,
    });
    return;
  }
  error.value = tooManySources(payload);
  if (error.value) return;
  saving.value = true;
  try {
    const result = await pagesStore.updatePage({
      pageId: page.id,
      title: title.value.trim() || undefined,
      sections: payload,
      baseVersion: baseVersion.value,
      seenRequestIds,
    });
    if (result.outcome === "version_conflict") {
      mergeNotice.value = null;
      unmatchedVersion.value = null;
      loadError.value = false;
      conflictVersion.value = result.currentVersion;
      return;
    }
    if (result.outcome === "invalid_sources") {
      error.value = t("knowledge.theseSourceSessionsDoNot", {
        value: result.sessionIds.join(t("common.listSeparator")),
      });
      return;
    }
    if (result.outcome !== "knowledge_page_updated") {
      error.value = result.reason ?? t("knowledge.couldNotSaveTheKnowledge");
      return;
    }
    showToast(t("knowledge.savedAsVersion", { version: result.page.version }), "success");
    saving.value = false;
    emit("close");
  } catch (caught) {
    error.value = errorMessage(caught, t("knowledge.couldNotSaveTheKnowledge"));
  } finally {
    saving.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (!open || !props.page) return;
    editSession += 1;
    loadingLatest.value = false;
    baseVersion.value = props.page.version;
    seenRequestIds = (props.page.updateRequests ?? []).map(({ id }) => id);
    base.value = snapshotOf(props.page);
    title.value = props.page.title;
    sections.value = props.page.sections.map((section, index) => ({
      ...blankSection(index),
      heading: section.heading,
      content: section.content,
      sources: section.sourceSessionIds.join("\n"),
    }));
    if (sections.value.length === 0) addSection();
    error.value = "";
    resetMergeState();
  },
  { immediate: true },
);
</script>

<template>
  <UiDialog
    :open="open"
    :title="t('knowledge.editKnowledgePage')"
    :description="t('knowledge.savingCreatesANewVersion')"
    size="lg"
    :busy="saving"
    @close="requestClose"
  >
    <form id="knowledge-page-editor-form" ref="form" class="page-editor" @submit.prevent="save">
      <UiFlash v-if="error" tone="danger">{{ error }}</UiFlash>
      <UiFlash
        v-if="page?.unreadable?.includes('sections')"
        tone="attention"
        data-testid="knowledge-page-editor-unreadable"
        >{{ t("knowledge.sectionsUnreadableEdit") }}</UiFlash
      >
      <UiFlash v-if="conflictVersion !== null" tone="attention">
        <span>{{ t("knowledge.pageChangedWhileEditing", { version: conflictVersion }) }}</span>
        <span v-if="loadError" class="page-editor__error">{{ t("knowledge.couldNotLoadLatestVersion") }}</span>
        <div class="page-editor__actions">
          <UiButton size="sm" :loading="loadingLatest" @click="loadLatest">{{
            loadError ? t("knowledge.retryLoadingLatest") : t("knowledge.viewLatestVersion")
          }}</UiButton>
          <UiButton size="sm" @click="copyDraft">{{ t("knowledge.copyDraft") }}</UiButton>
        </div>
      </UiFlash>
      <UiFlash v-if="unmatchedVersion !== null" tone="attention">
        <span>{{ t("knowledge.cannotMatchSections", { version: unmatchedVersion }) }}</span>
        <div class="page-editor__actions">
          <UiButton size="sm" @click="copyDraft">{{ t("knowledge.copyDraft") }}</UiButton>
        </div>
      </UiFlash>
      <UiFlash v-if="mergeNotice" :tone="openConflicts > 0 ? 'attention' : 'success'">
        <span>{{ t("knowledge.mergedOnVersion", { version: mergeNotice.version }) }}</span>
        <span v-if="mergeNotice.identical">{{ t("knowledge.mergeNothingLeft") }}</span>
        <span v-if="mergeNotice.orderNote">{{ t("knowledge.mergeOrderNote") }}</span>
        <span v-if="openConflicts > 0">{{ t("knowledge.conflictsRemaining", { count: openConflicts }) }}</span>
        <div class="page-editor__actions">
          <UiButton size="sm" @click="restoreDraft">{{ t("knowledge.restoreMyDraft") }}</UiButton>
          <UiButton size="sm" @click="copyDraft">{{ t("knowledge.copyDraft") }}</UiButton>
        </div>
      </UiFlash>
      <UiField
        v-if="copyFallback && canCopyDraft"
        :label="t('knowledge.draftTextLabel')"
        :hint="t('knowledge.copyDraftManually')"
      >
        <UiTextarea :model-value="copyFallback" :rows="8" mono readonly @focus="selectAll" />
      </UiField>
      <KnowledgePageLimitNotice :sections="trimmedSections" />
      <UiField :label="t('knowledge.title')"
        ><UiTextInput :model-value="title" :maxlength="TEXT_LIMITS.pageTitle" required @update:model-value="setTitle"
      /></UiField>
      <KnowledgePageLatestValue
        v-if="titleLatest !== null"
        :title="t('knowledge.latestVersionLabel', { version: baseVersion })"
        :value="titleLatest"
        :keep-label="t('knowledge.keepMine')"
        :use-label="t('knowledge.useLatest')"
        @keep="titleLatest = null"
        @use="useLatestTitle"
      />
      <fieldset v-for="(section, index) in sections" :key="section.key" class="page-editor__section">
        <legend>
          {{ t("knowledge.section", { value: index + 1 }) }}
          <span v-if="section.fromVersion !== null" class="page-editor__tag">{{
            t("knowledge.fromVersionTag", { version: section.fromVersion })
          }}</span>
        </legend>
        <KnowledgePageLatestValue
          v-if="section.structure === 'deletedInLatest'"
          :title="t('knowledge.sectionDeletedInLatest')"
          :keep-label="t('knowledge.keepMySection')"
          :use-label="t('knowledge.discardSection')"
          @keep="resolveStructure(index, true)"
          @use="resolveStructure(index, false)"
        />
        <KnowledgePageLatestValue
          v-if="section.structure === 'deletedInDraft'"
          :title="t('knowledge.sectionDeletedInDraft')"
          :keep-label="t('knowledge.keepLatestSection')"
          :use-label="t('knowledge.deleteSection')"
          @keep="resolveStructure(index, true)"
          @use="resolveStructure(index, false)"
        />
        <div class="page-editor__heading">
          <UiField :label="t('knowledge.sectionTitle')"
            ><UiTextInput
              :model-value="section.heading"
              :maxlength="TEXT_LIMITS.pageHeading"
              required
              @update:model-value="setField(section, 'heading', $event)"
          /></UiField>
          <UiIconButton
            data-remove
            :icon="PhTrash"
            :label="t('knowledge.removeSection', { value: index + 1 })"
            :disabled="sections.length === 1"
            @click="removeSection(index)"
          />
        </div>
        <KnowledgePageLatestValue
          v-if="section.latestHeading !== null"
          :title="t('knowledge.latestVersionLabel', { version: baseVersion })"
          :value="section.latestHeading"
          :keep-label="t('knowledge.keepMine')"
          :use-label="t('knowledge.useLatest')"
          @keep="keepMineField(section, 'heading')"
          @use="useLatestField(section, 'heading')"
        />
        <UiField :label="t('common.body')"
          ><UiTextarea
            :model-value="section.content"
            :rows="4"
            :maxlength="TEXT_LIMITS.pageContent"
            required
            @update:model-value="setField(section, 'content', $event)"
        /></UiField>
        <KnowledgePageLatestValue
          v-if="section.latestContent !== null"
          :title="t('knowledge.latestVersionLabel', { version: baseVersion })"
          :value="section.latestContent"
          :keep-label="t('knowledge.keepMine')"
          :use-label="t('knowledge.useLatest')"
          @keep="keepMineField(section, 'content')"
          @use="useLatestField(section, 'content')"
        />
        <UiField :label="t('knowledge.sourceSessionId')" :hint="t('knowledge.onePerLineWithoutA')">
          <UiTextarea
            :model-value="section.sources"
            :rows="2"
            mono
            @update:model-value="setField(section, 'sources', $event)"
          />
        </UiField>
        <KnowledgePageLatestValue
          v-if="section.latestSources !== null"
          :title="t('knowledge.latestVersionLabel', { version: baseVersion })"
          :value="section.latestSources"
          mono
          :keep-label="t('knowledge.keepMine')"
          :use-label="t('knowledge.useLatest')"
          @keep="keepMineField(section, 'sources')"
          @use="useLatestField(section, 'sources')"
        />
      </fieldset>
      <UiButton :icon="PhPlus" :disabled="sections.length >= maxSections" @click="addSection">{{
        t("knowledge.addSection")
      }}</UiButton>
    </form>
    <template #footer>
      <UiButton :disabled="saving" @click="requestClose">{{ t("common.cancel") }}</UiButton>
      <UiButton
        variant="primary"
        type="submit"
        form="knowledge-page-editor-form"
        :loading="saving"
        :disabled="openConflicts > 0"
        :disabled-reason="openConflicts > 0 ? t('knowledge.conflictsRemaining', { count: openConflicts }) : undefined"
        >{{ t("knowledge.saveNewVersion") }}</UiButton
      >
    </template>
  </UiDialog>
</template>

<style scoped>
.page-editor {
  display: grid;
  gap: var(--space-4);
}

.page-editor__section {
  display: grid;
  gap: var(--space-3);
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
}

.page-editor__section legend {
  padding-inline: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.page-editor__heading {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: var(--space-2);
}
</style>

.page-editor__error { color: var(--danger); } .page-editor__actions { display: flex; flex-wrap: wrap; gap:
var(--space-2); margin-top: var(--space-1); } .page-editor__tag { margin-left: var(--space-2); color: var(--accent); }
