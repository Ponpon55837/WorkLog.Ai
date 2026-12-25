<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { PhDownloadSimple } from "@phosphor-icons/vue";
import { useToast } from "../../composables/useToast";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { t } from "../../i18n";
import { downloadText } from "../../utils/download";
import { errorMessage } from "../../utils/format";
import { knowledgePageMarkdown } from "../../utils/knowledge-page-markdown";
import UiButton from "../ui/UiButton.vue";

/** Downloads the version on screen as Markdown. The click fixes which version; its read by ID is what gets written. */
const props = defineProps<{ projectName: string; sourceTitles: ReadonlyMap<string, string> }>();

const pagesStore = useKnowledgePagesStore();
const { openPage, currentVersionId, shownVersionId, shownVersion, shownVersionLoading, versionsLoading } =
  storeToRefs(pagesStore);
const { showToast } = useToast();

const downloading = ref(false);

/** The version on screen. An older one that cannot be read is no target: the current one never stands in for it. */
const target = computed(() => {
  if (shownVersionId.value !== null) {
    const version = shownVersion.value;
    return version && { versionId: version.id, version: version.version, sections: version.sections };
  }
  const page = openPage.value;
  return page && { versionId: currentVersionId.value, version: page.version, sections: page.sections };
});
const loading = computed(
  () => downloading.value || shownVersionLoading.value || (shownVersionId.value === null && versionsLoading.value),
);
const disabledReason = computed(() => {
  const shown = target.value;
  if (shown && (shown.version === 0 || shown.sections.length === 0)) return t("knowledge.nothingToExport");
  return shown?.versionId ? undefined : t("knowledge.versionCannotBeRead");
});
const name = computed(() =>
  target.value ? t("knowledge.downloadVersionMarkdown", { version: target.value.version }) : undefined,
);

async function download(): Promise<void> {
  const page = openPage.value;
  const shown = target.value;
  if (!page || !shown?.versionId) return;
  const { versionId, version } = shown;
  const { projectName } = props;
  const titlesOnScreen = new Map(props.sourceTitles);
  downloading.value = true;
  try {
    const read = await pagesStore.readVersion(page.id, versionId);
    if (
      read.outcome !== "knowledge_page_version" ||
      read.version.id !== versionId ||
      read.version.version !== version
    ) {
      showToast(t("knowledge.versionCannotBeRead"), "danger");
      return;
    }
    const file = knowledgePageMarkdown({
      ...read.version,
      projectName,
      slug: page.slug,
      isCurrent: read.isCurrent,
      savedAt: read.version.createdAt,
      exportedAt: new Date().toISOString(),
      sourceTitles: new Map([...titlesOnScreen, ...read.sources.map((source) => [source.id, source.title] as const)]),
    });
    downloadText(file.content, file.filename);
    showToast(t("knowledge.downloadedVersionMarkdown", { version }), "success");
  } catch (error) {
    showToast(errorMessage(error, t("knowledge.couldNotDownloadMarkdown")), "danger");
  } finally {
    downloading.value = false;
  }
}
</script>

<template>
  <UiButton
    size="sm"
    :icon="PhDownloadSimple"
    :loading="loading"
    :disabled="Boolean(disabledReason)"
    :disabled-reason="disabledReason"
    :aria-label="name"
    v-bind="disabledReason || !name ? {} : { title: name }"
    @click="download"
    >{{ t("knowledge.downloadMarkdown") }}</UiButton
  >
</template>
