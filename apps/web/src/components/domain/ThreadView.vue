<script setup lang="ts">
import { computed } from "vue";
import { PhCaretDown, PhDotsThree, PhGitBranch } from "@phosphor-icons/vue";
import type { ThreadFold, ThreadMember, ThreadOwedThing, ThreadRow } from "@work-intelligence/core";
import type { FoldMembers } from "../../stores/threads";
import { formatClock, formatShortDay } from "../../utils/format";
import { shownVerificationStatus } from "../../utils/status";
import { threadTimeline } from "../../utils/thread-timeline";
import UiButton from "../ui/UiButton.vue";
import { t } from "../../i18n";

type Note = { label: string; text: string; tone?: "attention" };

const props = defineProps<{
  rows: ThreadRow[];
  folds: ReadonlyMap<string, FoldMembers>;
  owed: ThreadOwedThing[];
  atLeast: boolean;
  selectedId: string;
}>();
const emit = defineEmits<{
  select: [sessionId: string];
  "toggle-fold": [after: string, before: string];
  "more-fold": [key: string];
}>();

const timeline = computed(() => threadTimeline(props.rows, props.folds, props.atLeast));

/** The texts of what a member still owes, when the loaded part of the list holds all of them; else how many. */
function owedText(member: ThreadMember, kind: "decision" | "outstanding" | "gap", count: number): string {
  const texts = props.owed.filter((item) => item.sessionId === member.sessionId && item.kind === kind);
  return texts.length === count
    ? texts.map((item) => item.text).join(t("common.listSeparator"))
    : t("threads.things", { count });
}

function notes(member: ThreadMember): Note[] {
  const found: Note[] = [];
  if (member.alsoContinues.length > 0) {
    found.push({
      label: t("threads.alsoContinues"),
      text: member.alsoContinues.map((item) => item.title).join(t("common.listSeparator")),
    });
  }
  if (member.verificationStatus === "failed") {
    found.push({ label: t("common.failed"), text: "" });
  }
  if (member.rejectedDecisionCount > 0) {
    found.push({
      label: t("threads.overturned"),
      text: t("threads.decisions", { count: member.rejectedDecisionCount }),
    });
  }
  if (member.pendingDecisionCount > 0) {
    const text = owedText(member, "decision", member.pendingDecisionCount);
    found.push({ label: t("threads.toConfirm"), text, tone: "attention" });
  }
  if (member.openItemCount > 0) {
    const text = owedText(member, "outstanding", member.openItemCount);
    found.push({ label: t("threads.notDone"), text, tone: "attention" });
  }
  // The server counts the gaps only when the first page cannot hold them all.
  const gapCount =
    member.gapCount ?? props.owed.filter((item) => item.sessionId === member.sessionId && item.kind === "gap").length;
  if (gapCount > 0) {
    const text = owedText(member, "gap", gapCount);
    found.push({ label: t("threads.notVerified"), text, tone: "attention" });
  }
  if (member.knowledgeCount > 0) {
    found.push({ label: t("threads.knowledge"), text: t("threads.knowledgeCount", { count: member.knowledgeCount }) });
  }
  return found;
}

function foldText(fold: ThreadFold): string {
  const day = formatShortDay(fold.lastAt);
  if (fold.allSmooth) return t("threads.foldSmooth", { count: fold.count, day });
  const parts = [
    fold.owedCount > 0 ? t("threads.foldOwed", { count: fold.owedCount }) : "",
    fold.setbackCount > 0 ? t("threads.foldSetback", { count: fold.setbackCount }) : "",
  ].filter(Boolean);
  return parts.length > 0
    ? t("threads.foldWith", { count: fold.count, what: parts.join(t("common.listSeparator")), day })
    : t("threads.fold", { count: fold.count, day });
}
</script>

<template>
  <div class="thread-line">
    <p v-if="timeline.wholeWorktree" class="thread-line__whole" data-testid="thread-whole-worktree">
      {{ t("threads.wholeWorktree") }}
      <span class="thread-line__tree"><PhGitBranch :size="14" aria-hidden="true" />{{ timeline.wholeWorktree }}</span>
    </p>
    <ol class="thread-line__list" :aria-label="t('threads.timeline')">
      <template v-for="entry in timeline.entries" :key="entry.key">
        <li v-if="entry.kind === 'day'" class="thread-line__day">{{ formatShortDay(entry.at) }}</li>
        <li
          v-else-if="entry.kind === 'move'"
          :class="['thread-line__move', { 'thread-line__move--worktree': entry.name }]"
          data-testid="thread-move"
        >
          <span class="thread-line__sentence">
            <template v-if="entry.name">
              {{ t("threads.movedToWorktree") }}
              <span class="thread-line__tree"><PhGitBranch :size="14" aria-hidden="true" />{{ entry.name }}</span>
            </template>
            <template v-else>{{ t("threads.movedToMain") }}</template>
          </span>
        </li>
        <li v-else-if="entry.kind === 'fold'" class="thread-line__fold">
          <button
            type="button"
            class="thread-line__fold-button"
            :aria-expanded="entry.open"
            data-testid="thread-fold"
            @click="emit('toggle-fold', entry.fold.afterSessionId, entry.fold.beforeSessionId)"
          >
            <span class="thread-line__fold-dot" aria-hidden="true">
              <component :is="entry.open ? PhCaretDown : PhDotsThree" :size="16" />
            </span>
            <span>{{ entry.open ? t("threads.foldClose", { count: entry.fold.count }) : foldText(entry.fold) }}</span>
          </button>
        </li>
        <li v-else-if="entry.kind === 'fold-more'" class="thread-line__fold">
          <UiButton size="sm" @click="emit('more-fold', entry.foldKey)">{{ t("threads.loadMore") }}</UiButton>
        </li>
        <li
          v-else
          :class="['thread-line__row', { 'thread-line__row--worktree': entry.worktree }]"
          data-testid="thread-row"
        >
          <time class="thread-line__time" :datetime="entry.member.completedAt">{{
            formatClock(entry.member.completedAt)
          }}</time>
          <span
            :class="[
              'thread-line__dot',
              `thread-line__dot--${shownVerificationStatus[entry.member.verificationStatus].tone}`,
            ]"
            :title="shownVerificationStatus[entry.member.verificationStatus].label"
          >
            <component
              :is="shownVerificationStatus[entry.member.verificationStatus].icon"
              :size="16"
              aria-hidden="true"
            />
            <span class="sr-only">{{ shownVerificationStatus[entry.member.verificationStatus].label }}</span>
          </span>
          <div class="thread-line__body">
            <button
              type="button"
              class="thread-line__title"
              :aria-pressed="entry.member.sessionId === selectedId"
              @click="emit('select', entry.member.sessionId)"
            >
              {{ entry.member.title }}
            </button>
            <dl v-if="notes(entry.member).length > 0" class="thread-line__notes">
              <template v-for="note in notes(entry.member)" :key="note.label">
                <dt :class="{ 'thread-line__note--attention': note.tone }">{{ note.label }}</dt>
                <dd>{{ note.text }}</dd>
              </template>
            </dl>
            <slot name="detail" :session-id="entry.member.sessionId" />
          </div>
        </li>
      </template>
    </ol>
  </div>
