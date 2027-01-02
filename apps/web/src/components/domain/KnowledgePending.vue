<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { storeToRefs } from "pinia";
import {
  PhArrowCounterClockwise,
  PhArrowSquareOut,
  PhBellZ,
  PhBookmarkSimple,
  PhCaretRight,
  PhDotsThreeVertical,
  PhLightbulb,
  PhListChecks,
  PhPencilSimple,
  PhRobot,
  PhSealQuestion,
  PhWarning,
} from "@phosphor-icons/vue";
import {
  KNOWLEDGE_CONVENTION_LIMIT,
  type AgentReviewedKnowledge,
  type KnowledgeCandidate,
  type ProjectRecord,
  type PutAwayRecord,
  type SessionDecisionRecord,
} from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiButton from "../ui/UiButton.vue";
import UiCheckbox from "../ui/UiCheckbox.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLoadMore from "../ui/UiLoadMore.vue";
import UiSelectionBar from "../ui/UiSelectionBar.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import AgentReviewFilter from "./AgentReviewFilter.vue";
import AgentReviewRequestBox from "./AgentReviewRequestBox.vue";
import AgentReviewVerdict from "./AgentReviewVerdict.vue";
import KnowledgeCandidateRequests from "./KnowledgeCandidateRequests.vue";
import RecordFacts from "./RecordFacts.vue";
import KnowledgeReader from "./KnowledgeReader.vue";
import PendingCandidate from "./PendingCandidate.vue";
import PendingDecision from "./PendingDecision.vue";
import PendingNotice from "./PendingNotice.vue";
import ReaderFrame from "./ReaderFrame.vue";
import StatusLabel from "./StatusLabel.vue";
import { useActiveRequestWatch } from "../../composables/useActiveRequestWatch";
import { useAgentReviewActions } from "../../composables/useAgentReviewActions";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { useDecisionReview } from "../../composables/useDecisionReview";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useKnowledgeCandidates } from "../../composables/useKnowledgeCandidates";
import { useKnowledgeRecordAction } from "../../composables/useKnowledgeRecordAction";
import {
  ASK_CANDIDATES_KEY,
  ASK_REVIEW_KEY,
  decisionKey,
  staleKey,
  usePendingEntries,
  type PendingEntry,
  type PendingSection,
} from "../../composables/usePendingEntries";
import { useRowSelection } from "../../composables/useRowSelection";
import { useSelectedRecord } from "../../composables/useSelectedRecord";
import { useToast } from "../../composables/useToast";
import { useAgentReviewStore } from "../../stores/agent-review";
import { useAttentionStore } from "../../stores/attention";
import { useKnowledgeStore } from "../../stores/knowledge";
import { useSessionDecisionsStore } from "../../stores/session-decisions";
import { useSessionsStore } from "../../stores/sessions";
import { useWorkKnowledgePendingStore } from "../../stores/work-knowledge-pending";
import { errorMessage, formatDate, formatPointerDay, formatPointerTime, graphNodeLabel } from "../../utils/format";
import { listCount } from "../../utils/list-count";
import { agentVerdictVisual, decisionVerdictKind, knowledgeKindVisual, putAwayVisual } from "../../utils/status";
import { datedFact, knowledgeFacts, type RecordFact } from "../../utils/record-facts";
import { useProjectsStore } from "../../stores/projects";
import { t, type MessageKey } from "../../i18n";

const props = defineProps<{
  projects: readonly ProjectRecord[];
  projectRoot?: string;
  /** The decision the address names (`?decision=`). */
  highlightId?: string;
}>();
const projectId = defineModel<string>("projectId", { required: true });

