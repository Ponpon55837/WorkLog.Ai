<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import {
  PhCaretDown,
  PhCaretLeft,
  PhCaretUp,
  PhDotsThreeVertical,
  PhFolder,
  PhMagnifyingGlass,
  PhPath,
} from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import type { ThreadOwedThing, ThreadSummary } from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiCounter from "../ui/UiCounter.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import ThreadDetail from "./ThreadDetail.vue";
import ThreadView from "./ThreadView.vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useGraphStore } from "../../stores/graph";
import { useSessionsStore } from "../../stores/sessions";
import { useThreadsStore } from "../../stores/threads";
import { formatDayGroup, formatFullDate, formatWeekdayTime } from "../../utils/format";
import { verificationStatus } from "../../utils/status";
import { t } from "../../i18n";

const OWED_SHOWN = 5;

const graphStore = useGraphStore();
const { graphProjectId, graphSearch, pathFinderOpen } = storeToRefs(graphStore);
const store = useThreadsStore();
const {
  threads,
  selectedId,
  selectedMember,
  selectedMemberId,
  thread,
  owed,
  owedHasMore,
  missing,
  folds,
  member,
  listLoading,
  listHasMore,
  listCheckedNothing,
  listLoadingMore,
  listError,
  threadError,
  memberError,
} = storeToRefs(store);
const sessionsStore = useSessionsStore();

const wide = useMediaQuery("(min-width: 768px)");
const list = useTemplateRef<HTMLElement>("list");
const content = useTemplateRef<HTMLElement>("content");
/** A narrow screen shows the list until a thread is opened. */
const reading = ref(false);
/** The reader is wide enough for the right column; below it the member is read under its row. */
const beside = ref(false);
const owedExpanded = ref(false);
let observer: ResizeObserver | undefined;
/** The control that opened a whole Session, which gets the focus back when the Session closes. */
let opener: HTMLElement | null = null;

const projectChoice = computed({
  get: () => graphProjectId.value,
  set: (value: string) => graphStore.chooseGraphProject(value),
});
const position = computed(() => threads.value.findIndex((item) => item.startSessionId === selectedId.value));
const owedShown = computed(() => (owedExpanded.value ? owed.value : owed.value.slice(0, OWED_SHOWN)));
const setbacks = computed(() =>
  (thread.value?.rows ?? []).reduce((total, row) => {
    if (row.kind === "fold") return total + row.setbackCount;
    return total + (row.verificationStatus === "failed" || row.rejectedDecisionCount > 0 ? 1 : 0);
  }, 0),
);
const lead = computed(() => {
  const current = thread.value;
  if (!current) return "";
  const latest = current.rows.find((row) => row.kind === "session" && row.sessionId === current.latestSessionId);
  const counted = {
    count: current.sessionCount,
    time: formatWeekdayTime(current.latestAt),
    title: current.latestTitle,
    status: latest?.kind === "session" ? verificationStatus[latest.verificationStatus].label : "",
  };
  const owes = { count: current.owedCount };
  const stillOwes = current.atLeast ? t("threads.stillOwesAtLeast", owes) : t("threads.stillOwes", owes);
  const bad = { count: setbacks.value };
  return [
    current.atLeast ? t("threads.leadAtLeast", counted) : t("threads.lead", counted),
    current.owedCount > 0 ? stillOwes : t("threads.owesNothing"),
    setbacks.value === 0 ? "" : current.atLeast ? t("threads.setbacksAtLeast", bad) : t("threads.setbacks", bad),
  ]
    .filter(Boolean)
    .reduce((first, next) => t("threads.sentences", { first, next }));
});
const range = computed(() => {
  const current = thread.value;
  const first = current?.rows.find((row) => row.kind === "session");
  if (!current || first?.kind !== "session") return "";
  return t("threads.range", {
    project: current.projectName,
    from: formatFullDate(new Date(first.completedAt)),
    to: formatFullDate(new Date(current.latestAt)),
  });
});
const menuItems = computed(() => [{ value: "path", label: t("threads.findConnection"), icon: PhPath }]);

function rowMeta(item: ThreadSummary): string {
  const sessions = { count: item.sessionCount };
  const owes = { count: item.owedCount };
  const parts = [
    item.projectName,
    item.atLeast ? t("threads.sessionsAtLeast", sessions) : t("threads.sessions", sessions),
  ];
  if (item.owedCount > 0) parts.push(item.atLeast ? t("threads.owesAtLeast", owes) : t("threads.owes", owes));
  return parts.join(" · ");
}

function positionText(): string {
  if (position.value < 0) return "";
  const counted = { index: position.value + 1, total: threads.value.length };
  return listHasMore.value ? t("threads.positionAtLeast", counted) : t("threads.position", counted);
}

function owedLabel(item: ThreadOwedThing): string {
  if (item.kind === "decision") return t("threads.toConfirm");
  return item.kind === "outstanding" ? t("threads.notDone") : t("threads.verificationOwed");
}

