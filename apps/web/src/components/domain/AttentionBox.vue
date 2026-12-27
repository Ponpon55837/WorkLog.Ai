<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { ArrowRight, ChevronDown, ChevronRight, CircleCheckBig, Filter, FolderGit2 } from "lucide-vue-next";
import {
  ATTENTION_KINDS,
  isAttentionItemGroup,
  type AttentionItem,
  type AttentionItemGroup,
  type UpdateAttentionPreference,
} from "@work-intelligence/core";
import AttentionItemRow from "./AttentionItemRow.vue";
import ProjectFilterMenu from "./ProjectFilterMenu.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiBox from "../ui/UiBox.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiButton from "../ui/UiButton.vue";
import UiCounter from "../ui/UiCounter.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { useDecisionReview } from "../../composables/useDecisionReview";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useToast } from "../../composables/useToast";
import { enumQuery, stringQuery, useRouteQuery } from "../../composables/useRouteQuery";
import { useAttentionStore } from "../../stores/attention";
import { useProjectsStore } from "../../stores/projects";
import {
  attentionGroupRoute,
  attentionReasonKeys,
  attentionKindKeys,
  isWaitingForAgent,
  remindersIn,
  waitingInGroup,
} from "../../utils/attention";
import { errorMessage, formatRelative } from "../../utils/format";
import { t, type MessageKey } from "../../i18n";

const groupTitleKeys: Record<AttentionItemGroup["kind"], MessageKey> = {
  decision: "attention.groupTitles.decision",
  knowledge: "attention.groupTitles.knowledge",
  knowledge_page: "attention.groupTitles.knowledgePage",
};

const store = useAttentionStore();
const {
  projectId,
  kind,
  view,
  saving,
  result,
  entries,
  shownCount,
  listTotal,
  groups,
  loaded,
  loading,
  error,
  skipped,
  hasIncomplete,
  hasMore,
  loadingMore,
  moreError,
  readingOn,
  openDecisionRequestAt,
} = storeToRefs(store);
const { projects } = storeToRefs(useProjectsStore());
const { showToast } = useToast();
const { isReviewing, review } = useDecisionReview();
const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
useRouteQuery("attentionView", view, enumQuery(["visible", "suppressed"], "visible"));
useRouteQuery("attentionProject", projectId, stringQuery());
useRouteQuery("attentionKind", kind, enumQuery(["", ...ATTENTION_KINDS], ""));

const box = ref<InstanceType<typeof UiBox> | null>(null);
const actionError = ref("");
const openGroupIds = ref<string[]>([]);

const kindItems = computed(() => [
  { value: "" as const, label: t("common.allKinds") },
  ...ATTENTION_KINDS.map((value) => ({ value, label: t(attentionKindKeys[value]) })),
]);
const viewItems = computed(() => [
  { value: "visible" as const, label: t("attention.visibleView") },
  { value: "suppressed" as const, label: t("attention.suppressedView") },
]);
const suppressedCount = computed(() => result.value?.suppressedCount ?? 0);
const viewLabel = computed(() =>
  suppressedCount.value ? t("attention.viewPutAway", { count: suppressedCount.value }) : t("attention.view"),
);
const failedSources = computed(() =>
  groups.value
    .filter((group) => group.state === "failed")
    .map((group) => t("attention.sourceFailed", { source: t(attentionKindKeys[group.kind]) })),
);
const pendingSources = computed(() =>
  groups.value
    .filter((group) => group.state === "pending")
    .map((group) => t("attention.sourcePending", { source: t(attentionKindKeys[group.kind]) })),
);
const mergedRows = computed(() => (entries.value.length < shownCount.value ? entries.value.length : 0));
const footed = computed(() =>
  hasMore.value
    ? entries.value.length > 0 || Boolean(moreError.value)
    : Math.max(shownCount.value, listTotal.value) > remindersIn(result.value?.items ?? []),
);

function isWaiting(item: AttentionItem): boolean {
  return isWaitingForAgent(item, openDecisionRequestAt.value);
}

function groupTitle({ kind, projectId, count, preview }: AttentionItemGroup): string {
  const project = preview[0]?.projectName || projects.value.find((entry) => entry.id === projectId)?.name || projectId;
  return t(groupTitleKeys[kind], { project, count });
}