const decisionStore = useSessionDecisionsStore();
const projectsStore = useProjectsStore();
const { decisions, decisionsTotal, decisionsError } = storeToRefs(decisionStore);
const knowledgeStore = useKnowledgeStore();
const {
  candidateProjectRoot,
  candidatesTotal,
  candidatesHasMore,
  candidatesLoadingMore,
  candidatesMoreError,
  candidatesCheckedNothing,
  candidateBacklog,
  staleKnowledgeTotal,
  staleKnowledgeError,
  staleKnowledgePending,
  conventionCounts,
} = storeToRefs(knowledgeStore);
const agentReviewStore = useAgentReviewStore();
const {
  filter,
  openRequests,
  reviewedCandidatesError,
  reviewedCandidateTotal,
  reviewedCandidatesHasMore,
  reviewedCandidatesLoadingMore,
  reviewedCandidatesMoreError,
  reviewedCandidatesCheckedNothing,
  reviewedKnowledgeError,
  reviewedKnowledgeTotal,
  reviewedKnowledgeHasMore,
  reviewedKnowledgeLoadingMore,
  reviewedKnowledgeMoreError,
  reviewedKnowledgeCheckedNothing,
} = storeToRefs(agentReviewStore);
const {
  openCandidateRequests,
  candidatesError,
  refreshCandidates,
  wasStoppedByUser,
  isDeciding,
  acceptCandidate,
  rejectCandidate,
  openCandidateEditor,
} = useKnowledgeCandidates();
const { agentView, settled, usable, placedSections, entries, keys, heading } = usePendingEntries();
const { overturn } = useAgentReviewActions();
const attentionStore = useAttentionStore();
const { isReviewing, review, reviewMany } = useDecisionReview();
const { openAgentDecisionEditor } = useKnowledgeActions();
const onKnowledgeAction = useKnowledgeRecordAction();
const sessionsStore = useSessionsStore();
const { tabLists, tabListed } = storeToRefs(useWorkKnowledgePendingStore());
const { showToast } = useToast();
const { selectedIds, allSelected, clearSelection, selectItem, dropFromSelection } = useRowSelection(() =>
  agentView.value ? [] : decisions.value.map((decision) => decision.id),
);
// A finished request leaves the open list, so a missing request means the Agent submitted its candidates, unless the user stopped it here.
useActiveRequestWatch({
  requests: () => openCandidateRequests.value,
  check: () => refreshCandidates(props.projectRoot),
  // The project the requests were read for changes with them; the page passes the new one down a tick later.
  scope: () => candidateProjectRoot.value ?? "",
  onSettled: (request, status) => {
    const project = request.projectName && projectsStore.displayName(request.projectId, request.projectName);
    if (status === "failed") {
      showToast(
        project
          ? t("knowledge.knowledgeCandidateSynthesisForDid", { project })
          : t("knowledge.knowledgeCandidateSynthesisDidNot"),
        "danger",
      );
    } else if (!status && !wasStoppedByUser(request.id)) {
      showToast(
        project
          ? t("knowledge.theAgentSubmittedKnowledgeCandidatesForPleaseReview", { project })
          : t("knowledge.theAgentSubmittedKnowledgeCandidates"),
        "success",
      );
    }
  },
});

const newRows = useFirstNewRow(() => entries.value.map((entry) => entry.key), focusNewRow);

/** The batch button appears beside the filter with the first decisions, and only the first reading can move it. */
const filterWaits = ref(!agentView.value && placedSections.value.length === 0);

const chosen = ref("");
const { list, shownId, index, hasPrevious, hasNext, wide, refusal, choose, refuse, focusRow, step, back } =
  useSelectedRecord({
    chosenId: chosen,
    ids: () => keys.value,
    scope: [projectId, filter],
    rowAttribute: "data-pending-key",
    dropMissing: true,
  });

const frame = useTemplateRef<InstanceType<typeof ReaderFrame>>("frame");
const batch = ref(false);
const snoozing = ref(false);
const batchBusy = ref(false);
const revealedId = ref("");
/** The named decision already reported as not listed, so a later change of the list does not report it again. */
const missedId = ref("");

const shown = computed(() => entries.value.find((entry) => entry.key === shownId.value));
const position = computed(() => (shown.value ? index.value + 1 : 0));
const selecting = computed(() => batch.value && !agentView.value && decisions.value.length > 0);
const selectionBusy = computed(() => batchBusy.value || selectedIds.value.some(isReviewing));
const waitingCandidateRequests = computed(() => openCandidateRequests.value.length);
const backlogTotal = computed(() =>
  candidateBacklog.value.reduce((total, entry) => total + entry.highValueSessions, 0),
);
/** The two ways to ask the Agent for a hand; how many wait is told on hover and where the request is made. */
const asks = computed(() => {
  const waiting = (count: number) => (count > 0 ? t("knowledge.requestsWaiting", { count }) : undefined);
  const backlog = backlogTotal.value > 0 ? t("knowledge.candidateBacklogCount", { n: backlogTotal.value }) : undefined;
  return [
    { key: ASK_REVIEW_KEY, title: t("knowledge.askReviewRow"), hint: waiting(openRequests.value.length) },
    {
      key: ASK_CANDIDATES_KEY,
      title: t("knowledge.askCandidatesRow"),
      hint: waiting(waitingCandidateRequests.value) ?? backlog,
    },
  ];
});
const decisionMenu = [
  { value: "promote" as const, label: t("knowledge.turnIntoKnowledge"), icon: PhBookmarkSimple },
  { value: "snooze" as const, label: t("attention.snooze"), icon: PhBellZ },
  { value: "source" as const, label: t("knowledge.viewSourceSession"), icon: PhArrowSquareOut },
];
/** By row, what is put away: the records the headings count, so a mark and its heading are of one answer. */
const putAway = computed(() => {
  const { decisions: decided, stale } = agentView.value ? {} : (tabLists.value ?? {});
  return new Map<string, PutAwayRecord>([
    ...(decided?.putAway ?? []).map((record) => [decisionKey(record.id), record] as const),
    ...(stale?.putAway ?? []).map((record) => [staleKey(record.id), record] as const),
  ]);
});
/** Everything the Agent processed; none while one of its lists has not said how long it is. */
const reviewedTotal = computed(() => {
  const totals = [decisionsTotal.value, reviewedKnowledgeTotal.value, reviewedCandidateTotal.value];
  return totals.reduce<number | undefined>(
    (sum, total) => (sum === undefined || total === undefined ? undefined : sum + total),
    0,
  );
});
/** Records are numbered among everything the tab lists, put away or not, or everything the Agent processed. */
const readerTotal = computed(() => (agentView.value ? reviewedTotal.value : tabListed.value));
/** The project and the time a decision or candidate was proposed; a Knowledge record brings its own. */
const facts = computed<RecordFact[]>(() => {
  const entry = shown.value;
  if (entry?.kind !== "decision" && entry?.kind !== "candidate") return [];
  const project =
    entry.kind === "decision"
      ? projectName(entry.decision.projectId)
      : projectName(entry.candidate.projectId, entry.candidate.projectName);
  const at = entry.kind === "decision" ? entry.decision.sessionCompletedAt : entry.candidate.createdAt;
  return [{ label: t("common.project"), text: project }, ...(at ? [datedFact(t("knowledge.proposedLabel"), at)] : [])];
});