function owedText(item: ThreadOwedThing): string {
  if (item.kind !== "verification") return item.text;
  const status = verificationStatus[item.text as keyof typeof verificationStatus];
  return `${item.title}（${status?.label ?? item.text}）`;
}

function open(sessionId: string): void {
  store.openThread(sessionId);
  reading.value = true;
}

function step(by: number): void {
  const next = threads.value[position.value + by];
  if (next) store.openThread(next.startSessionId);
}

async function back(): Promise<void> {
  reading.value = false;
  await nextTick();
  list.value?.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
}

function openSession(sessionId: string): void {
  opener = document.activeElement as HTMLElement | null;
  void sessionsStore.openSessionDetail(sessionId, { failureMessage: t("threads.couldNotLoadMember") });
}

function onMenu(): void {
  pathFinderOpen.value = true;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("input, textarea, select, [contenteditable], [role='menu'], [role='listbox']")) return;
  if (document.body.classList.contains("modal-open") || document.querySelector(".ui-side-panel")) return;
  if (event.key === "j") step(1);
  else if (event.key === "k") step(-1);
  else if (event.key === "Escape" && !wide.value && reading.value) void back();
  else return;
  event.preventDefault();
}

// The reader's width decides where the member is read; the element comes and goes with the columns.
watch(
  content,
  (element) => {
    observer?.disconnect();
    const reader = element?.closest<HTMLElement>(".workbench__reader");
    if (!reader || typeof ResizeObserver === "undefined") return;
    // The same width where Workbench puts the side column beside the reader.
    observer = new ResizeObserver(() => (beside.value = reader.clientWidth >= 900));
    observer.observe(reader);
  },
  { flush: "post" },
);
watch(selectedId, () => {
  owedExpanded.value = false;
  content.value?.closest(".workbench__main")?.scrollTo(0, 0);
  content.value?.closest(".workbench__reader")?.scrollTo(0, 0);
});

// The docked Session stands where the reader is, so the panel cannot focus its hidden opener while it closes.
watch(
  () => sessionsStore.selectedDetail,
  (open) => {
    if (open || !opener) return;
    const target = opener;
    opener = null;
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) target.focus();
    });
  },
);

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  store.setActive(true);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  observer?.disconnect();
  store.setActive(false);
});
</script>

