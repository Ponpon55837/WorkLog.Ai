<script setup lang="ts">
import { computed } from "vue";
import { PhArrowRight, PhGitBranch } from "@phosphor-icons/vue";
import type { SessionDetail, ThreadMember, ThreadOwedThing } from "@work-intelligence/core";
import { formatDate, formatDuration, formatShortDayTime } from "../../utils/format";
import { shownVerificationStatus } from "../../utils/status";
import UiCounter from "../ui/UiCounter.vue";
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
const duration = computed(() => {
  const session = props.detail?.session;
  return session?.startedAt ? formatDuration(session.startedAt, session.completedAt) : "";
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

function originLabel(origin: string): string {
  if (origin === "user_requested") return t("session.requestedByYou");
  if (origin === "agent_autonomous") return t("session.agentSOwnChoice");
  return t("session.sourceNotMarked");
}

function reviewLabel(reviewStatus: string): string {
  if (reviewStatus === "confirmed") return t("common.confirmed");
  if (reviewStatus === "rejected") return t("common.rejected");
  return reviewStatus === "promoted" ? t("session.turnedIntoKnowledge") : t("common.unconfirmed");
}
</script>

<template>
  <section class="thread-detail" :aria-label="t('threads.memberDetail')" data-testid="thread-detail">
    <p class="thread-detail__state">
      <component :is="status.icon" :size="16" :class="`thread-detail__tone--${status.tone}`" aria-hidden="true" />
      <span :class="`thread-detail__tone--${status.tone}`">{{ status.label }}</span>
      <time :datetime="member.completedAt" :title="formatDate(member.completedAt)">{{
        formatShortDayTime(member.completedAt)
      }}</time>
      <span v-if="duration">{{ duration }}</span>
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
      <template v-if="member.workspace.kind !== 'main'">
        <h4>{{ t("threads.where") }}</h4>
        <p v-if="member.workspace.kind === 'worktree'" class="thread-detail__text">
          <PhGitBranch :size="14" aria-hidden="true" />
          <code>{{ member.workspace.name }}</code>
        </p>
        <p v-else class="thread-detail__text">{{ t("threads.unrecordedFolder") }}</p>
      </template>
      <template v-if="detail.decisions.length > 0">
        <h4>{{ t("common.decisions") }}</h4>
        <ul>
          <li v-for="decision in detail.decisions" :key="decision.id">
            {{ decision.text }}
            <span class="thread-detail__sub"
              >{{ originLabel(decision.origin) }} · {{ reviewLabel(decision.reviewStatus) }}</span
            >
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
      <template v-if="detail.session.changedFiles.length > 0">
        <h4>{{ t("threads.changedFiles") }} <UiCounter :count="detail.session.changedFiles.length" /></h4>
        <ChangedFileList :session="detail.session" :project="detail.project" />
      </template>
      <template v-if="detail.knowledge.length > 0">
        <h4>{{ t("threads.leftKnowledge") }}</h4>
        <ul>
          <li v-for="item in detail.knowledge" :key="item.id">{{ item.title }}</li>
        </ul>
      </template>
    </template>
    <template v-if="previous.length > 0">
      <h4>{{ t("threads.continuesWhich") }}</h4>
      <ul>
        <li v-for="item in previous" :key="item.sessionId">
          <button type="button" class="thread-detail__link" @click="emit('select', item.sessionId)">
            {{ item.title }}
          </button>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
/* In the narrow column the files are a plain list: no rules between them and no inset. */
.thread-detail :deep(.changed-files__row) {
  padding: 2px 0;
  border-top: 0;
}

.thread-detail {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-4);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
  overflow-wrap: anywhere;
}

.thread-detail__state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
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

.thread-detail__sub {
  display: block;
  color: var(--fg-muted);
}

.thread-detail__heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
}

.thread-detail h3 {
  font-size: var(--text-md);
}

.thread-detail h4 {
  margin-top: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.thread-detail ul {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.thread-detail__link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  text-align: left;
  text-decoration: underline;
}
</style>
