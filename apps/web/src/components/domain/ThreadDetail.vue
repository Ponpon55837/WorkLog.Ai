<script setup lang="ts">
import { computed } from "vue";
import { PhArrowRight, PhGitBranch } from "@phosphor-icons/vue";
import type { SessionDecisionRecord, SessionDetail, ThreadMember, ThreadOwedThing } from "@work-intelligence/core";
import { changedPaths } from "../../utils/changed-files";
import { formatDate, formatDuration, formatShortDayTime } from "../../utils/format";
import { shownVerificationStatus } from "../../utils/status";
import UiIconButton from "../ui/UiIconButton.vue";
import ChangedFileList from "./ChangedFileList.vue";
import { t } from "../../i18n";

const props = defineProps<{
  member: ThreadMember;
  detail?: SessionDetail;
  owed: ThreadOwedThing[];
}>();
const emit = defineEmits<{ open: [sessionId: string]; select: [sessionId: string] }>();

const status = computed(() => shownVerificationStatus[props.member.verificationStatus]);
const when = computed(() => {
  const session = props.detail?.session;
  const time = formatShortDayTime(props.member.completedAt);
  const duration = session?.startedAt ? formatDuration(session.startedAt, session.completedAt) : "";
  return duration ? t("threads.timeAndDuration", { time, duration }) : time;
});
/** A summary that only repeats the title is not said twice. */
const summary = computed(() => {
  const text = props.detail?.session.summary?.trim() ?? "";
  const bare = (value: string) => value.trim().replace(/[。.]+$/u, "");
  return bare(text) === bare(props.member.title) ? "" : text;
});
const previous = computed(
  () => props.detail?.links.items.filter((link) => link.relation === "continues" && !link.voided) ?? [],
);
const openItems = computed(() =>
  props.owed.filter((item) => item.sessionId === props.member.sessionId && item.kind === "outstanding"),
);

const deciders: Record<string, string> = {
  user_requested: t("threads.decidedByYou"),
  agent_autonomous: t("threads.decidedByAgent"),
};
const decisionStates: Record<SessionDecisionRecord["reviewStatus"], string> = {
  pending: t("threads.decisionPending"),
  confirmed: t("threads.decisionConfirmed"),
  rejected: t("threads.decisionRejected"),
  promoted: t("threads.decisionPromoted"),
};

function decisionNote({ origin, reviewStatus }: SessionDecisionRecord): string {
  const by = deciders[origin] ?? t("threads.decidedUnknown");
  return t("threads.decisionNote", { by, state: decisionStates[reviewStatus] });
}
</script>

<template>
  <section class="thread-detail" :aria-label="t('threads.memberDetail')" data-testid="thread-detail">
    <p class="thread-detail__state">
      <component :is="status.icon" :size="16" :class="`thread-detail__tone--${status.tone}`" aria-hidden="true" />
      <span :class="`thread-detail__tone--${status.tone}`">{{ status.label }}</span>
      <time :datetime="member.completedAt" :title="formatDate(member.completedAt)">{{ when }}</time>
    </p>
    <div class="thread-detail__heading">
      <h3>{{ member.title }}</h3>
      <UiIconButton
        :icon="PhArrowRight"
        :label="t('threads.readWholeSession')"
        @click="emit('open', member.sessionId)"
      />
    </div>
    <template v-if="detail">
      <p v-if="summary" class="thread-detail__text">{{ summary }}</p>
      <template v-if="member.workspace.kind === 'worktree'">
        <h4>{{ t("threads.where") }}</h4>
        <p class="thread-detail__text">
          <PhGitBranch :size="14" aria-hidden="true" />
          <code>{{ member.workspace.name }}</code>
        </p>
      </template>
      <template v-if="detail.decisions.length > 0">
        <h4>{{ t("threads.decisionsHeading") }}</h4>
        <ul>
          <li v-for="decision in detail.decisions" :key="decision.id">
            {{ decision.text }}
            <span class="thread-detail__sub">{{ decisionNote(decision) }}</span>
          </li>
        </ul>
      </template>
      <template v-if="openItems.length > 0">
        <h4>{{ t("threads.notDone") }}</h4>
        <ul>
          <li v-for="(item, index) in openItems" :key="index">{{ item.text }}</li>
        </ul>
      </template>
      <template v-if="detail.session.verification?.gaps?.length">
        <h4>{{ t("threads.notVerifiedHeading") }}</h4>
        <ul>
          <li v-for="gap in detail.session.verification.gaps" :key="gap">{{ gap }}</li>
        </ul>
      </template>
      <template v-if="detail.knowledge.length > 0">
        <h4>{{ t("threads.leftKnowledge") }}</h4>
        <ul>
          <li v-for="item in detail.knowledge" :key="item.id">{{ item.title }}</li>
        </ul>
      </template>
      <template v-if="changedPaths(detail.session).length > 0">
        <h4 :title="t('session.changedFilesAreNotGit')">{{ t("threads.changedFiles") }}</h4>
        <ChangedFileList bare class="thread-detail__files" :session="detail.session" :project="detail.project" />
      </template>
    </template>
    <template v-if="previous.length > 0">
      <h4>{{ t("threads.continuesWhich") }}</h4>
      <div v-for="item in previous" :key="item.sessionId">
        <button type="button" class="thread-detail__link" @click="emit('select', item.sessionId)">
          {{ item.title }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.thread-detail {
  padding: var(--space-4);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
  overflow-wrap: anywhere;
}

.thread-detail__state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 var(--space-2);
  margin-bottom: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.thread-detail__state > :is(span, time) {
  font-weight: 500;
}

.thread-detail__tone--success {
  color: var(--fg);
}
.thread-detail__tone--attention {
  color: var(--attention);
}
.thread-detail__tone--danger {
  color: var(--danger);
}

.thread-detail__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.thread-detail h3 {
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.5;
}

.thread-detail h4 {
  margin: var(--space-6) 0 var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.thread-detail__text {
  margin-top: var(--space-1);
}

.thread-detail ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.thread-detail li {
  padding: var(--space-1) 0;
}

.thread-detail__sub {
  display: block;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* The narrow column sets the paths in the small code size. */
.thread-detail__files {
  padding-top: var(--space-2);
}

.thread-detail__files :deep(.changed-files__path) {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  line-height: 1.5;
}

.thread-detail__link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-weight: 500;
  text-align: left;
  text-decoration: underline;
  text-decoration-color: var(--accent-border);
  text-underline-offset: var(--space-1);
}

.thread-detail__link:hover {
  text-decoration-color: currentColor;
}
</style>