/** Choosing a project inside the request panel keeps that panel, even when it is only the default one. */
function chooseReviewProject(value: string): void {
  chosen.value = ASK_REVIEW_KEY;
  projectId.value = value;
}

function projectName(id: string | undefined, known?: string): string {
  const name = known ?? props.projects.find((project) => project.id === id)?.name;
  return projectsStore.displayName(id ?? "", name ?? t("knowledge.trackedProjectFallback"));
}

function rootFor(id: string | undefined): string | undefined {
  return props.projectRoot ?? props.projects.find((project) => project.id === id)?.rootPath;
}

/** How many of a list are put away: still listed, and left out of the number on the tab. */
function putAwayIn(id: PendingSection["id"]): number {
  return agentView.value || id === "knowledge" ? 0 : (tabLists.value?.[id]?.putAway.length ?? 0);
}

function sectionTestid(id: PendingSection["id"]): string {
  if (id === "decisions") return "agent-decision-review";
  if (id === "candidates") return "knowledge-candidates";
  return id === "stale" ? "knowledge-stale" : "agent-knowledge-review";
}

function rowTestid(entry: PendingEntry): string {
  if (entry.kind === "decision") return "agent-decision-item";
  if (entry.kind === "candidate") return "knowledge-candidate-row";
  return entry.kind === "stale" ? "knowledge-stale-row" : "agent-knowledge-item";
}

function rowTitle(entry: PendingEntry): string {
  if (entry.kind === "decision") return entry.decision.text;
  if (entry.kind === "candidate") return entry.candidate.title;
  return entry.kind === "stale" ? entry.item.title : entry.record.knowledge.title;
}

function rowMeta(entry: PendingEntry): string {
  if (entry.kind === "decision") {
    const { decision } = entry;
    const what = agentView.value ? decision.reviewReason : t("knowledge.agentDecidedRow");
    return [projectName(decision.projectId), what].filter(Boolean).join(" · ");
  }
  if (entry.kind === "candidate") {
    const { candidate } = entry;
    const what = agentView.value ? candidate.reviewReason : candidate.rationale;
    return [projectName(candidate.projectId, candidate.projectName), what].filter(Boolean).join(" · ");
  }
  if (entry.kind === "stale") {
    const stale = entry.item.possiblyStale;
    const why = stale ? staleWhy(stale.completedAt, stale.paths) : undefined;
    return [projectName(entry.item.projectId, entry.item.projectName), why].filter(Boolean).join(" · ");
  }
  const { knowledge } = entry.record;
  return [projectName(knowledge.projectId, knowledge.projectName), entry.record.reason].filter(Boolean).join(" · ");
}

/** Names the day only; a date in digits takes a space before the Chinese that follows it, a word does not. */
function staleWhy(completedAt: string, paths: readonly string[]): string {
  const value = formatPointerDay(completedAt);
  const key = /\d$/.test(value) ? "knowledge.staleRowWhyDated" : "knowledge.staleRowWhy";
  return t(key, { value, paths: paths.join(t("common.listSeparator")) });
}

function rowIcon(entry: PendingEntry) {
  if (entry.kind === "decision") return PhSealQuestion;
  if (entry.kind === "candidate") return PhLightbulb;
  return entry.kind === "stale" ? PhWarning : PhRobot;
}

function rowVerdict(entry: PendingEntry) {
  if (!agentView.value) return undefined;
  if (entry.kind === "reviewed") return agentVerdictVisual[entry.record.verdict];
  if (entry.kind === "candidate") {
    return agentVerdictVisual[entry.candidate.status === "accepted" ? "accepted" : "rejected"];
  }
  if (entry.kind !== "decision") return undefined;
  return agentVerdictVisual[decisionVerdictKind(entry.decision.reviewStatus)];
}