function groupMeta(group: AttentionItemGroup): string {
  const waiting = waitingInGroup(group, openDecisionRequestAt.value);
  const updated = formatRelative(group.updatedAt);
  return waiting !== undefined && waiting < group.count
    ? t("attention.groupMetaWaiting", { updated, waiting })
    : t("attention.groupMeta", { source: t(attentionKindKeys[group.kind]), updated });
}

function groupWaiting(group: AttentionItemGroup): boolean {
  return waitingInGroup(group, openDecisionRequestAt.value) === group.count;
}

function groupLabel(group: AttentionItemGroup): string {
  return groupWaiting(group)
    ? t("attention.waitingForAgent")
    : t(attentionReasonKeys[group.reason], { count: group.count });
}

function isGroupOpen(group: AttentionItemGroup): boolean {
  return openGroupIds.value.includes(group.id);
}

function toggleGroup(group: AttentionItemGroup): void {
  openGroupIds.value = isGroupOpen(group)
    ? openGroupIds.value.filter((id) => id !== group.id)
    : [...openGroupIds.value, group.id];
}

function reveal(): void {
  const element = box.value?.$el as HTMLElement | undefined;
  element?.scrollIntoView({ behavior: reduceMotion.value ? "auto" : "smooth", block: "start" });
  element?.focus({ preventScroll: true });
}

async function changePreference(item: AttentionItem, action: UpdateAttentionPreference["action"]): Promise<void> {
  if (!item.projectId || !item.preference || saving.value) return;
  actionError.value = "";
  try {
    await store.setPreference({
      projectId: item.projectId,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: item.preference.revision,
      action,
    });
    showToast(t("attention.preferenceSaved"), "success");
  } catch (error) {
    actionError.value = errorMessage(error, t("attention.preferenceFailed"));
  }
}

watch([projectId, kind, view], () => {
  openGroupIds.value = [];
});

onMounted(() => store.setActive(true));
onBeforeUnmount(() => store.setActive(false));

defineExpose({ reveal });
</script>