</template>

<style scoped>
.thread-line__whole {
  margin-bottom: var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.thread-line__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.thread-line__tree {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-2);
  border: 1px solid var(--border);
  border-radius: 999px;
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.thread-line__day {
  padding: var(--space-3) 0 var(--space-1) 76px;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.thread-line__day,
.thread-line__move,
.thread-line__fold,
.thread-line__row {
  position: relative;
}

/* The line runs through every entry, from the first dot to the last. */
.thread-line__day::before,
.thread-line__move::before,
.thread-line__fold::before,
.thread-line__row::before {
  --thread-color: var(--border);

  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 57px;
  width: 2px;
  background: var(--thread-color);
}

.thread-line__day:first-child::before {
  content: none;
}

.thread-line__day:first-child + .thread-line__row::before {
  top: var(--space-4);
}

.thread-line__row:last-child::before {
  bottom: auto;
  height: var(--space-4);
}

.thread-line__move--worktree::before,
.thread-line__row--worktree::before {
  --thread-color: var(--accent);
}

.thread-line__move {
  padding: var(--space-2) 0 var(--space-2) 76px;
}

.thread-line__sentence {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius);
  background: var(--accent-soft);
  font-size: var(--text-sm);
}

.thread-line__fold {
  padding: var(--space-1) 0;
}

.thread-line__fold:has(> :not(.thread-line__fold-button)) {
  padding-left: 76px;
}

/* A row like the others: the dot sits on the line, the sentence starts where the titles do. */
.thread-line__fold-button {
  display: grid;
  grid-template-columns: 40px 20px minmax(0, 1fr);
  column-gap: var(--space-2);
  width: 100%;
  padding: var(--space-2) 0;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg-muted);
  text-align: left;
}

.thread-line__fold-dot {
  position: relative;
  grid-column: 2;
  display: flex;
  justify-content: center;
  height: 22px;
  padding-top: 2px;
  background: var(--bg-surface);
}

.thread-line__fold-button:hover {
  background: var(--bg-muted);
}

.thread-line__fold-button:hover .thread-line__fold-dot {
  background: var(--bg-muted);
}

.thread-line__row {
  display: grid;
  grid-template-columns: 40px 20px minmax(0, 1fr);
  column-gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) 0;
  border-radius: var(--radius);
}

.thread-line__time {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-align: right;
  white-space: nowrap;
}

.thread-line__dot {
  position: relative;
  display: flex;
  justify-content: center;
  height: 22px;
  padding-top: 2px;
  background: var(--bg-surface);
  color: var(--fg-muted);
}

.thread-line__dot--danger {
  color: var(--danger);
}

.thread-line__dot--attention {
  color: var(--attention);
}

.thread-line__body {
  min-width: 0;
}

.thread-line__title {
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--fg);
  font-weight: 500;
  text-align: left;
  overflow-wrap: anywhere;
}

/* The whole row chooses the record, not only its title. */
.thread-line__title::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: var(--radius);
}

.thread-line__body > :deep(.thread-detail) {
  position: relative;
  z-index: 1;
}

.thread-line__row:has(.thread-line__title:hover) {
  background: var(--bg-muted);
}

.thread-line__row:has(.thread-line__title:hover) .thread-line__dot {
  background: var(--bg-muted);
}

.thread-line__row:has(.thread-line__title[aria-pressed="true"]) {
  background: var(--accent-soft);
}

.thread-line__row:has(.thread-line__title[aria-pressed="true"]) .thread-line__dot {
  background: color-mix(in srgb, var(--accent) 16%, var(--bg-surface));
  color: var(--fg);
}

.thread-line__notes {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr);
  gap: 2px var(--space-2);
  margin: var(--space-1) 0 0 var(--space-1);
  font-size: var(--text-sm);
}

.thread-line__notes dt {
  color: var(--fg-muted);
}

.thread-line__notes dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.thread-line__notes dt.thread-line__note--attention {
  color: var(--attention);
}
</style>
