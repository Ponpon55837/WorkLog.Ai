<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { PhLink, PhMagnifyingGlass, PhPath } from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import type { ThreadOwedThing, ThreadSummary } from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import UiButton from "../ui/UiButton.vue";
import UiCounter from "../ui/UiCounter.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import GraphListHead from "./GraphListHead.vue";
import ReaderBar from "./ReaderBar.vue";
import ThreadDetail from "./ThreadDetail.vue";
import ThreadView from "./ThreadView.vue";
import { useReaderBoard } from "../../composables/useReaderBoard";
import { stringQuery, useRouteQuery } from "../../composables/useRouteQuery";
import { useToast } from "../../composables/useToast";
import { router } from "../../router";
import { useGraphStore } from "../../stores/graph";
import { useThreadsStore } from "../../stores/threads";
import { formatShortDay, formatShortDayTime } from "../../utils/format";
import type { GraphTab } from "../../utils/graph-tabs";
import { shownVerificationStatus } from "../../utils/status";
import { t } from "../../i18n";

const tab = defineModel<GraphTab>("tab", { required: true });

const OWED_SHOWN = 5;

const graphStore = useGraphStore();
const { graphSearch } = storeToRefs(graphStore);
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
  linkedThread,
  linkedMember,
} = storeToRefs(store);

// The address names the thread and the record the person chose, so a reload stays there.
useRouteQuery("thread", linkedThread, stringQuery());
useRouteQuery("member", linkedMember, stringQuery());

const list = useTemplateRef<HTMLElement>("list");
const content = useTemplateRef<HTMLElement>("content");
const { reading, beside, back, toTop, enter, openSession } = useReaderBoard({
  content,
  list,
  step,
  readable: () => threads.value.length > 0,
});
const owedExpanded = ref(false);

/** The column stays for as long as there are threads, so the bar in it does not move while the next one loads. */
const split = computed(() => beside.value && threads.value.length > 0);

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
    time: formatShortDayTime(current.latestAt),
    title: current.latestTitle,
    status: latest?.kind === "session" ? shownVerificationStatus[latest.verificationStatus].label : "",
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
    from: formatShortDay(first.completedAt),
    to: formatShortDay(current.latestAt),
  });
});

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
  if (item.kind === "outstanding") return t("threads.notDone");
  if (item.kind === "gap") return t("threads.notVerified");
  return item.text === "failed" ? t("common.failed") : t("threads.notVerified");
}

function owedText(item: ThreadOwedThing): string {
  return item.kind === "verification" ? item.title : item.text;
}

function open(sessionId: string, event: MouseEvent): void {
  store.openThread(sessionId);
  reading.value = true;
  toTop();
  void enter(event);
}

function step(by: number): void {
  const next = threads.value[position.value + by];
  if (!next) return;
  store.openThread(next.startSessionId);
  toTop();
}

function readMember(sessionId: string): void {
  openSession(sessionId, t("threads.couldNotLoadMember"));
}

/** The thread by its first Session and the record chosen in it: either one finds the thread again. */
function copyLink(): void {
  if (!thread.value) return;
  const { query } = router.currentRoute.value;
  const chosen = { thread: thread.value.startSessionId, member: selectedMemberId.value };
  const { href } = router.resolve({ query: { ...query, ...chosen, session: undefined } });
  void useToast().copyWithToast(new URL(href, window.location.href).href, t("threads.linkCopied"));
}

watch(selectedId, () => (owedExpanded.value = false));

onMounted(() => store.setActive(true));
onBeforeUnmount(() => store.setActive(false));
</script>

