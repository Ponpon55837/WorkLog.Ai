import { computed, ref, type ComputedRef } from "vue";
import { storeToRefs } from "pinia";
import { useToast } from "./useToast";
import { useKnowledgePagesStore } from "../stores/knowledge-pages";
import { t } from "../i18n";
import { downloadText } from "../utils/download";
import { errorMessage } from "../utils/format";
import { knowledgePageMarkdown } from "../utils/knowledge-page-markdown";
import { knowledgePageQuestion, knowledgePageTitle } from "../utils/knowledge-page-words";

/** Downloads the version on screen as Markdown. The click fixes which version; its read by ID is what gets written. */
export function useKnowledgePageDownload(): {
  label: ComputedRef<string>;
  loading: ComputedRef<boolean>;
  disabledReason: ComputedRef<string | undefined>;
  download: (projectName: string, sourceTitles: ReadonlyMap<string, string>) => Promise<void>;
} {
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
  const label = computed(() =>
    target.value && !disabledReason.value
      ? t("knowledge.downloadVersionMarkdown", { version: target.value.version })
      : t("knowledge.downloadMarkdown"),
  );

  async function download(projectName: string, sourceTitles: ReadonlyMap<string, string>): Promise<void> {
    const page = openPage.value;
    const shown = target.value;
    if (!page || !shown?.versionId || loading.value || disabledReason.value) return;
    const { versionId, version } = shown;
    const titlesOnScreen = new Map(sourceTitles);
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
        title: knowledgePageTitle(read.version.title, page.slug),
        question: knowledgePageQuestion(read.version.question, page.slug),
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

  return { label, loading, disabledReason, download };
}