<template>
  <UiBox ref="box" tabindex="-1" class="attention" data-testid="attention-box">
    <template #header>
      <UiBoxTitle :title="t('dashboard.needsAttention')" />
      <UiCounter v-if="result?.total" :count="result.total" tone="attention" />
      <div class="attention__filters">
        <UiActionMenu
          v-model="view"
          :label="viewLabel"
          :items="viewItems"
          :icon="Filter"
          default-value="visible"
          size="sm"
        />
        <ProjectFilterMenu v-model="projectId" :icon="FolderGit2" size="sm" />
        <UiActionMenu
          v-model="kind"
          :label="t('common.kind')"
          :items="kindItems"
          :icon="Filter"
          default-value=""
          size="sm"
        />
      </div>
    </template>
    <UiFlash v-if="actionError" tone="danger"
      >{{ actionError
      }}<template #actions
        ><UiButton
          size="sm"
          @click="
            store.reload();
            actionError = '';
          "
          >{{ t("common.refresh") }}</UiButton
        ></template
      ></UiFlash
    >
    <UiFlash v-if="error" tone="danger"
      >{{ error
      }}<template #actions
        ><UiButton size="sm" :loading="loading" @click="store.reload()">{{ t("common.retry") }}</UiButton></template
      ></UiFlash
    >
    <UiFlash v-for="warning in failedSources" :key="warning" tone="attention"
      >{{ warning
      }}<template #actions
        ><UiButton size="sm" :loading="loading" @click="store.reload()">{{ t("common.retry") }}</UiButton></template
      ></UiFlash
    >
    <UiFlash v-for="notice in pendingSources" :key="notice" tone="attention" data-testid="attention-pending">{{
      notice
    }}</UiFlash>
    <UiSkeleton
      v-if="(!loaded && !error) || (!entries.length && readingOn)"
      variant="text"
      :count="3"
      :label="t('attention.loading')"
    />
    <UiEmptyState
      v-else-if="skipped"
      compact
      :title="t('common.trackingIsNotEnabledFor')"
      :description="t('attention.scopeSkipped')"
    />
    <UiEmptyState
      v-else-if="loaded && !entries.length && !moreError"
      compact
      :icon="hasIncomplete || suppressedCount || view === 'suppressed' ? undefined : CircleCheckBig"
      :title="
        hasIncomplete
          ? t('attention.unknownEmpty')
          : view === 'suppressed'
            ? t('attention.noSuppressed')
            : suppressedCount
              ? t('attention.allSuppressed', { count: suppressedCount })
              : t('attention.empty')
      "
      :description="suppressedCount ? t('attention.suppressedDescription') : t('attention.emptyDescription')"
    />
    <ul v-else-if="entries.length" class="attention__list" :aria-label="t('attention.list')">
      <template v-for="entry in entries" :key="entry.id">
        <AttentionItemRow
          v-if="!isAttentionItemGroup(entry)"
          :item="entry"
          :view="view"
          :waiting="isWaiting(entry)"
          :saving="saving"
          :reviewing="isReviewing(entry.sourceId)"
          @review="review({ id: entry.sourceId, projectId: entry.projectId }, $event)"
          @preference="changePreference(entry, $event)"
        />
        <li v-else class="attention__group" data-testid="attention-group">
          <UiBoxRow
            tag="div"
            wrap-trailing
            class="attention__group-row"
            :title="groupTitle(entry)"
            :meta="groupMeta(entry)"
          >
            <template #trailing>
              <UiLabel :tone="groupWaiting(entry) ? 'accent' : 'attention'">{{ groupLabel(entry) }}</UiLabel>
              <UiButton
                size="sm"
                :icon="isGroupOpen(entry) ? ChevronDown : ChevronRight"
                :aria-expanded="isGroupOpen(entry)"
                @click="toggleGroup(entry)"
                >{{
                  isGroupOpen(entry)
                    ? t("attention.collapseGroup")
                    : t("attention.expandGroup", { count: entry.preview.length })
                }}</UiButton
              >
              <UiButton size="sm" :to="attentionGroupRoute(entry)" :trailing-icon="ArrowRight">{{
                t("attention.openSource")
              }}</UiButton>
            </template>
          </UiBoxRow>
          <ul v-if="isGroupOpen(entry)" class="attention__children" :aria-label="groupTitle(entry)">
            <AttentionItemRow
              v-for="child in entry.preview"
              :key="child.id"
              nested
              :item="child"
              :view="view"
              :waiting="isWaiting(child)"
              :saving="saving"
              :reviewing="isReviewing(child.sourceId)"
              @review="review({ id: child.sourceId, projectId: child.projectId }, $event)"
              @preference="changePreference(child, $event)"
            />
            <li v-if="entry.count > entry.preview.length" class="attention__more">
              {{ t("attention.groupMore", { count: entry.count - entry.preview.length }) }}
            </li>
          </ul>
        </li>
      </template>
    </ul>
    <p v-if="mergedRows" class="attention__note" data-testid="attention-merged">
      {{ t("attention.mergedRows", { rows: mergedRows }) }}
    </p>
    <UiFlash v-if="moreError" tone="danger">{{ moreError }}</UiFlash>
    <template v-if="footed" #footer>
      <span data-testid="attention-shown">{{ t("attention.shownOf", { shown: shownCount, count: listTotal }) }}</span>
      <UiButton
        v-if="hasMore"
        size="sm"
        data-testid="attention-more"
        :loading="loadingMore"
        @click="store.loadMore()"
        >{{ t("attention.loadMore") }}</UiButton
      >
    </template>
  </UiBox>
</template>

<style scoped>
.attention__note {
  padding: var(--space-2) var(--space-4);
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-xs);
  overflow-wrap: anywhere;
}

.attention__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
}

.attention__list,
.attention__children {
  margin: 0;
  padding: 0;
  list-style: none;
}

.attention__group {
  border-top: 1px solid var(--border-muted);
}

.attention__group:first-child {
  border-top: 0;
}

.attention__children {
  border-top: 1px solid var(--border-muted);
}

.attention__group-row :deep(.ui-box-row__trailing) {
  flex-wrap: wrap;
  justify-content: flex-end;
}

.attention__group-row :deep(.ui-box-row__meta) {
  white-space: normal;
  overflow-wrap: anywhere;
}

.attention__more {
  padding: var(--space-2) var(--space-4) var(--space-2) var(--space-6);
  border-top: 1px solid var(--border-muted);
  background: var(--bg-subtle);
  color: var(--fg-muted);
  font-size: var(--text-xs);
}

@media (max-width: 639px) {
  .attention__group-row :deep(.ui-box-row__main) {
    flex-basis: 100%;
  }
}
</style>
