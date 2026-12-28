<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhArrowRight, PhCheck, PhCheckCircle, PhSlidersHorizontal, PhX } from "@phosphor-icons/vue";
import {
  ATTENTION_KINDS,
  isAttentionItemGroup,
  type AttentionItem,
  type AttentionItemGroup,
  type OutstandingItem,
} from "@work-intelligence/core";
import UiButton from "../ui/UiButton.vue";
import UiSelect from "../ui/UiSelect.vue";
import TodayRow from "./TodayRow.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import AttentionPointer from "./AttentionPointer.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { useAttentionStore } from "../../stores/attention";
import { useProjectsStore } from "../../stores/projects";
import {
  attentionGroupRoute,
  attentionReasonKey,
  attentionKindKeys,
  isWaitingForAgent,
  outstandingSince,
  outstandingTitle,
  remindersIn,
  waitingInGroup,
} from "../../utils/attention";
import { attentionKindIcons } from "../../utils/today";
import { formatDate, formatDayTime, formatPointerTime } from "../../utils/format";
import { t, type MessageKey } from "../../i18n";

const props = defineProps<{
  selectedId: string | null;
  /** On a narrow screen the first pointer is a card with its actions, so it can be settled without opening it. */
  card?: boolean;
  reviewing: (id: string) => boolean;
}>();

const emit = defineEmits<{
  select: [item: AttentionItem];
  review: [item: AttentionItem, reviewStatus: "confirmed" | "rejected"];
  /** The pointers on screen, in reading order, and the merged row when one heads the list. */
  rows: [items: AttentionItem[], leadGroupId: string | undefined];
}>();

const openGroupIds = defineModel<string[]>("openGroupIds", { required: true });

const groupTitleKeys: Record<AttentionItemGroup["kind"], MessageKey> = {
  decision: "attention.groupTitles.decision",
  knowledge: "attention.groupTitles.knowledge",
  knowledge_page: "attention.groupTitles.knowledgePage",
};