/** Until when a snoozed row stays put away, told on hover. */
function snoozeEnd({ snoozedUntil }: PutAwayRecord): string | undefined {
  return snoozedUntil && t("attention.until", { date: formatDate(snoozedUntil) });
}

function rowTime(entry: PendingEntry): string | undefined {
  if (entry.kind === "decision") return entry.decision.sessionCompletedAt;
  if (entry.kind === "candidate") return entry.candidate.createdAt;
  return entry.kind === "stale" ? entry.item.possiblyStale?.completedAt : entry.record.reviewedAt;
}

/** Snoozes the Today reminder about one record; the record itself stays listed here until it is answered. */
async function snooze(kind: "decision" | "knowledge", projectId: string, sourceId: string): Promise<void> {
  snoozing.value = true;
  try {
    const found = await attentionStore.snoozeSource(kind, projectId, sourceId);
    showToast(found ? t("knowledge.reminderSnoozed") : t("knowledge.noReminderToSnooze"), found ? "success" : "danger");
  } catch (error) {
    showToast(errorMessage(error, t("knowledge.couldNotSnooze")), "danger");
  } finally {
    snoozing.value = false;
  }
}

function openSource(sessionId: string): void {
  void sessionsStore.openSessionDetail(sessionId, { failureMessage: t("knowledge.decisionSourceLoadFailed") });
}

/** The record after the shown one, read before an answer takes the shown one out of the list. */
function followingKey(): string | undefined {
  return entries.value[index.value + 1]?.key;
}

/** Opens the next record with focus on its main action, or leaves focus on the list when none is left. */
async function advance(next: string | undefined): Promise<void> {
  if (next && keys.value.includes(next)) choose(next);
  else chosen.value = "";
  await nextTick();
  if (shown.value) {
    frame.value?.focusPrimary();
  } else {
    list.value?.focus();
  }
}

function isListedPending(id: string): boolean {
  return !agentView.value && decisions.value.some((decision) => decision.id === id);
}

async function reviewOne(decision: SessionDecisionRecord, verdict: "confirmed" | "rejected"): Promise<void> {
  const next = followingKey();
  if (await review(decision, verdict, rootFor(decision.projectId), isListedPending)) {
    dropFromSelection([decision.id]);
    await advance(next);
  }
}

async function reviewSelected(verdict: "confirmed" | "rejected"): Promise<void> {
  if (selectionBusy.value || selectedIds.value.length === 0) return;
  const targets = decisions.value.filter((decision) => selectedIds.value.includes(decision.id));
  const anchor = decisions.value.findIndex((decision) => decision.id === targets[0]?.id);
  const after = decisions.value.slice(anchor).map((decision) => decision.id);
  batchBusy.value = true;
  try {
    const done = new Set(
      await reviewMany(targets, verdict, (id) => isListedPending(id) && selectedIds.value.includes(id)),
    );
    dropFromSelection([...done]);
    const next = after.find((id) => !done.has(id));
    if (next) {
      await advance(decisionKey(next));
    } else {
      chosen.value = "";
      await nextTick();
      list.value?.focus();
    }
  } finally {
    batchBusy.value = false;
  }
}

function promote(decision: SessionDecisionRecord): void {
  const project = props.projects.find((entry) => entry.id === decision.projectId);
  if (!project) {
    showToast(t("knowledge.couldNotFindTheTracked"), "danger");
    return;
  }
  openAgentDecisionEditor(decision, project);
}

function onDecisionMenu(value: "promote" | "snooze" | "source", decision: SessionDecisionRecord): void {
  if (value === "promote") promote(decision);
  else if (value === "snooze") void snooze("decision", decision.projectId, decision.id);
  else openSource(decision.sessionId);
}

async function accept(candidate: KnowledgeCandidate): Promise<void> {
  const next = followingKey();
  if (await acceptCandidate(candidate, props.projectRoot)) await advance(next);
}

async function reject(candidate: KnowledgeCandidate): Promise<void> {
  const next = followingKey();
  if (await rejectCandidate(candidate, props.projectRoot)) await advance(next);
}

function overturnKnowledge(record: AgentReviewedKnowledge): void {
  void overturn(
    "knowledge",
    record.knowledge.id,
    rootFor(record.knowledge.projectId),
    { requestId: record.requestId, knowledgeRevision: record.knowledgeRevision },
    record.verdict,
  );
}

function focusNewRow(key: string): void {
  focusRow(key);
}

function loadMore(section: PendingSection["id"]): void {
  newRows.expect();
  if (section === "knowledge") void agentReviewStore.loadMoreReviewedKnowledge();
  else if (agentView.value) void agentReviewStore.loadMoreReviewedCandidates();
  else void knowledgeStore.loadMoreCandidates();
}

