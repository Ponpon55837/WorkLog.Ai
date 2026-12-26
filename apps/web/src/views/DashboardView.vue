<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import { storeToRefs } from "pinia";
import { PhArrowRight, PhCaretRight, PhCheckCircle } from "@phosphor-icons/vue";
import type {
  AttentionItem,
  KnowledgeRecord,
  UpdateAttentionPreference,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { ATTENTION_KINDS } from "@work-intelligence/core";
import Workbench from "../components/layout/Workbench.vue";
import AttentionBox from "../components/domain/AttentionBox.vue";
import AttentionReader from "../components/domain/AttentionReader.vue";
import FirstRunChecklist from "../components/domain/FirstRunChecklist.vue";
import ProjectFilterSelect from "../components/domain/ProjectFilterSelect.vue";
import TodayOverview from "../components/domain/TodayOverview.vue";
import TodayRow from "../components/domain/TodayRow.vue";
import TodayWeek from "../components/domain/TodayWeek.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiPagination from "../components/ui/UiPagination.vue";
import { useDecisionReview } from "../composables/useDecisionReview";
import { useKnowledgeActions } from "../composables/useKnowledge";
import { useMediaQuery } from "../composables/useMediaQuery";
import { enumQuery, pageQuery, stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { watchKeyHints } from "../composables/useShellKeys";
import { useToast } from "../composables/useToast";
import { router } from "../router";
import { useActivityStore } from "../stores/activity";
import { useAttentionStore } from "../stores/attention";
import { useOutstandingItemsStore } from "../stores/outstanding-items";
import { useProjectsStore } from "../stores/projects";
import { useSessionsStore } from "../stores/sessions";
import { useSystemStatusStore } from "../stores/system-status";
import { useTodayStore } from "../stores/today";
import { isWaitingForAgent } from "../utils/attention";
import { errorMessage, formatCalendar, formatClock, formatReadableSummary, localDate } from "../utils/format";
import type { ListPageSize } from "../utils/labels";
import { sessionVerificationVisual } from "../utils/status";
import { completedToday, weekTotal } from "../utils/today";
import { t } from "../i18n";

// The overview read returns this many of the newest records.
const RECENT_LIMIT = 6;
const sizeOptions: readonly { value: ListPageSize; label: string }[] = [
  { value: 10, label: "10" },
  { value: 20, label: "20" },
  { value: 50, label: "50" },
];

const route = useRoute();
const projectsStore = useProjectsStore();
const { dashboard, projects, recentSessions, initialDataReady } = storeToRefs(projectsStore);
const activityStore = useActivityStore();
const { days: activityDays, activityLoaded, activityError } = storeToRefs(activityStore);
const attentionStore = useAttentionStore();
const { projectId, kind, view, page, pageSize, result, items, loaded, saving, openDecisionRequestAt } =
  storeToRefs(attentionStore);
const sessionsStore = useSessionsStore();
const { selectedDetail } = storeToRefs(sessionsStore);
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
useRouteQuery("attentionPage", page, pageQuery());
useRouteQuery("attentionSize", pageSize, enumQuery<ListPageSize>([10, 20, 50], 10));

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
const weekSessions = computed(() => weekTotal(activityDays.value, localDate(today.value)));
const weekLink = computed(() => ({ name: "reports", query: { period: "week" } }));
const selectedItem = computed(() => items.value.find((item) => item.id === selectedId.value) ?? lastSelected.value);
const position = computed(() => rows.value.findIndex((item) => item.id === selectedId.value) + 1);
// The list reads on into today's finished work, and so do the position and the two arrows.
const total = computed(() => rows.value.length + done.value.sessions.length);
const openSessionId = computed(() => selectedDetail.value?.session.id);
const readerItem = computed(() => (!overview.value && selectedId.value ? selectedItem.value : undefined));

function setRows(items: AttentionItem[], lead: string | undefined): void {
  rows.value = items;
  leadGroupId.value = lead;
}

function select(item: AttentionItem): void {
  if (openSessionId.value) sessionsStore.dismissSessionDetail();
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
      lead: { count: () => rows.value.length, back: backToPointers },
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

function step(delta: number): void {
  if (!position.value) return;
  const index = position.value - 1 + delta;
  const next = rows.value[index];
  if (next) return select(next);
  const session = done.value.sessions[index - rows.value.length];
  if (session) openSession(session);
}

/** The row that takes over from the one about to leave the list. */
function neighbor(): AttentionItem | undefined {
  return position.value ? (rows.value[position.value] ?? rows.value[position.value - 2]) : undefined;
}

function moveTo(next: AttentionItem | undefined): void {
  selectedId.value = next?.id ?? null;
  lastSelected.value = next ?? null;
  if (!next) reading.value = false;
}

async function reviewItem(item: AttentionItem, reviewStatus: "confirmed" | "rejected"): Promise<void> {
  const next = item.id === selectedId.value ? neighbor() : undefined;
  const applied = await review({ id: item.sourceId, projectId: item.projectId }, reviewStatus);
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

async function setItemStatus(itemId: string, status: "pending" | "completed"): Promise<boolean> {
  const result = await outstandingItemsStore.batchUpdateStatusInChunks({
    itemIds: [itemId],
    status,
    expectedStatus: status === "completed" ? "pending" : "completed",
  });
  if (result.failure) {
    showToast(errorMessage(result.failure, t("outstanding.couldNotUpdateTheOpenItemPleaseTry")), "danger");
  } else if (result.skippedItemIds.length) {
    showToast(t("outstanding.itemNoLongerPending"), "default");
  }
  return result.updatedItemIds.length > 0;
}

async function reopenItem(itemId: string): Promise<void> {
  if (await setItemStatus(itemId, "pending")) showToast(t("outstanding.openItemReopened"), "success");
}

async function completeItem(item: AttentionItem, itemId: string): Promise<void> {
  if (settling.value) return;
  const next = neighbor();
  settling.value = item.id;
  const applied = await setItemStatus(itemId, "completed");
  settling.value = null;
  if (!applied) return;
  showToast(t("outstanding.markedAsDone"), "success", { label: t("common.undo"), run: () => reopenItem(itemId) });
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
    if (next) moveTo(next);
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
    step(event.key === "j" ? 1 : -1);
    void focusRow(selectedId.value);
  } else if (event.key === "Escape" && overview.value) {
    void backToList();
  } else if (event.key === "Escape" && selectedId.value) {
    const id = selectedId.value;
    moveTo(undefined);
    dismissed.value = true;
    void focusRow(id);
  }
}

watchKeyHints(() => (wide.value && total.value > 0 && !openSessionId.value ? ["step", "read", "back"] : []));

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
// Back/forward restores the complete URL, while a user filter change starts at page one.
watch([projectId, kind, view, pageSize], () => {
  if (
    (route.query.attentionProject ?? "") !== projectId.value ||
    (route.query.attentionKind ?? "") !== kind.value ||
    (route.query.attentionView ?? "visible") !== view.value ||
    Number(route.query.attentionSize ?? 10) !== Number(pageSize.value)
  )
    page.value = 1;
});
watch([projectId, kind, view, page, pageSize], () => {
  openGroupIds.value = [];
  moveTo(undefined);
  dismissed.value = false;
});
watch(showFirstRunChecklist, (visible) => systemStatusStore.setSystemStatusActive(visible), { immediate: true });

onMounted(() => {
  activityStore.setActive(true);
  attentionStore.setActive(true);
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  activityStore.setActive(false);
  attentionStore.setActive(false);
  systemStatusStore.setSystemStatusActive(false);
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <Workbench :reading="reading" :reader-label="t('dashboard.readerLabel')" :fullable="Boolean(readerItem)">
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
      :selected-id="openSessionId || overview ? null : selectedId"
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
              [
                session.projectName,
                session.workSummary?.outcomes[0] ?? formatReadableSummary(session.summary).split('\n')[0],
              ]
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

    <template #foot>
      <UiPagination
        v-if="loaded && result && result.pageInfo.totalPages > 1"
        v-model:page-size="pageSize"
        :page-info="result.pageInfo"
        :size-label="t('attention.perPage')"
        :page-size-options="sizeOptions"
        @page="page = $event"
      />
      <div class="today__foot">
        <RouterLink v-if="activityLoaded && !activityError" class="today__week-link" :to="weekLink">
          <span>{{
            t(projectId ? "dashboard.weekTotalAllProjects" : "dashboard.weekTotal", { count: weekSessions })
          }}</span>
          <component :is="PhCaretRight" :size="18" aria-hidden="true" />
        </RouterLink>
        <!-- One column has no reader beside the list to carry the menu that opens the overview. -->
        <button v-if="!wide" type="button" class="today__week-link today__overview-link" @click="showOverview">
          <span>{{ t("dashboard.openOverview") }}</span>
          <component :is="PhCaretRight" :size="18" aria-hidden="true" />
        </button>
      </div>
    </template>

    <template #reader>
      <template v-if="overview">
        <UiButton v-if="!wide" variant="invisible" @click="backToList">{{ t("attention.backToList") }}</UiButton>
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
  line-height: var(--control-height);
  white-space: nowrap;
}

.today__done ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.today__group {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-right: var(--space-2);
}

.today__group h2 {
  margin: 0;
  padding: var(--space-3) var(--space-2) var(--space-1);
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

.today__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.today__week-link {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: var(--control-height);
  color: var(--fg-muted);
}

.today__overview-link {
  flex-basis: 100%;
  border: 0;
  background: none;
  text-align: left;
}

.today__week-link:hover {
  color: var(--fg);
}
</style>