const store = useAttentionStore();
const {
  kind,
  view,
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

const box = ref<HTMLElement | null>(null);
const filtersToggled = ref(false);

// The two choices stay folded; what they narrow to is said in words, so a folded filter still shows.
const filtered = computed(() => kind.value !== "" || view.value !== "visible");
const filterSummary = computed(() =>
  [view.value === "suppressed" ? t("attention.suppressedView") : "", kind.value ? t(attentionKindKeys[kind.value]) : ""]
    .filter(Boolean)
    .join(t("common.listSeparator")),
);

const kindItems = computed(() => [
  { value: "" as const, label: t("common.allKinds") },
  ...ATTENTION_KINDS.map((value) => ({ value, label: t(attentionKindKeys[value]) })),
]);
const viewItems = computed(() => [
  { value: "visible" as const, label: t("attention.visibleView") },
  { value: "suppressed" as const, label: t("attention.suppressedView") },
]);
const suppressedCount = computed(() => result.value?.suppressedCount ?? 0);
// The number put away stands on the button that leads to them, and is counted nowhere else.
const putAway = computed(() =>
  suppressedCount.value ? t("attention.putAway", { count: suppressedCount.value }) : undefined,
);
const toggleLabel = computed(() =>
  [filtered.value ? t("attention.filtersOn") : t("attention.filters"), putAway.value].filter(Boolean).join(" · "),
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
const visibleRows = computed(() =>
  entries.value.flatMap((entry) => {
    if (!isAttentionItemGroup(entry)) return [entry];
    return isGroupOpen(entry) ? entry.preview : [];
  }),
);
const leadGroupId = computed(() => {
  const [first] = entries.value;
  return first && isAttentionItemGroup(first) ? first.id : undefined;
});
const cardItem = computed(() => {
  const [first] = entries.value;
  return props.card && first && !isAttentionItemGroup(first) ? first : undefined;
});
const listEntries = computed(() => (cardItem.value ? entries.value.slice(1) : entries.value));
// What the card above already shows is not counted again.
const listCount = computed(() => listTotal.value - (cardItem.value ? 1 : 0));

function isWaiting(item: AttentionItem): boolean {
  return isWaitingForAgent(item, openDecisionRequestAt.value);
}

function groupTitle(group: AttentionItemGroup): string {
  return t(groupTitleKeys[group.kind], { count: group.count });
}

function groupSub(group: AttentionItemGroup): string {
  const project =
    group.preview[0]?.projectName ||
    projects.value.find((entry) => entry.id === group.projectId)?.name ||
    group.projectId;
  const waiting = waitingInGroup(group, openDecisionRequestAt.value);
  return [
    project,
    // Decisions wait for one reason, which the title gives; the other kinds have a row for each reason.
    group.kind === "decision" ? "" : t(attentionReasonKey(group, group.reason), { count: group.count }),
    t("attention.groupLatest", { when: formatDayTime(group.updatedAt) }),
    waiting === undefined
      ? ""
      : waiting === group.count
        ? t("attention.waitingForAgent")
        : t("attention.groupWaiting", { waiting }),
  ]
    .filter(Boolean)
    .join(" · ");
}

function isGroupOpen(group: AttentionItemGroup): boolean {
  return openGroupIds.value.includes(group.id);
}

function toggleGroup(group: AttentionItemGroup): void {
  openGroupIds.value = isGroupOpen(group)
    ? openGroupIds.value.filter((id) => id !== group.id)
    : [...openGroupIds.value, group.id];
}

function projectName(item: AttentionItem): string {
  return (
    item.projectName || projects.value.find((project) => project.id === item.projectId)?.name || t("common.allProjects")
  );
}

function itemTitle(item: AttentionItem, only?: OutstandingItem): string {
  if (item.kind === "outstanding") return outstandingTitle(item, only);
  return item.title || t(attentionKindKeys[item.kind]);
}

function itemSub(item: AttentionItem, only?: OutstandingItem): string {
  const parts = [
    projectName(item),
    isWaiting(item)
      ? t("attention.waitingForAgent")
      : item.kind === "outstanding"
        ? outstandingSince(item, only)
        : t(attentionReasonKey(item, item.reason), { count: item.count ?? 1 }),
  ];
  if (item.preference?.snoozedUntil)
    parts.push(t("attention.until", { date: formatDate(item.preference.snoozedUntil) }));
  return parts.filter(Boolean).join(" · ");
}

function itemSide(item: AttentionItem): string {
  return formatPointerTime(item.updatedAt);
}

function itemTone(item: AttentionItem): string | undefined {
  if (item.reason === "failed") return "danger";
  return isWaiting(item) ? "accent" : undefined;
}

function canReview(item: AttentionItem): boolean {
  return view.value === "visible" && item.kind === "decision" && item.reason === "pending" && Boolean(item.projectId);
}

function clearFilters(): void {
  kind.value = "";
  view.value = "visible";
}

/** Brings the list into view and hands it the keyboard. */
function reveal(): void {
  box.value?.scrollIntoView({ block: "start" });
  box.value?.focus({ preventScroll: true });
}

watch([visibleRows, leadGroupId], ([rows, lead]) => emit("rows", rows, lead), { immediate: true });

defineExpose({ reveal });
</script>

<template>
  <section ref="box" tabindex="-1" class="attention" data-testid="attention-box">
    <div v-if="cardItem" class="attention__card" :data-row="cardItem.id">
      <div class="attention__card-kind">
        <component :is="attentionKindIcons[cardItem.kind]" :size="18" aria-hidden="true" />{{
          t(attentionKindKeys[cardItem.kind])
        }}
      </div>
      <AttentionPointer v-slot="{ only }" :item="cardItem">
        <div class="attention__card-title">{{ itemTitle(cardItem, only) }}</div>
        <div class="attention__card-sub">{{ itemSub(cardItem, only) }}</div>
      </AttentionPointer>
      <div class="attention__card-actions">
        <template v-if="canReview(cardItem)">
          <UiButton
            variant="primary"
            :icon="PhCheck"
            :loading="reviewing(cardItem.sourceId)"
            :disabled="reviewing(cardItem.sourceId)"
            @click="emit('review', cardItem, 'confirmed')"
            >{{ t("common.confirm") }}</UiButton
          >
          <UiButton
            :icon="PhX"
            :disabled="reviewing(cardItem.sourceId)"
            @click="emit('review', cardItem, 'rejected')"
            >{{ t("knowledge.overturnDecision") }}</UiButton
          >
        </template>
        <UiButton variant="link" @click="emit('select', cardItem)">{{ t("attention.readMore") }}</UiButton>
      </div>
    </div>
    <div class="attention__head">
      <h2 class="attention__title">{{ cardItem ? t("attention.upNext") : t("dashboard.needsAttention") }}</h2>
      <span v-if="loaded && listCount > 0" class="attention__count">{{ listCount }}</span>
      <UiButton
        :class="['attention__toggle', { 'is-filtered': filtered }]"
        variant="invisible"
        :size="putAway ? 'sm' : 'md'"
        :icon="PhSlidersHorizontal"
        :icon-only="!putAway"
        :label="putAway ?? toggleLabel"
        :aria-label="toggleLabel"
        :aria-expanded="filtersToggled"
        data-testid="attention-filters"
        @click="filtersToggled = !filtersToggled"
      />
    </div>
    <div v-if="filtersToggled" class="attention__filters">
      <UiSelect v-model="view" :label="t('attention.view')" :options="viewItems" default-value="visible" size="sm" />
      <UiSelect v-model="kind" :label="t('common.kind')" :options="kindItems" default-value="" size="sm" />
    </div>
    <p v-if="filtered" class="attention__filtered" data-testid="attention-filtered">
      {{ t("attention.filteredTo", { filters: filterSummary }) }}
      <UiButton size="sm" variant="link" @click="clearFilters">{{ t("common.clearFilters") }}</UiButton>
    </p>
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
      :icon="hasIncomplete || suppressedCount || view === 'suppressed' ? undefined : PhCheckCircle"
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
    <ul v-else-if="listEntries.length" class="attention__list" :aria-label="t('attention.list')">
      <template v-for="entry in listEntries" :key="entry.id">
        <li v-if="!isAttentionItemGroup(entry)" :data-row="entry.id">
          <AttentionPointer v-slot="{ only }" :item="entry">
            <TodayRow
              :icon="attentionKindIcons[entry.kind]"
              :icon-label="t(attentionKindKeys[entry.kind])"
              :icon-tone="itemTone(entry)"
              :title="itemTitle(entry, only)"
              :sub="itemSub(entry, only)"
              :side="itemSide(entry)"
              :selected="selectedId === entry.id"
              @select="emit('select', entry)"
            />
          </AttentionPointer>
        </li>
        <li v-else class="attention__group" data-testid="attention-group">
          <TodayRow
            :icon="attentionKindIcons[entry.kind]"
            :icon-label="t(attentionKindKeys[entry.kind])"
            :title="groupTitle(entry)"
            :sub="groupSub(entry)"
            :expanded="isGroupOpen(entry)"
            @select="toggleGroup(entry)"
          >
            <template #actions>
              <UiButton
                size="sm"
                variant="invisible"
                :icon="PhArrowRight"
                icon-only
                :label="t('attention.openSource')"
                :aria-label="t('attention.openSource')"
                :to="attentionGroupRoute(entry)"
              />
            </template>
          </TodayRow>
          <ul v-if="isGroupOpen(entry)" class="attention__children" :aria-label="groupTitle(entry)">
            <li v-for="child in entry.preview" :key="child.id" :data-row="child.id">
              <TodayRow
                :icon="attentionKindIcons[child.kind]"
                :icon-label="t(attentionKindKeys[child.kind])"
                :icon-tone="itemTone(child)"
                :title="itemTitle(child)"
                :sub="itemSub(child)"
                :side="itemSide(child)"
                :selected="selectedId === child.id"
                @select="emit('select', child)"
              />
            </li>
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
    <div v-if="footed" class="attention__foot">
      <span data-testid="attention-shown">{{ t("attention.shownOf", { shown: shownCount, count: listTotal }) }}</span>
      <UiButton
        v-if="hasMore"
        size="sm"
        data-testid="attention-more"
        :loading="loadingMore"
        @click="store.loadMore()"
        >{{ t("attention.loadMore") }}</UiButton
      >
    </div>
  </section>
</template>

<style scoped>
.attention__head {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-2) var(--space-1);
  background: var(--bg-canvas);
}

.attention__title {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.attention__count {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.attention__toggle {
  margin-left: auto;
}

.attention__toggle.is-filtered {
  background: var(--accent-soft);
  color: var(--accent);
}

.attention__filtered {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: 0 var(--space-2) var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: 0 var(--space-2) var(--space-2);
}

.attention__note {
  margin: 0;
  padding: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.attention__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention__list,
.attention__children {
  margin: 0;
  padding: 0;
  list-style: none;
}

.attention__children {
  padding-left: var(--space-6);
}

.attention__more {
  padding: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention__card {
  display: grid;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
  overflow-wrap: anywhere;
}

.attention__card-kind {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention__card-title {
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.3;
}

.attention__card-sub {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.attention__card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
</style>
