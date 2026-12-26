<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { PhLinkSimple, PhPath } from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import type { ThreadOwedThing, ThreadSummary } from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiGroupLabel from "../ui/UiGroupLabel.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import GraphListHead from "./GraphListHead.vue";
import GraphRow from "./GraphRow.vue";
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
/** With more than this many continuing the first one directly, the line's order says nothing about them. */
const DIRECT_SHOWN = 5;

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
  refusal,
  folds,
  noted,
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
/** The record chosen from the owed list, brought into view once its row is there. */
const sought = ref("");

/** The column stays for as long as there are threads, so the bar in it does not move while the next one loads. */
const split = computed(() => beside.value && threads.value.length > 0);

const position = computed(() => threads.value.findIndex((item) => item.startSessionId === selectedId.value));
const owedShown = computed(() => (owedExpanded.value ? owed.value : owed.value.slice(0, OWED_SHOWN)));
const setbacks = computed(() => {
  const found = { failed: 0, overturned: 0, folded: 0 };
  for (const row of thread.value?.rows ?? []) {
    if (row.kind === "fold") found.folded += row.setbackCount;
    else {
      found.failed += row.verificationStatus === "failed" ? 1 : 0;
      found.overturned += row.rejectedDecisionCount;
    }
  }
  return found;
});
/** What went wrong on the way. A fold counts failures and overturned decisions as one, and then so does this. */
const setbackSentences = computed(() => {
  const { failed, overturned, folded } = setbacks.value;
  if (thread.value?.atLeast || folded > 0) {
    const rows = (thread.value?.rows ?? []).filter(
      (row) => row.kind === "session" && (row.verificationStatus === "failed" || row.rejectedDecisionCount > 0),
    );
    const count = rows.length + folded;
    if (count === 0) return [];
    return [thread.value?.atLeast ? t("threads.setbacksAtLeast", { count }) : t("threads.setbacks", { count })];
  }
  return [
    failed > 0 ? t("threads.failedTimes", { count: failed }) : "",
    overturned > 0 ? t("threads.overturnedTimes", { count: overturned }) : "",
  ];
});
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
  const start = current.rows[0];
  const together = start?.kind === "session" ? start.continuedByCount : 0;
  return [
    current.atLeast ? t("threads.leadAtLeast", counted) : t("threads.lead", counted),
    current.owedCount > 0 ? stillOwes : t("threads.owesNothing"),
    ...setbackSentences.value,
    together > DIRECT_SHOWN ? t("threads.fromStart", { count: together }) : "",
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
  return listHasMore.value ? t("threads.positionAtLeast", counted) : t("attention.position", counted);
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

function openOwed(sessionId: string): void {
  sought.value = sessionId;
  store.openMember(sessionId);
}

function readMember(sessionId: string): void {
  openSession(sessionId, t("threads.couldNotLoadMember"));
}

/** The thread by its first Session and the record chosen in it: either one finds the thread again. */
function copyLink(): void {
  if (!thread.value) return;
  const { query } = router.currentRoute.value;
  const chosen = { thread: thread.value.startSessionId, member: selectedMemberId.value || undefined };
  const { href } = router.resolve({ query: { ...query, ...chosen, session: undefined } });
  void useToast().copyWithToast(new URL(href, window.location.href).href, t("threads.linkCopied"));
}

watch(selectedId, () => (owedExpanded.value = false));
watch(
  [sought, selectedMemberId],
  ([wanted, shown]) => {
    if (!wanted || wanted !== shown) return;
    sought.value = "";
    content.value?.querySelector(".thread-line__title[aria-pressed='true']")?.scrollIntoView({ block: "nearest" });
  },
  { flush: "post" },
);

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
          :placeholder="t('threads.searchPlaceholder')"
          :label="t('threads.search')"
        />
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
      <UiGroupLabel v-if="threads.length > 0">{{ t("threads.recentFirst") }}</UiGroupLabel>
      <ul v-if="threads.length > 0" class="threads__list">
        <li v-for="item in threads" :key="item.startSessionId">
          <GraphRow
            :selected="item.startSessionId === selectedId"
            button-testid="thread-list-row"
            @select="open(item.startSessionId, $event)"
          >
            <template #icon>
              <component
                :is="shownVerificationStatus[item.latestVerificationStatus].icon"
                :size="18"
                :class="`threads__icon--${shownVerificationStatus[item.latestVerificationStatus].tone}`"
                role="img"
                :aria-label="shownVerificationStatus[item.latestVerificationStatus].label"
              />
            </template>
            <template #title>{{ item.startTitle }}</template>
            <template #meta>{{ rowMeta(item) }}</template>
            <template #side
              ><time :datetime="item.latestAt">{{ formatShortDay(item.latestAt) }}</time></template
            >
          </GraphRow>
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
          <UiIconButton :icon="PhLinkSimple" :label="t('threads.copyLink')" :disabled="!thread" @click="copyLink" />
        </ReaderBar>

        <UiFlash v-if="threadError" tone="danger">
          {{ threadError }}
          <template #actions
            ><UiButton size="sm" @click="store.reload">{{ t("common.retry") }}</UiButton></template
          >
        </UiFlash>
        <UiEmptyState v-if="missing" :icon="PhPath" :title="t('threads.gone')" :description="t('threads.noneHint')" />
        <article v-else-if="thread" data-testid="thread">
          <div class="reader-head">
            <p class="reader-kicker">{{ range }}</p>
            <h2 class="reader-title">{{ thread.startTitle }}</h2>
          </div>
          <p class="reader-lead" data-testid="thread-lead">{{ lead }}</p>
          <UiEmptyState v-if="refusal && !beside" compact :icon="PhPath" :title="refusal" />
          <section
            v-if="owed.length > 0"
            class="threads__owed"
            :aria-label="t('threads.owedHeading')"
            data-testid="thread-owed"
          >
            <ul>
              <li v-for="(item, index) in owedShown" :key="index">
                <button type="button" @click="openOwed(item.sessionId)">
                  <span class="threads__owed-kind">{{ owedLabel(item) }}</span>
                  <span>{{ owedText(item) }}</span>
                  <time :datetime="item.completedAt">{{ formatShortDayTime(item.completedAt) }}</time>
                </button>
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
            class="threads__line"
            :rows="thread.rows"
            :folds="folds"
            :owed="owed"
            :noted="noted"
            :latest-id="thread.latestSessionId"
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
          <UiIconButton :icon="PhLinkSimple" :label="t('threads.copyLink')" :disabled="!thread" @click="copyLink" />
        </ReaderBar>
        <UiFlash v-if="memberError" tone="danger">{{ memberError }}</UiFlash>
        <UiEmptyState v-if="refusal" compact :icon="PhPath" :title="refusal" />
        <ThreadDetail
          v-else-if="selectedMember && thread"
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

.threads__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.threads__icon--attention {
  color: var(--attention);
}
.threads__icon--danger {
  color: var(--danger);
}

.threads__note {
  padding: var(--space-2) var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* With the bar over the side column, the text still starts a bar's height down. */
.threads__reader--split {
  padding-top: calc(var(--space-12) + var(--space-1));
}

.threads__owed {
  margin-top: var(--space-4);
}

.threads__owed ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.threads__owed li > button {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) auto;
  gap: var(--space-2);
  align-items: baseline;
  width: 100%;
  min-height: var(--control-height);
  margin-left: calc(-1 * var(--space-2));
  padding: var(--space-1) var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--fg);
  text-align: left;
  overflow-wrap: anywhere;
}

.threads__owed li > button:lang(en) {
  grid-template-columns: 72px minmax(0, 1fr) auto;
}

.threads__owed li > button:hover {
  background: var(--bg-muted);
}

.threads__owed-kind {
  color: var(--attention);
  font-size: var(--text-sm);
}

.threads__owed time {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.threads__line {
  margin-top: var(--space-6);
}

.threads__inline {
  margin-top: var(--space-2);
}
</style>