<template>
  <Workbench :reading="reading" :reader-label="t('threads.reader')" :fullable="Boolean(thread)">
    <template #head>
      <GraphListHead v-model:tab="tab" :project-label="t('threads.chooseProject')">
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
      </GraphListHead>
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
      >
        <template #action>
          <UiButton size="sm" :icon="PhPath" @click="graphStore.pathFinderOpen = true">{{
            t("threads.findConnection")
          }}</UiButton>
        </template>
      </UiEmptyState>
      <ul v-else class="threads__list">
        <li v-for="item in threads" :key="item.startSessionId">
          <button
            type="button"
            class="threads__row"
            :aria-current="item.startSessionId === selectedId || undefined"
            data-testid="thread-list-row"
            @click="open(item.startSessionId, $event)"
          >
            <component
              :is="shownVerificationStatus[item.latestVerificationStatus].icon"
              :size="18"
              :class="[
                'threads__icon',
                `threads__icon--${shownVerificationStatus[item.latestVerificationStatus].tone}`,
              ]"
              role="img"
              :aria-label="shownVerificationStatus[item.latestVerificationStatus].label"
            />
            <span class="threads__title">{{ item.startTitle }}</span>
            <time class="threads__date" :datetime="item.latestAt">{{ formatShortDay(item.latestAt) }}</time>
            <span class="threads__meta">{{ rowMeta(item) }}</span>
          </button>
        </li>
      </ul>
      <p v-if="listCheckedNothing" class="threads__note">{{ t("threads.checkedNothing") }}</p>
      <UiButton v-if="listHasMore" size="sm" :loading="listLoadingMore" @click="store.loadMoreList">{{
        t("threads.loadMore")
      }}</UiButton>
      <p v-if="threads.length > 0 && !listHasMore" class="threads__note">
        <RouterLink to="/sessions">{{ t("threads.elsewhere") }}</RouterLink>
      </p>
    </div>

    <template #reader>
      <div ref="content" :class="['threads__reader', { 'threads__reader--split': split }]">
        <ReaderBar
          v-if="!split"
          :position="positionText()"
          :can-previous="position > 0"
          :can-next="position >= 0 && position < threads.length - 1"
          @back="back"
          @step="step"
        >
          <UiIconButton :icon="PhLink" :label="t('threads.copyLink')" :disabled="!thread" @click="copyLink" />
        </ReaderBar>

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
          <section
            v-if="owed.length > 0"
            class="threads__owed"
            :aria-label="t('threads.owedHeading')"
            data-testid="thread-owed"
          >
            <ul>
              <li v-for="(item, index) in owedShown" :key="index">
                <span class="threads__owed-kind">{{ owedLabel(item) }}</span>
                <span>{{ owedText(item) }}</span>
                <time :datetime="item.completedAt">{{ formatShortDayTime(item.completedAt) }}</time>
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
                @open="readMember"
                @select="store.selectMember"
              />
            </template>
          </ThreadView>
        </article>
        <UiSkeleton v-else-if="!threadError && selectedId" variant="card" :count="2" :label="t('threads.loading')" />
      </div>
    </template>

    <template v-if="split" #side>
      <div>
        <ReaderBar
          :position="positionText()"
          :can-previous="position > 0"
          :can-next="position >= 0 && position < threads.length - 1"
          @back="back"
          @step="step"
        >
          <UiIconButton :icon="PhLink" :label="t('threads.copyLink')" :disabled="!thread" @click="copyLink" />
        </ReaderBar>
        <UiFlash v-if="memberError" tone="danger">{{ memberError }}</UiFlash>
        <ThreadDetail
          v-if="selectedMember && thread"
          :member="selectedMember"
          :detail="member"
          :owed="owed"
          @open="readMember"
          @select="store.selectMember"
        />
      </div>
    </template>
  </Workbench>
</template>

<style scoped>
/* WebKit anchors the column to a mid-update layout when a write grows the line, and the reader jumps. */
.threads__reader {
  overflow-anchor: none;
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
  grid-template-columns: 18px minmax(0, 1fr) auto;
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

.threads__icon {
  margin-top: 2px;
}

.threads__icon--success {
  color: var(--fg);
}
.threads__icon--attention {
  color: var(--attention);
}
.threads__icon--danger {
  color: var(--danger);
}
.threads__icon--neutral {
  color: var(--fg-muted);
}

.threads__title {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.threads__date,
.threads__meta {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.threads__meta {
  grid-column: 2 / -1;
}

.threads__note {
  padding: var(--space-2) var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.threads__kicker {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* With the bar over the side column, the text still starts a bar's height down. */
.threads__reader--split {
  padding-top: var(--space-8);
}

.threads__heading {
  font-weight: 600;
  font-size: var(--text-2xl);
  overflow-wrap: anywhere;
}

.threads__lead {
  margin: var(--space-3) 0;
  font-size: var(--text-lg);
  overflow-wrap: anywhere;
}

.threads__owed {
  margin-bottom: var(--space-4);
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
