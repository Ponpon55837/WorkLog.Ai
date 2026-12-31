<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhArrowRight, PhCaretRight, PhCheckCircle, PhClockCounterClockwise } from "@phosphor-icons/vue";
import type {
  AttentionItem,
  KnowledgeRecord,
  UpdateAttentionPreference,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { ATTENTION_KINDS, isAttentionItemGroup } from "@work-intelligence/core";
import Workbench from "../components/layout/Workbench.vue";
import AttentionBox from "../components/domain/AttentionBox.vue";
import AttentionFacts from "../components/domain/AttentionFacts.vue";
import AttentionReader from "../components/domain/AttentionReader.vue";
import ReaderBackButton from "../components/layout/ReaderBackButton.vue";
import FirstRunChecklist from "../components/domain/FirstRunChecklist.vue";
import ProjectFilterSelect from "../components/domain/ProjectFilterSelect.vue";
import TodayOverview from "../components/domain/TodayOverview.vue";
import TodayRow from "../components/domain/TodayRow.vue";
import TodayWeek from "../components/domain/TodayWeek.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import { useDecisionReview } from "../composables/useDecisionReview";
import { useKnowledgeActions } from "../composables/useKnowledge";
import { useMediaQuery } from "../composables/useMediaQuery";
import { enumQuery, stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { watchKeyHints } from "../composables/useShellKeys";
import { useToast } from "../composables/useToast";
import { router } from "../router";
import { useActivityStore } from "../stores/activity";
import { useAttentionStore } from "../stores/attention";
import { useOutstandingItemsStore, type OutstandingItemTarget } from "../stores/outstanding-items";
import { useProjectsStore } from "../stores/projects";
import { useSessionsStore } from "../stores/sessions";
import { useSystemStatusStore } from "../stores/system-status";
import { useTodayStore } from "../stores/today";
import { isWaitingForAgent, reminderPlaces } from "../utils/attention";
import { errorMessage, formatCalendar, formatClock, firstSentence, localDate } from "../utils/format";
import { sessionVerificationVisual } from "../utils/status";
import { completedToday } from "../utils/today";
import { t } from "../i18n";

// The overview read returns this many of the newest records.
const RECENT_LIMIT = 6;

const projectsStore = useProjectsStore();
const { dashboard, projects, recentSessions, initialDataReady } = storeToRefs(projectsStore);
const activityStore = useActivityStore();
const { days: activityDays, activityLoaded, activityError, weekSessions, weekAnswered } = storeToRefs(activityStore);
const attentionStore = useAttentionStore();
const { projectId, kind, view, entries, shownCount, listTotal, hasMore, loaded, saving, openDecisionRequestAt } =
  storeToRefs(attentionStore);
const sessionsStore = useSessionsStore();
const { selectedDetail, refusal } = storeToRefs(sessionsStore);
const systemStatusStore = useSystemStatusStore();
const { systemStatus, systemStatusLoading, systemStatusError } = storeToRefs(systemStatusStore);
const { today } = storeToRefs(useTodayStore());
const { showToast } = useToast();
const { isReviewing, review } = useDecisionReview();
const { confirmKnowledge } = useKnowledgeActions();
const outstandingItemsStore = useOutstandingItemsStore();
const wide = useMediaQuery("(min-width: 768px)");
useRouteQuery("attentionView", view, enumQuery(["visible", "suppressed"], "visible"));
useRouteQuery("attentionProject", projectId, stringQuery());
useRouteQuery("attentionKind", kind, enumQuery(["", ...ATTENTION_KINDS], ""));

const attentionBox = useTemplateRef<InstanceType<typeof AttentionBox>>("attentionBox");
const openGroupIds = ref<string[]>([]);
const rows = ref<AttentionItem[]>([]);
const leadGroupId = ref<string>();
const selectedId = ref<string | null>(null);
// The record stays on screen when the list moves it off the page; it goes only when the reader acts on it.
const lastSelected = ref<AttentionItem | null>(null);
const dismissed = ref(false);
const overview = ref(false);
const reading = ref(false);
const actionError = ref("");
// The pointer whose source is being written, so its buttons cannot be pressed twice.
const settling = ref<string | null>(null);

const todayHeading = computed(() =>
  t("dashboard.todayHeading", {
    date: formatCalendar(localDate(today.value), { month: "long", day: "numeric" }),
  }),
);
const showFirstRunChecklist = computed(
  () => initialDataReady.value && (dashboard.value.trackedProjects === 0 || dashboard.value.finalizedSessions === 0),
);
const done = computed(() => completedToday(recentSessions.value, today.value, projectId.value, RECENT_LIMIT));
const items = computed(() => entries.value.flatMap((entry) => (isAttentionItemGroup(entry) ? entry.preview : [entry])));
const weekLink = computed(() => ({ name: "reports", query: { period: "week" } }));
const selectedItem = computed(() => items.value.find((item) => item.id === selectedId.value) ?? lastSelected.value);
const rowIndex = computed(() => rows.value.findIndex((item) => item.id === selectedId.value));
const places = computed(() => reminderPlaces(entries.value));
const position = computed(() => (rowIndex.value < 0 ? 0 : (places.value.get(rows.value[rowIndex.value]!.id) ?? 0)));
// As many as the foot of the list says there are, whether or not they are loaded.
const reminders = computed(() => Math.max(listTotal.value, shownCount.value));
// The list reads on into today's finished work, and so do the position and the two arrows.
const total = computed(() => reminders.value + done.value.sessions.length);
const hasNext = computed(
  () =>
    rowIndex.value >= 0 && (rowIndex.value < rows.value.length - 1 || hasMore.value || done.value.sessions.length > 0),
);
const openSessionId = computed(() => selectedDetail.value?.session.id);
const readerItem = computed(() =>
  !overview.value && !refusal.value && selectedId.value ? selectedItem.value : undefined,
);

function setRows(items: AttentionItem[], lead: string | undefined): void {
  rows.value = items;
  leadGroupId.value = lead;
}

function select(item: AttentionItem): void {
  if (openSessionId.value) sessionsStore.dismissSessionDetail();
  refusal.value = "";
  selectedId.value = item.id;
  lastSelected.value = item;
  dismissed.value = false;
  overview.value = false;
  reading.value = true;
}

function openSession(session: WorkSessionRecord): void {
  overview.value = false;
  void sessionsStore.openSessionDetail(session.id, {
    origin: {
      kind: "list",
      ids: done.value.sessions.map((item) => item.id),
      lead: { count: () => (rows.value.length ? reminders.value : 0), back: backToPointers },
    },
  });
}

function backToPointers(): void {
  const last = rows.value.at(-1);
  if (!last) return;
  select(last);
  void focusRow(last.id);
}

function showOverview(): void {
  if (openSessionId.value) sessionsStore.dismissSessionDetail();
  refusal.value = "";
  overview.value = true;
  reading.value = true;
}

async function focusRow(id: string | null): Promise<void> {
  await nextTick();
  if (!id) return;
  document.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"] button`)?.focus();
}

async function backToList(): Promise<void> {
  const id = selectedId.value;
  overview.value = false;
  reading.value = false;
  await focusRow(id);
}

async function revealAttention(): Promise<void> {
  overview.value = false;
  reading.value = false;
  await nextTick();
  attentionBox.value?.reveal();
}

async function step(delta: number): Promise<void> {
  if (rowIndex.value < 0) return;
  const next = rows.value[rowIndex.value + delta];
  if (next) return select(next);
  if (delta > 0) await stepPastRows();
}

/** After the last row come the reminders not loaded yet, then the work finished today. */
async function stepPastRows(): Promise<void> {
  const from = selectedId.value;
  while (hasMore.value) {
    const loadedRows = entries.value.length;
    await attentionStore.loadMore();
    await nextTick();
    const moved = selectedId.value !== from || rowIndex.value < 0 || openSessionId.value;
    if (moved || entries.value.length <= loadedRows) return;
    const next = rows.value[rowIndex.value + 1];
    if (next) return select(next);
  }
  const [session] = done.value.sessions;
  if (session) openSession(session);
}

/** The row that takes over from the one about to leave the list. */
function neighbor(): AttentionItem | undefined {
  return rowIndex.value < 0 ? undefined : (rows.value[rowIndex.value + 1] ?? rows.value[rowIndex.value - 1]);
}

function moveTo(next: AttentionItem | undefined): void {
  selectedId.value = next?.id ?? null;
  lastSelected.value = next ?? null;
  if (!next) reading.value = false;
}

async function reviewItem(item: AttentionItem, reviewStatus: "confirmed" | "rejected"): Promise<void> {
  const next = item.id === selectedId.value ? neighbor() : undefined;
  const applied = await review({ id: item.sourceId, projectId: item.projectId, reviewStatus: "pending" }, reviewStatus);
  if (applied && item.id === selectedId.value) moveTo(next);
}

async function settleKnowledge(item: AttentionItem, knowledge: KnowledgeRecord): Promise<void> {
  if (settling.value) return;
  const next = neighbor();
  settling.value = item.id;
  const applied = await confirmKnowledge(knowledge);
  settling.value = null;
  if (applied && item.id === selectedId.value) moveTo(next);
}

/** The item as the write left it, which is what undoing it rests on; none when nothing was written. */
async function setItemStatus(
  target: OutstandingItemTarget,
  status: "pending" | "completed",
): Promise<OutstandingItemTarget | undefined> {
  const result = await outstandingItemsStore.batchUpdateStatusInChunks({
    items: [target],
    status,
    expectedStatus: status === "completed" ? "pending" : "completed",
  });
  if (result.failure) {
    showToast(errorMessage(result.failure, t("outstanding.couldNotUpdateTheOpenItemPleaseTry")), "danger");
  } else if (result.skippedItemIds.length) {
    showToast(t(result.gone ? "outstanding.itemGone" : "outstanding.itemNoLongerPending"), "default");
  }
  return result.updated[0];
}

async function reopenItem(target: OutstandingItemTarget): Promise<void> {
  if (await setItemStatus(target, "pending")) showToast(t("outstanding.openItemReopened"), "success");
}

async function completeItem(item: AttentionItem, target: OutstandingItemTarget): Promise<void> {
  if (settling.value) return;
  const next = neighbor();
  settling.value = item.id;
  const closed = await setItemStatus(target, "completed");
  settling.value = null;
  if (!closed) return;
  showToast(t("outstanding.markedAsDone"), "success", { label: t("common.undo"), run: () => reopenItem(closed) });
  if (item.id === selectedId.value) moveTo(next);
}

async function changePreference(item: AttentionItem, action: UpdateAttentionPreference["action"]): Promise<void> {
  if (!item.projectId || !item.preference || saving.value) return;
  const next = neighbor();
  actionError.value = "";
  try {
    await attentionStore.setPreference({
      projectId: item.projectId,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: item.preference.revision,
      action,
    });
    showToast(t("attention.preferenceSaved"), "success");
    // The only pointer stays on screen: nothing takes its place, and the reader says when it has left the list.
    if (next && item.id === selectedId.value) moveTo(next);
  } catch (error) {
    actionError.value = errorMessage(error, t("attention.preferenceFailed"));
  }
}

function retryPreference(): void {
  void attentionStore.reload();
  actionError.value = "";
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || openSessionId.value) return;
  const target = event.target as HTMLElement | null;
  if (
    target?.closest("input, textarea, select, [contenteditable='true'], [role='menu']") ||
    document.body.classList.contains("modal-open")
  )
    return;
  if (event.key === "j" || event.key === "k") {
    event.preventDefault();
    void step(event.key === "j" ? 1 : -1).then(() => focusRow(selectedId.value));
  } else if (event.key === "Escape" && overview.value) {
    void backToList();
  } else if (event.key === "Escape" && selectedId.value) {
    const id = selectedId.value;
    moveTo(undefined);
    dismissed.value = true;
    void focusRow(id);
  }
}

watchKeyHints(() =>
  wide.value && rows.value.length + done.value.sessions.length > 0 && !openSessionId.value
    ? ["step", "read", "back"]
    : [],
);

// A wide screen opens the first pointer without putting it in the address. A first run keeps the reader for its steps.
// A merged row at the head is unfolded first, so that the first pointer is the first one listed.
watch(
  [rows, leadGroupId, wide, loaded, initialDataReady, showFirstRunChecklist],
  () => {
    if (selectedId.value || dismissed.value || !wide.value) return;
    if (!initialDataReady.value || showFirstRunChecklist.value) return;
    if (leadGroupId.value && !openGroupIds.value.includes(leadGroupId.value)) {
      openGroupIds.value = [...openGroupIds.value, leadGroupId.value];
      return;
    }
    if (!rows.value[0]) return;
    selectedId.value = rows.value[0].id;
    lastSelected.value = rows.value[0];
  },
  { immediate: true },
);
watch(items, () => {
  const current = items.value.find((item) => item.id === selectedId.value);
  if (current) lastSelected.value = current;
});
watch([projectId, kind, view], () => {
  refusal.value = "";
  openGroupIds.value = [];
  moveTo(undefined);
  dismissed.value = false;
});
watch(showFirstRunChecklist, (visible) => systemStatusStore.setSystemStatusActive(visible), { immediate: true });

onMounted(() => {
  activityStore.setActive(true);
  activityStore.setWeekActive(true);
  attentionStore.setActive(true);
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  activityStore.setActive(false);
  activityStore.setWeekActive(false);
  attentionStore.setActive(false);
  systemStatusStore.setSystemStatusActive(false);
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <Workbench facts :reading="reading" :reader-label="t('dashboard.readerLabel')" :fullable="Boolean(readerItem)">
    <template #head>
      <div class="today__heading">
        <h1>{{ todayHeading }}</h1>
        <ProjectFilterSelect v-model="projectId" />
      </div>
      <UiFlash v-if="activityError" tone="danger">
        {{ activityError }}
        <template #actions
          ><UiButton size="sm" @click="activityStore.reloadActivity()">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <TodayWeek
        :days="activityDays"
        :today="today"
        :known="activityLoaded && !activityError"
        @select="router.push({ name: 'reports', query: { period: 'day', date: $event } })"
      />
    </template>

    <FirstRunChecklist
      v-if="showFirstRunChecklist && !wide"
      :has-project="projects.length > 0"
      :has-tracked-project="dashboard.trackedProjects > 0"
      :has-session="dashboard.finalizedSessions > 0"
      :agent-connections="systemStatus?.agents ?? null"
      :agent-status-loading="systemStatusLoading"
      :agent-status-error="systemStatusError"
      :desktop-managed="systemStatus?.desktop?.managed === true"
    />
    <AttentionBox
      ref="attentionBox"
      v-model:open-group-ids="openGroupIds"
      :selected-id="openSessionId || overview || refusal ? null : selectedId"
      :card="!wide"
      :reviewing="isReviewing"
      @select="select"
      @review="reviewItem"
      @rows="setRows"
    />

    <section v-if="done.sessions.length || done.truncated" class="today__done">
      <div class="today__group">
        <h2>{{ t("dashboard.completedToday") }}</h2>
        <UiButton size="sm" variant="link" :trailing-icon="PhArrowRight" :to="{ name: 'sessions' }">{{
          t("dashboard.viewAll")
        }}</UiButton>
      </div>
      <ul v-if="done.sessions.length" :aria-label="t('dashboard.completedTodayList')">
        <li v-for="session in done.sessions" :key="session.id" :data-row="session.id" data-testid="session-row">
          <TodayRow
            :icon="sessionVerificationVisual(session).icon ?? PhCheckCircle"
            :icon-label="`Verification ${sessionVerificationVisual(session).label}`"
            :icon-tone="
              sessionVerificationVisual(session).tone === 'success' ? 'text' : sessionVerificationVisual(session).tone
            "
            :title="session.title"
            :sub="
              [session.projectName, firstSentence(session.summary) || session.workSummary?.outcomes[0]]
                .filter(Boolean)
                .join(' · ')
            "
            :side="formatClock(session.completedAt)"
            :selected="openSessionId === session.id"
            @select="openSession(session)"
          />
        </li>
      </ul>
      <p v-if="done.truncated" class="today__note">
        {{ t("dashboard.completedTodayPartial", { count: RECENT_LIMIT }) }}
      </p>
    </section>

    <div>
      <RouterLink v-if="weekSessions !== undefined" class="list-entry" :to="weekLink">
        <span>{{
          t(projectId ? "dashboard.weekTotalAllProjects" : "dashboard.weekTotal", { count: weekSessions })
        }}</span>
        <component :is="PhCaretRight" :size="18" aria-hidden="true" />
      </RouterLink>
      <!-- One column has no reader beside the list to carry the menu that opens the overview. -->
      <button v-if="!wide" type="button" class="list-entry" :data-held="!weekAnswered" @click="showOverview">
        <span>{{ t("dashboard.openOverview") }}</span>
        <component :is="PhCaretRight" :size="18" aria-hidden="true" />
      </button>
    </div>

    <template #reader>
      <template v-if="overview">
        <ReaderBackButton v-if="!wide" :label="t('attention.backToList')" @click="backToList" />
        <TodayOverview @close="backToList" @attention="revealAttention" />
      </template>
      <AttentionReader
        v-else-if="readerItem"
        :item="readerItem"
        :view="view"
        :waiting="isWaitingForAgent(readerItem, openDecisionRequestAt)"
        :saving="saving"
        :reviewing="isReviewing(readerItem.sourceId) || settling === readerItem.id"
        :position="position"
        :total="total"
        :has-previous="rowIndex > 0"
        :has-next="hasNext"
        :back="!wide"
        :error="actionError"
        @retry="retryPreference"
        @review="reviewItem(readerItem, $event)"
        @confirm-knowledge="settleKnowledge(readerItem, $event)"
        @complete="completeItem(readerItem, $event)"
        @preference="changePreference(readerItem, $event)"
        @step="step"
        @back="backToList"
        @overview="showOverview"
      />
      <UiEmptyState v-else-if="refusal" :icon="PhClockCounterClockwise" :title="refusal" />
      <FirstRunChecklist
        v-else-if="showFirstRunChecklist"
        :has-project="projects.length > 0"
        :has-tracked-project="dashboard.trackedProjects > 0"
        :has-session="dashboard.finalizedSessions > 0"
        :agent-connections="systemStatus?.agents ?? null"
        :agent-status-loading="systemStatusLoading"
        :agent-status-error="systemStatusError"
        :desktop-managed="systemStatus?.desktop?.managed === true"
      />
      <UiEmptyState
        v-else
        :icon="PhCheckCircle"
        :title="t('dashboard.nothingSelected')"
        :description="t('dashboard.nothingSelectedDescription')"
      >
        <template #action>
          <UiButton size="sm" @click="showOverview">{{ t("dashboard.openOverview") }}</UiButton>
        </template>
      </UiEmptyState>
    </template>

    <template v-if="readerItem && !overview" #side>
      <AttentionFacts :item="readerItem" placement="beside" />
    </template>
  </Workbench>
</template>

<style scoped>
.today__heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.today__heading h1 {
  margin: 0;
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.today__done ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.today__group {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  background: var(--bg-canvas);
  justify-content: space-between;
  padding: var(--space-3) var(--space-2) var(--space-1);
}

.today__group h2 {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.today__note {
  margin: 0;
  padding: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