<template>
  <Workbench :reading="reading" :reader-label="t('threads.reader')">
    <template #head>
      <div class="threads__head">
        <ProjectFilterSelect v-model="projectChoice" :label="t('threads.chooseProject')" :icon="PhFolder" />
        <UiTextInput
          v-model="graphSearch"
          type="search"
          :icon="PhMagnifyingGlass"
          size="sm"
          :placeholder="t('threads.searchPlaceholder')"
          :label="t('threads.search')"
        />
        <p class="threads__order">
          {{ t("threads.recentFirst") }}
          <UiCounter :count="threads.length" />
        </p>
      </div>
    </template>

    <div ref="list" data-testid="thread-list">
      <UiFlash v-if="listError" tone="danger">
        {{ listError }}
        <template #actions
          ><UiButton size="sm" @click="store.reload">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiSkeleton v-if="listLoading && threads.length === 0" :count="4" :label="t('threads.loading')" />
      <UiEmptyState
        v-else-if="threads.length === 0 && !listHasMore && !listError"
        compact
        :icon="PhPath"
        :title="graphSearch.trim() ? t('threads.noMatch') : t('threads.none')"
        :description="t('threads.noneHint')"
      />
      <ul v-else class="threads__list">
        <li v-for="item in threads" :key="item.startSessionId">
          <button
            type="button"
            class="threads__row"
            :aria-current="item.startSessionId === selectedId || undefined"
            data-testid="thread-list-row"
            @click="open(item.startSessionId)"
          >
            <span class="threads__title">{{ item.startTitle }}</span>
            <time class="threads__date" :datetime="item.latestAt">{{ formatDayGroup(item.latestAt, new Date()) }}</time>
            <span class="threads__meta">{{ rowMeta(item) }}</span>
          </button>
        </li>
      </ul>
      <p v-if="listCheckedNothing" class="threads__note">{{ t("threads.checkedNothing") }}</p>
      <UiButton v-if="listHasMore" size="sm" :loading="listLoadingMore" @click="store.loadMoreList">{{
        t("threads.loadMore")
      }}</UiButton>
    </div>

    <template #reader>
      <div ref="content" class="threads__reader">
        <div class="threads__bar" data-testid="thread-toolbar">
          <UiButton v-if="!wide" size="sm" variant="invisible" :icon="PhCaretLeft" @click="back">{{
            t("threads.backToList")
          }}</UiButton>
          <span class="threads__position">{{ positionText() }}</span>
          <UiActionMenu
            icon-only
            :icon="PhDotsThreeVertical"
            :label="t('threads.moreActions')"
            :items="menuItems"
            @select="onMenu"
          />
          <UiIconButton :icon="PhCaretUp" :label="t('threads.previous')" :disabled="position <= 0" @click="step(-1)" />
          <UiIconButton
            :icon="PhCaretDown"
            :label="t('threads.next')"
            :disabled="position < 0 || position >= threads.length - 1"
            @click="step(1)"
          />
        </div>

        <UiFlash v-if="threadError" tone="danger">
          {{ threadError }}
          <template #actions
            ><UiButton size="sm" @click="store.reload">{{ t("common.retry") }}</UiButton></template
          >
        </UiFlash>
        <UiEmptyState v-if="missing" :icon="PhPath" :title="t('threads.gone')" :description="t('threads.noneHint')" />
        <article v-else-if="thread" data-testid="thread">
          <p class="threads__kicker">{{ range }}</p>
          <h2 class="threads__heading">{{ thread.startTitle }}</h2>
          <p class="threads__lead" data-testid="thread-lead">{{ lead }}</p>
          <section v-if="owed.length > 0" class="threads__owed" data-testid="thread-owed">
            <h3>
              {{ t("threads.owedHeading") }}
              <UiCounter :count="thread.atLeast ? `${thread.owedCount}+` : thread.owedCount" />
            </h3>
            <ul>
              <li v-for="(item, index) in owedShown" :key="index">
                <span class="threads__owed-kind">{{ owedLabel(item) }}</span>
                <span>{{ owedText(item) }}</span>
                <time :datetime="item.completedAt">{{ formatDayGroup(item.completedAt, new Date()) }}</time>
              </li>
            </ul>
            <UiButton v-if="!owedExpanded && thread.owedCount > OWED_SHOWN" size="sm" @click="owedExpanded = true">{{
              t("threads.showAllOwed", { count: thread.owedCount })
            }}</UiButton>
            <UiButton v-else-if="owedExpanded && owedHasMore" size="sm" @click="store.loadMoreOwed">{{
              t("threads.loadMore")
            }}</UiButton>
          </section>
          <ThreadView
            :rows="thread.rows"
            :folds="folds"
            :owed="owed"
            :at-least="thread.atLeast"
            :selected-id="selectedMemberId"
            @select="store.selectMember"
            @toggle-fold="store.toggleFold"
            @more-fold="store.loadMoreFold"
          >
            <template #detail="{ sessionId }">
              <ThreadDetail
                v-if="!beside && selectedMember && sessionId === selectedMemberId"
                class="threads__inline"
                :member="selectedMember"
                :detail="member"
                :owed="owed"
                @open="openSession"
                @select="store.selectMember"
              />
            </template>
          </ThreadView>
        </article>
        <UiSkeleton v-else-if="!threadError && selectedId" variant="card" :count="2" :label="t('threads.loading')" />
      </div>
    </template>

    <template v-if="beside && selectedMember && thread" #side>
      <UiFlash v-if="memberError" tone="danger">{{ memberError }}</UiFlash>
      <ThreadDetail
        :member="selectedMember"
        :detail="member"
        :owed="owed"
        @open="openSession"
        @select="store.selectMember"
      />
    </template>
  </Workbench>
</template>

<style scoped>
.threads__head {
  display: grid;
  gap: var(--space-2);
}

.threads__order {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.threads__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.threads__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px var(--space-3);
  width: 100%;
  padding: var(--space-3);
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  text-align: left;
}

.threads__row:hover {
  background: var(--bg-muted);
}

.threads__row[aria-current="true"] {
  background: var(--accent-soft);
}

.threads__title {
  font-weight: 500;
  overflow-wrap: anywhere;
}

.threads__date,
.threads__meta {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.threads__meta {
  grid-column: 1 / -1;
}

.threads__note {
  padding: var(--space-2) var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* The page's actions stay at the top of the reader, however long the thread is. */
.threads__bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  margin: calc(-1 * var(--space-4)) 0 var(--space-3);
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.threads__position {
  margin-right: auto;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.threads__kicker {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.threads__heading {
  font-size: var(--text-xl);
  overflow-wrap: anywhere;
}

.threads__lead {
  margin: var(--space-3) 0;
  overflow-wrap: anywhere;
}

.threads__owed {
  margin-bottom: var(--space-4);
}

.threads__owed h3 {
  font-size: var(--text-md);
}

.threads__owed ul {
  margin: var(--space-2) 0;
  padding: 0;
  list-style: none;
}

.threads__owed li {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) auto;
  gap: var(--space-2);
  padding: var(--space-1) 0;
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.threads__owed-kind {
  color: var(--attention);
}

.threads__owed time {
  color: var(--fg-muted);
}

.threads__inline {
  margin-top: var(--space-2);
}
</style>
