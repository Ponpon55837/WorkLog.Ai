<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import {
  PhArrowRight,
  PhCaretDown,
  PhCaretRight,
  PhCheck,
  PhCheckCircle,
  PhSlidersHorizontal,
  PhX,
} from "@phosphor-icons/vue";
import { ATTENTION_KINDS, type AttentionItem, type OutstandingItem } from "@work-intelligence/core";
import UiButton from "../ui/UiButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSelect from "../ui/UiSelect.vue";
import TodayRow from "./TodayRow.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import AttentionPointer from "./AttentionPointer.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { useAttentionStore } from "../../stores/attention";
import { useProjectsStore } from "../../stores/projects";
import {
  ATTENTION_GROUP_PREVIEW,
  attentionGroupRoute,
  attentionReasonKey,
  attentionSourceRoute,
  attentionKindKeys,
  groupAttentionItems,
  isWaitingForAgent,
  outstandingSince,
  outstandingTitle,
  sharedAttentionReason,
  type AttentionGroup,
  type GroupedAttentionKind,
} from "../../utils/attention";
import { attentionKindIcons } from "../../utils/today";
import { formatDate, formatPointerTime } from "../../utils/format";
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
  /** The pointers on screen, in reading order. */
  rows: [items: AttentionItem[]];
}>();

const openGroupIds = defineModel<string[]>("openGroupIds", { required: true });

const groupTitlePartialKeys: Record<GroupedAttentionKind, MessageKey> = {
  decision: "attention.groupTitlesPartial.decision",
  knowledge: "attention.groupTitlesPartial.knowledge",
  knowledge_page: "attention.groupTitlesPartial.knowledgePage",
};
const groupTitleKeys: Record<GroupedAttentionKind, MessageKey> = {
  decision: "attention.groupTitles.decision",
  knowledge: "attention.groupTitles.knowledge",
  knowledge_page: "attention.groupTitles.knowledgePage",
};

