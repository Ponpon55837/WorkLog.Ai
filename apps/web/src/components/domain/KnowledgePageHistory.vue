<script setup lang="ts">
import { nextTick, useTemplateRef } from "vue";
import { storeToRefs } from "pinia";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { formatDate, formatRelative } from "../../utils/format";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { t } from "../../i18n";

/** The versions of the page on screen; choosing one shows it where the page is read. */
const authorLabels = { agent: "Agent", web: t("knowledge.editedByHand") } as const;

const pagesStore = useKnowledgePagesStore();
const {
  openPage,
  versions,
  versionsLoading,
  versionsError,
  shownVersionId,
  hasOlderVersions,
  olderVersionsLoading,
  olderVersionsError,
} = storeToRefs(pagesStore);

const historyFold = useTemplateRef<InstanceType<typeof UiDisclosure>>("historyFold");

async function reveal(): Promise<void> {
  await nextTick();
  const details = historyFold.value?.$el as HTMLDetailsElement | undefined;
  if (!details) return;
  details.open = true;
  details.scrollIntoView?.({ block: "nearest" });
  details.querySelector("summary")?.focus({ preventScroll: true });
}

defineExpose({ reveal });
</script>

<template>
  <UiDisclosure
    ref="historyFold"
    class="page-history"
    data-testid="knowledge-page-history"
    :title="t('knowledge.versionHistory')"
    :count="versionsLoading || hasOlderVersions ? undefined : versions.length"
  >
    <UiSkeleton v-if="versionsLoading" variant="text" :count="3" />
    <UiFlash v-else-if="versionsError" tone="danger">{{ versionsError }}</UiFlash>
    <ol v-else class="page-history__versions">
      <li v-for="version in versions" :key="version.id">
        <button
          type="button"
          class="page-history__version"
          :aria-current="
            (shownVersionId ?? undefined) === version.id ||
            (shownVersionId === null && version.version === openPage?.version)
              ? 'true'
              : undefined
          "
          @click="pagesStore.showVersion(version.id)"
        >
          <strong>{{ t("knowledge.version", { version: version.version }) }}</strong>
          <span>{{ authorLabels[version.author] }}</span>
          <time :datetime="version.createdAt" :title="formatDate(version.createdAt)">{{
            formatRelative(version.createdAt)
          }}</time>
        </button>
      </li>
    </ol>
    <UiFlash v-if="olderVersionsError" tone="danger">{{ olderVersionsError }}</UiFlash>
    <UiButton
      v-if="hasOlderVersions && !versionsLoading"
      size="sm"
      :loading="olderVersionsLoading"
      @click="pagesStore.loadOlderVersions()"
      >{{ t("knowledge.loadOlderVersions") }}</UiButton
    >
  </UiDisclosure>
</template>

<style scoped>
.page-history {
  margin-top: var(--space-4);
  border: 0;
}

.page-history :deep(summary) {
  padding-inline: 0;
  border-bottom: 0;
  background: none;
}

.page-history__versions {
  display: grid;
  gap: var(--space-1);
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.page-history__version {
  display: flex;
  flex-wrap: wrap;
  width: 100%;
  gap: var(--space-1) var(--space-3);
  align-items: baseline;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  font: inherit;
  font-size: var(--text-sm);
  text-align: start;
  cursor: pointer;
}

.page-history__version[aria-current="true"] {
  border-color: var(--accent);
}

.page-history__version span,
.page-history__version time {
  color: var(--fg-muted);
}

.page-history__version time {
  margin-inline-start: auto;
}
</style>