function more(section: PendingSection["id"]) {
  if (section === "knowledge") {
    return {
      has: reviewedKnowledgeHasMore.value,
      loading: reviewedKnowledgeLoadingMore.value,
      error: reviewedKnowledgeMoreError.value,
      checkedNothing: reviewedKnowledgeCheckedNothing.value,
      total: reviewedKnowledgeTotal.value,
      testid: "agent-knowledge",
    };
  }
  if (section !== "candidates") return undefined;
  return {
    has: agentView.value ? reviewedCandidatesHasMore.value : candidatesHasMore.value,
    loading: agentView.value ? reviewedCandidatesLoadingMore.value : candidatesLoadingMore.value,
    error: agentView.value ? reviewedCandidatesMoreError.value : candidatesMoreError.value,
    checkedNothing: agentView.value ? reviewedCandidatesCheckedNothing.value : candidatesCheckedNothing.value,
    total: agentView.value ? reviewedCandidateTotal.value : candidatesTotal.value,
    testid: "knowledge-candidates",
  };
}

function sectionError(section: PendingSection["id"]): string {
  if (section === "decisions") return decisionsError.value;
  if (section === "stale") return staleKnowledgeError.value;
  if (section === "knowledge") return reviewedKnowledgeError.value;
  return agentView.value ? reviewedCandidatesError.value : candidatesError.value;
}

function emptyText(section: PendingSection["id"]): string {
  if (section === "decisions") {
    return agentView.value ? t("knowledge.noAgentProcessedDecisions") : t("knowledge.noDecisionsToConfirm");
  }
  if (section === "knowledge") return t("knowledge.noAgentProcessedKnowledge");
  return t("knowledge.noAgentProcessedCandidates");
}

/** What is said of a list of decisions that ends before all of them; empty when it holds them all. */
function decisionsNote(part: MessageKey): string {
  return listCount({ listed: decisions.value.length, total: decisionsTotal.value, complete: false }, { part }).note;
}

/** What is known about a decision the address names and this list does not hold. */
function notListedText(): string {
  return decisionsNote("knowledge.decisionNotLoaded") || t("knowledge.decisionNotWaiting");
}

/** A group with nothing to show is left out; only the decisions and what the Agent processed say they are empty. */
function isListed(section: PendingSection): boolean {
  if (section.entries.length > 0 || sectionError(section.id)) return true;
  if (section.id === "stale") return false;
  if (section.id !== "candidates" || agentView.value) return true;
  return candidatesHasMore.value || candidatesCheckedNothing.value;
}

watch([agentView, placedSections], ([agent, placed]) => {
  if (agent || placed.length > 0) filterWaits.value = false;
});
watch([filter, () => props.projectRoot], () => {
  // A request panel stays open while its own project select changes what is listed.
  if (chosen.value !== ASK_REVIEW_KEY) chosen.value = "";
  batch.value = false;
  clearSelection();
});
// A record answered or removed elsewhere leaves the list, and the reader goes back to the first one.
watch(keys, (listed) => {
  if (settled.value && chosen.value && !listed.includes(chosen.value)) chosen.value = "";
});
watch(
  decisions,
  (items) => {
    const listed = new Set(items.map((decision) => decision.id));
    selectedIds.value = selectedIds.value.filter((id) => listed.has(id));
  },
  { flush: "pre" },
);
watch(
  [() => props.highlightId, keys],
  async () => {
    const id = props.highlightId;
    if (!id || revealedId.value === id || !keys.value.includes(decisionKey(id))) return;
    revealedId.value = id;
    choose(decisionKey(id));
    await nextTick();
    const row = list.value?.querySelector<HTMLElement>(`[data-decision-id="${CSS.escape(id)}"] button`);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  },
  { immediate: true },
);
// The address names a decision this list does not hold: no other one is shown as if it were it.
watch(
  [() => props.highlightId, settled, keys],
  () => {
    const id = props.highlightId;
    if (!id || !settled.value || id === revealedId.value || id === missedId.value) return;
    if (keys.value.includes(decisionKey(id))) return;
    if (!decisionsError.value) missedId.value = id;
    refuse(decisionsError.value || notListedText());
  },
  { immediate: true },
);
watch(
  () => (shown.value?.kind === "stale" ? shown.value.item : undefined),
  (item) => {
    const root = item && rootFor(item.projectId);
    if (item && root) void knowledgeStore.loadKnowledgeHistory(item.id, root);
    else knowledgeStore.closeKnowledgeHistory();
  },
);

onMounted(() => knowledgeStore.setConventionsActive(true));
onBeforeUnmount(() => {
  knowledgeStore.setConventionsActive(false);
  knowledgeStore.closeKnowledgeHistory();
});
</script>