const store = useAttentionStore();
const {
  projectId,
  kind,
  view,
  result,
  items,
  groups,
  loaded,
  loading,
  error,
  skipped,
  hasIncomplete,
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
const failedSources = computed(() =>
  groups.value
    .filter((group) => group.state === "failed")
    .map((group) => t("attention.sourceFailed", { source: t(attentionKindKeys[group.kind]) })),
);
const partialCoverage = computed(() => {
  const partial = groups.value.filter((group) => group.state === "partial");
  if (!partial.length) return undefined;
  const kinds = [...new Set(partial.map((group) => group.kind))];
  const source = kinds.length === 1 ? kinds[0] : undefined;
  return {
    examined: partial.reduce((sum, group) => sum + group.examined, 0),
    available: partial.reduce((sum, group) => sum + group.available, 0),
    source,
    inKnowledge: source === "decision" || source === "knowledge" || source === "knowledge_page",
  };
});
// An exact project and kind filter asks for that list as it is, so it is never folded.
const folded = computed(() => !(projectId.value && kind.value));
const entries = computed(() =>
  folded.value ? groupAttentionItems(items.value) : items.value.map((item) => ({ type: "item" as const, item })),
);
// A count only reads true when the whole filtered result sits on this page.
const groupsComplete = computed(() => result.value?.total != null && (result.value.pageInfo.totalPages ?? 1) <= 1);
const mergedRows = computed(() => (entries.value.length < items.value.length ? entries.value.length : 0));
const visibleRows = computed(() =>
  entries.value.flatMap((entry) => {
    if (entry.type === "item") return [entry.item];
    return isGroupOpen(entry.group) ? groupPreview(entry.group) : [];
  }),
);
const cardItem = computed(() => {
  const first = entries.value[0];
  return props.card && first?.type === "item" ? first.item : undefined;
});
const listEntries = computed(() => (cardItem.value ? entries.value.slice(1) : entries.value));
// What the card above already shows is not counted again.
const listCount = computed(() => (result.value?.minimumTotal ?? 0) - (cardItem.value ? 1 : 0));
const countLabel = computed(() =>
  result.value?.total === null ? t("attention.atLeast", { count: listCount.value }) : String(listCount.value),
);

function isWaiting(item: AttentionItem): boolean {
  return isWaitingForAgent(item, openDecisionRequestAt.value);
}

function groupTitle(group: AttentionGroup): string {
  const project =
    group.items[0]?.projectName ||
    projects.value.find((entry) => entry.id === group.projectId)?.name ||
    group.projectId;
  return groupsComplete.value
    ? t(groupTitleKeys[group.kind], { project, count: group.items.length })
    : t(groupTitlePartialKeys[group.kind], { project });
}

function groupMeta(group: AttentionGroup): string {
  const waiting = group.items.filter(isWaiting).length;
  const updated = formatPointerTime(group.items[0]?.updatedAt ?? "", true);
  return groupsComplete.value && waiting > 0 && waiting < group.items.length
    ? t("attention.groupMetaWaiting", { updated, waiting })
    : t("attention.groupMeta", { source: t(attentionKindKeys[group.kind]), updated });
}

function groupWaiting(group: AttentionGroup): boolean {
  return group.items.every(isWaiting);
}

function groupLabel(group: AttentionGroup): string {
  if (groupWaiting(group)) return t("attention.waitingForAgent");
  const reason = sharedAttentionReason(group);
  return reason ? t(attentionReasonKey(group, reason), { count: group.items.length }) : t("attention.groupMixed");
}

function groupPreview(group: AttentionGroup): AttentionItem[] {
  return group.items.slice(0, ATTENTION_GROUP_PREVIEW);
}

function isGroupOpen(group: AttentionGroup): boolean {
  return openGroupIds.value.includes(group.id);
}

function toggleGroup(group: AttentionGroup): void {
  openGroupIds.value = isGroupOpen(group)
    ? openGroupIds.value.filter((id) => id !== group.id)
    : [...openGroupIds.value, group.id];
}

function projectName(item: AttentionItem): string {
  return (
    item.projectName ||
    projects.value.find((project) => project.id === item.projectId)?.name ||
    t("common.allTrackedProjects")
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

/** Open items say their time in the second line, so the right column would say it twice. */
function itemSide(item: AttentionItem): string | undefined {
  return item.kind === "outstanding" ? undefined : formatPointerTime(item.updatedAt);
}

function itemTone(item: AttentionItem): string | undefined {
  if (item.reason === "failed") return "danger";
  return isWaiting(item) ? "accent" : item.kind === "knowledge" ? "attention" : undefined;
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

watch(visibleRows, (rows) => emit("rows", rows), { immediate: true });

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
      <span v-if="loaded && listCount > 0" class="attention__count">{{ countLabel }}</span>
      <UiIconButton
        :class="['attention__toggle', { 'is-filtered': filtered }]"
        :icon="PhSlidersHorizontal"
        :label="filtered ? t('attention.filtersOn') : t('attention.filters')"
        size="sm"
        :aria-expanded="filtersToggled"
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
    <p v-if="loaded && suppressedCount" class="attention__note">
      {{ t("attention.suppressedCount", { count: suppressedCount }) }}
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
    <UiFlash v-if="partialCoverage" tone="attention" data-testid="attention-partial"
      >{{ t("attention.partialNotice", { examined: partialCoverage.examined, available: partialCoverage.available })
      }}<template #actions
        ><UiButton
          v-if="partialCoverage.source"
          size="sm"
          :to="attentionSourceRoute(partialCoverage.source, projectId || undefined)"
          :trailing-icon="PhArrowRight"
          >{{
            partialCoverage.inKnowledge
              ? t("attention.viewAllInKnowledge")
              : t("attention.viewAllOf", { source: t(attentionKindKeys[partialCoverage.source]) })
          }}</UiButton
        ></template
      ></UiFlash
    >
    <UiSkeleton v-if="!loaded && !error" variant="text" :count="3" :label="t('attention.loading')" />
    <UiEmptyState
      v-else-if="skipped"
      compact
      :title="t('common.trackingIsNotEnabledFor')"
      :description="t('attention.scopeSkipped')"
    />
    <UiEmptyState
      v-else-if="loaded && !entries.length"
      compact
      :icon="hasIncomplete || suppressedCount || view === 'suppressed' ? undefined : PhCheckCircle"
      :title="
        hasIncomplete
          ? t('attention.unknownEmpty')
          : view === 'suppressed'
            ? t('attention.noSuppressed')
            : suppressedCount
              ? t('attention.allSuppressed')
              : t('attention.empty')
      "
      :description="suppressedCount ? t('attention.suppressedDescription') : t('attention.emptyDescription')"
    />
    <ul v-else-if="listEntries.length" class="attention__list" :aria-label="t('attention.list')">
      <template v-for="entry in listEntries" :key="entry.type === 'item' ? entry.item.id : entry.group.id">
        <li v-if="entry.type === 'item'" :data-row="entry.item.id">
          <AttentionPointer v-slot="{ only }" :item="entry.item">
            <TodayRow
              :icon="attentionKindIcons[entry.item.kind]"
              :icon-label="t(attentionKindKeys[entry.item.kind])"
              :icon-tone="itemTone(entry.item)"
              :title="itemTitle(entry.item, only)"
              :sub="itemSub(entry.item, only)"
              :side="itemSide(entry.item)"
              :selected="selectedId === entry.item.id"
              @select="emit('select', entry.item)"
            />
          </AttentionPointer>
        </li>
        <li v-else class="attention__group" data-testid="attention-group">
          <TodayRow
            :icon="attentionKindIcons[entry.group.kind]"
            :icon-label="t(attentionKindKeys[entry.group.kind])"
            :title="groupTitle(entry.group)"
            :sub="`${groupLabel(entry.group)} · ${groupMeta(entry.group)}`"
            @select="toggleGroup(entry.group)"
          >
            <template #actions>
              <UiIconButton
                :icon="isGroupOpen(entry.group) ? PhCaretDown : PhCaretRight"
                :label="
                  isGroupOpen(entry.group)
                    ? t('attention.collapseGroup')
                    : t('attention.expandGroup', { count: groupPreview(entry.group).length })
                "
                size="sm"
                :aria-expanded="isGroupOpen(entry.group)"
                @click="toggleGroup(entry.group)"
              />
              <UiButton
                size="sm"
                variant="invisible"
                :icon="PhArrowRight"
                icon-only
                :label="t('attention.openSource')"
                :aria-label="t('attention.openSource')"
                :to="attentionGroupRoute(entry.group)"
              />
            </template>
          </TodayRow>
          <ul v-if="isGroupOpen(entry.group)" class="attention__children" :aria-label="groupTitle(entry.group)">
            <li v-for="child in groupPreview(entry.group)" :key="child.id" :data-row="child.id">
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
            <li v-if="entry.group.items.length > ATTENTION_GROUP_PREVIEW" class="attention__more">
              {{
                groupsComplete
                  ? t("attention.groupMore", { count: entry.group.items.length - ATTENTION_GROUP_PREVIEW })
                  : t("attention.groupMoreUnknown")
              }}
            </li>
          </ul>
        </li>
      </template>
    </ul>
    <p v-if="mergedRows" class="attention__note" data-testid="attention-merged">
      {{ t("attention.mergedRows", { rows: mergedRows }) }}
    </p>
  </section>
</template>

<style scoped>
.attention__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-2) var(--space-1);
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