<template>
  <Workbench facts :reading="Boolean(chosen)" :reader-label="t('knowledge.pendingContent')" :fullable="Boolean(shown)">
    <template #head>
      <slot name="head" />
      <div class="pending__tools">
        <AgentReviewFilter v-model="filter" :data-held="filterWaits" />
        <UiIconButton
          v-if="!agentView && decisions.length > 0"
          :icon="PhListChecks"
          :label="t('knowledge.batchSelect')"
          :aria-pressed="batch"
          @click="((batch = !batch), clearSelection())"
        />
      </div>
      <UiSelectionBar
        v-if="selecting"
        v-model="allSelected"
        :label="t('knowledge.selectAllDecisionsInList')"
        :select-text="t('knowledge.selectList')"
        :group-label="t('knowledge.decisionBulkActions')"
        :summary="t('knowledge.decisionsSelected', { count: selectedIds.length })"
        :count="selectedIds.length"
        :indeterminate="selectedIds.length > 0 && !allSelected"
        :disabled="selectionBusy"
        toolbar-testid="decision-batch-toolbar"
        summary-testid="decision-selection-summary"
      >
        <UiButton variant="link" size="sm" :disabled="selectionBusy" @click="clearSelection">{{
          t("knowledge.clearSelection")
        }}</UiButton>
        <UiButton size="sm" variant="primary" :disabled="selectionBusy" @click="reviewSelected('confirmed')">{{
          t("knowledge.confirmSelected")
        }}</UiButton>
        <UiButton size="sm" :disabled="selectionBusy" @click="reviewSelected('rejected')">{{
          t("knowledge.rejectSelected")
        }}</UiButton>
      </UiSelectionBar>
    </template>

    <div
      id="knowledge-panel-decisions"
      ref="list"
      class="pending"
      role="tabpanel"
      aria-labelledby="knowledge-tab-decisions"
      tabindex="-1"
      data-testid="knowledge-pending"
    >
      <template v-for="section in placedSections" :key="section.id">
        <section v-if="isListed(section)" :data-testid="sectionTestid(section.id)">
          <h2 class="pending__group">
            {{ heading(section.id) }}
            <span v-if="putAwayIn(section.id) > 0" class="pending__away">{{
              t("knowledge.putAwayOfThese", { count: putAwayIn(section.id) })
            }}</span>
          </h2>
          <UiFlash v-if="sectionError(section.id)" tone="danger">{{ sectionError(section.id) }}</UiFlash>
          <p v-else-if="section.entries.length === 0" class="pending__empty">{{ emptyText(section.id) }}</p>
          <ul class="pending__rows knowledge-rows">
            <UiBoxRow
              v-for="entry in section.entries"
              :key="entry.key"
              tag="li"
              class="pending__row"
              :data-testid="rowTestid(entry)"
              :data-pending-key="entry.key"
              :data-decision-id="entry.kind === 'decision' ? entry.decision.id : undefined"
              clickable
              :selected="entry.key === shownId"
              :title="rowTitle(entry)"
              :meta="rowMeta(entry)"
              @select="choose(entry.key)"
            >
              <template #title
                ><span class="knowledge-rows__title" :title="rowTitle(entry)">{{ rowTitle(entry) }}</span></template
              >
              <template #leading>
                <span v-if="selecting && entry.kind === 'decision'" class="pending__check">
                  <UiCheckbox
                    :model-value="selectedIds.includes(entry.decision.id)"
                    :label="t('knowledge.selectDecision', { text: graphNodeLabel(entry.decision.text, 48) })"
                    :disabled="selectionBusy || isReviewing(entry.decision.id)"
                    @update:model-value="selectItem(entry.decision.id, $event)"
                  />
                </span>
                <component :is="rowIcon(entry)" v-else :size="18" aria-hidden="true" />
              </template>
              <template #trailing>
                <StatusLabel v-if="rowVerdict(entry)" :status="rowVerdict(entry)!" />
                <StatusLabel
                  v-else-if="putAway.get(entry.key)"
                  :status="putAwayVisual[putAway.get(entry.key)!.state]"
                  :title="snoozeEnd(putAway.get(entry.key)!)"
                  data-testid="pending-put-away"
                />
                <time v-else-if="rowTime(entry)" class="pending__time" :title="formatDate(rowTime(entry)!)">{{
                  formatPointerTime(rowTime(entry)!)
                }}</time>
              </template>
            </UiBoxRow>
          </ul>
          <p
            v-if="section.id === 'decisions' && decisionsNote('knowledge.decisionsListed')"
            class="pending__empty"
            data-testid="agent-decisions-listed"
          >
            {{ decisionsNote("knowledge.decisionsListed") }}
          </p>
          <RouterLink
            v-if="section.id === 'stale' && staleKnowledgeTotal > section.entries.length"
            class="pending__all"
            :to="{
              name: 'knowledge',
              params: { tab: 'list' },
              query: { possiblyStale: 'only', project: projectId || undefined },
            }"
            >{{ t("knowledge.seeAllMayBeStale", { count: staleKnowledgeTotal }) }}</RouterLink
          >
          <template v-if="more(section.id)">
            <UiFlash v-if="more(section.id)!.error" tone="danger">{{ more(section.id)!.error }}</UiFlash>
            <UiFlash
              v-else-if="more(section.id)!.checkedNothing"
              tone="attention"
              :data-testid="`${more(section.id)!.testid}-checked-nothing`"
              >{{ t("common.checkedRowsHeldNothing") }}</UiFlash
            >
            <UiLoadMore
              v-if="more(section.id)!.has"
              :name="more(section.id)!.testid"
              :shown="section.entries.length"
              :total="more(section.id)!.total"
              :has-more="more(section.id)!.has"
              :loading="more(section.id)!.loading"
              @more="loadMore(section.id)"
            />
          </template>
        </section>
      </template>
      <!-- Under what has its place, so nothing that can be pressed moves when a list answers late. -->
      <UiSkeleton v-if="!settled" :count="2" :label="t('common.loading')" />
      <template v-if="usable && !agentView">
        <PendingNotice v-if="staleKnowledgePending" :reason="staleKnowledgePending" staleness />
        <button
          v-for="ask in asks"
          :key="ask.key"
          type="button"
          class="list-entry"
          :data-pending-key="ask.key"
          :aria-pressed="shownId === ask.key"
          :title="ask.hint"
          @click="choose(ask.key)"
        >
          {{ ask.title }}<PhCaretRight :size="18" aria-hidden="true" />
        </button>
      </template>
    </div>

    <template #reader>
      <KnowledgeReader
        v-if="shown?.kind === 'stale'"
        :key="shown.key"
        :item="shown.item"
        :convention-count="conventionCounts[shown.item.projectId] ?? 0"
        :convention-full="(conventionCounts[shown.item.projectId] ?? 0) >= KNOWLEDGE_CONVENTION_LIMIT"
        :position="position"
        :total="readerTotal"
        :has-previous="hasPrevious"
        :has-next="position < entries.length"
        :unread="!rootFor(shown.item.projectId)"
        :backable="!wide"
        @action="onKnowledgeAction"
        @previous="step(-1)"
        @next="step(1)"
        @back="back"
      >
        <template #tools>
          <UiIconButton
            :icon="PhBellZ"
            :label="t('attention.snooze')"
            :disabled="snoozing"
            @click="snooze('knowledge', shown.item.projectId, shown.item.id)"
          />
        </template>
      </KnowledgeReader>
      <ReaderFrame
        v-else-if="shown || shownId === ASK_REVIEW_KEY || shownId === ASK_CANDIDATES_KEY"
        ref="frame"
        :record-id="shownId"
        :toolbar-label="t('knowledge.pendingActions')"
        :position="position"
        :total="readerTotal"
        :has-previous="hasPrevious"
        :has-next="shown ? position < entries.length : hasNext"
        :backable="!wide"
        :data-testid="
          shown?.kind === 'decision'
            ? 'agent-decision-reader'
            : shown?.kind === 'candidate'
              ? 'knowledge-candidate'
              : shown
                ? 'agent-knowledge-reader'
                : 'pending-request-reader'
        "
        @previous="step(-1)"
        @next="step(1)"
        @back="back"
      >
        <template #actions>
          <template v-if="shown?.kind === 'decision' && !agentView">
            <UiButton
              data-primary
              size="sm"
              variant="primary"
              :loading="isReviewing(shown.decision.id)"
              :disabled="selectionBusy || isReviewing(shown.decision.id)"
              @click="reviewOne(shown.decision, 'confirmed')"
              >{{ t("common.confirm") }}</UiButton
            >
            <UiButton
              size="sm"
              :disabled="selectionBusy || isReviewing(shown.decision.id)"
              @click="reviewOne(shown.decision, 'rejected')"
              >{{ t("knowledge.overturnDecision") }}</UiButton
            >
          </template>
          <template v-else-if="shown?.kind === 'candidate' && !agentView">
            <UiButton
              data-primary
              size="sm"
              variant="primary"
              :loading="isDeciding(shown.candidate.id)"
              @click="accept(shown.candidate)"
              >{{ t("knowledge.accept") }}</UiButton
            >
            <UiButton
              size="sm"
              :icon="PhPencilSimple"
              :disabled="isDeciding(shown.candidate.id)"
              @click="openCandidateEditor(shown.candidate)"
              >{{ t("knowledge.editAndAccept") }}</UiButton
            >
            <UiButton size="sm" :disabled="isDeciding(shown.candidate.id)" @click="reject(shown.candidate)">{{
              t("knowledge.reject")
            }}</UiButton>
          </template>
          <UiButton
            v-else-if="shown?.kind === 'decision'"
            size="sm"
            :icon="PhArrowCounterClockwise"
            @click="
              overturn('decision', shown.decision.id, rootFor(shown.decision.projectId), {
                requestId: shown.decision.reviewRequestId,
              })
            "
            >{{ t("knowledge.overturn") }}</UiButton
          >
          <UiButton
            v-else-if="shown?.kind === 'candidate'"
            size="sm"
            :icon="PhArrowCounterClockwise"
            @click="
              overturn('candidate', shown.candidate.id, rootFor(shown.candidate.projectId), {
                requestId: shown.candidate.reviewRequestId,
              })
            "
            >{{ t("knowledge.overturn") }}</UiButton
          >
          <UiButton
            v-else-if="shown?.kind === 'reviewed'"
            size="sm"
            :icon="PhArrowCounterClockwise"
            @click="overturnKnowledge(shown.record)"
            >{{ t("knowledge.overturn") }}</UiButton
          >
        </template>

        <template v-if="shown?.kind === 'decision' && !agentView" #tools>
          <UiIconButton
            :icon="PhBookmarkSimple"
            :label="t('knowledge.turnIntoKnowledge')"
            @click="promote(shown.decision)"
          />
          <UiIconButton
            :icon="PhBellZ"
            :label="t('attention.snooze')"
            :disabled="snoozing"
            @click="snooze('decision', shown.decision.projectId, shown.decision.id)"
          />
          <UiActionMenu
            :label="t('knowledge.more')"
            :items="decisionMenu"
            :icon="PhDotsThreeVertical"
            icon-weight="bold"
            icon-only
            align="end"
            :disabled="snoozing"
            @select="onDecisionMenu($event, shown.decision)"
          />
        </template>

        <PendingDecision
          v-if="shown?.kind === 'decision'"
          :decision="shown.decision"
          :facts="facts"
          :reviewed="agentView"
          @source="openSource(shown.decision.sessionId)"
        />
        <PendingCandidate
          v-else-if="shown?.kind === 'candidate'"
          :candidate="shown.candidate"
          :facts="facts"
          :reviewed="agentView"
          @source="sessionsStore.openSessionDetail"
        />
        <div v-else-if="shown?.kind === 'reviewed'" class="pending__reviewed">
          <div><StatusLabel :status="knowledgeKindVisual[shown.record.knowledge.kind]" /></div>
          <h2 class="pending__reviewed-title">{{ shown.record.knowledge.title }}</h2>
          <AgentReviewVerdict
            :verdict="shown.record.verdict"
            :reason="shown.record.reason"
            :reviewed-at="shown.record.reviewedAt"
          />
          <p v-if="shown.record.successor" class="pending__successor" data-testid="agent-knowledge-successor">
            {{ t("knowledge.replacedBy", { title: shown.record.successor.title }) }}
          </p>
        </div>
        <AgentReviewRequestBox
          v-else-if="shownId === ASK_REVIEW_KEY"
          :project-id="projectId"
          :projects="projects"
          @update:project-id="chooseReviewProject"
        />
        <KnowledgeCandidateRequests v-else :projects="projects" :project-root="projectRoot" />
      </ReaderFrame>
      <UiSkeleton v-else-if="!settled" variant="text" :count="6" />
      <UiEmptyState
        v-else
        :icon="agentView ? PhRobot : PhSealQuestion"
        :title="refusal || (agentView ? t('knowledge.nothingAgentProcessed') : t('knowledge.chooseARecord'))"
        :description="agentView && !refusal ? t('knowledge.agentProcessedDecisionsHint') : undefined"
      />
    </template>

    <template v-if="shown?.kind === 'stale' || facts.length > 0" #side>
      <RecordFacts :facts="shown?.kind === 'stale' ? knowledgeFacts(shown.item) : facts" placement="beside" />
    </template>
  </Workbench>
</template>

<style scoped>
.pending__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

/* The choice of what to review fills the row; the batch button keeps its own width beside it. */
.pending__tools :deep(.ui-segmented) {
  flex: 1;
}

.pending__tools :deep(.ui-segmented button) {
  flex: 1 0 auto;
}

.pending__group {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-2) var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.pending__away {
  font-weight: 400;
}

.pending__rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The browser skips drawing rows out of sight; unlike a virtualized list it keeps the scroll position on refetch. */
.pending__row {
  content-visibility: auto;
  contain-intrinsic-size: auto 56px;
}

/* Above the row's stretched button, so ticking it does not open the record. */
.pending__check {
  position: relative;
  z-index: 1;
}

.pending__time {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-align: end;
}

.pending__empty {
  margin: 0;
  padding: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.pending__all,
.pending__reviewed-title {
  margin-top: var(--space-2);
  font-size: var(--text-xl);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.pending__successor {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}
</style>

<style scoped src="./knowledge-rows.css"></style>
