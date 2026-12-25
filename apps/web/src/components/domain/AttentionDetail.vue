<script setup lang="ts">
import { computed, onBeforeUnmount, watchEffect } from "vue";
import { storeToRefs } from "pinia";
import { PhArrowRight } from "@phosphor-icons/vue";
import type { AttentionItem } from "@work-intelligence/core";
import StatusLabel from "./StatusLabel.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import { useAttentionDetailStore } from "../../stores/attention-detail";
import { attentionRoute } from "../../utils/attention";
import { formatDate, formatReadableSummary, formatRelative } from "../../utils/format";
import { sessionVerificationVisual } from "../../utils/status";
import { t } from "../../i18n";

/** The part of a pointer that has to be read from its source; what the pointer itself says is above and already there. */
const props = defineProps<{ item: AttentionItem }>();

const detailStore = useAttentionDetailStore();
const { answer, error } = storeToRefs(detailStore);

const session = computed(() => (answer.value?.kind === "decision" ? answer.value.detail.session : undefined));
const outcomes = computed(() => session.value?.workSummary?.outcomes ?? []);

// The one link to where the pointer is settled; it says how many there are when not all of them are shown.
const sourceLabel = computed(() =>
  answer.value?.kind === "outstanding" && answer.value.total > answer.value.items.length
    ? t("attention.detail.viewAllOutstanding", { count: answer.value.total })
    : t("attention.openSource"),
);

function sessionRoute(sessionId: string) {
  return { name: "sessions", query: { project: props.item.projectId, session: sessionId } };
}

watchEffect(() => detailStore.show(props.item));
onBeforeUnmount(() => detailStore.show(null));
</script>

<template>
  <div class="attention-detail" data-testid="attention-detail" aria-live="polite">
    <UiFlash v-if="error" tone="danger"
      >{{ error
      }}<template #actions
        ><UiButton size="sm" @click="detailStore.retry()">{{ t("common.retry") }}</UiButton></template
      ></UiFlash
    >
    <p v-if="!answer && !error" class="attention-detail__note">{{ t("attention.loadingShort") }}</p>
    <p v-else-if="answer?.kind === 'gone'" class="attention-detail__note">{{ t("attention.detail.gone") }}</p>
    <p v-else-if="answer?.kind === 'off'" class="attention-detail__note">{{ t("attention.scopeSkipped") }}</p>

    <template v-else-if="session">
      <UiFlash v-if="session.voided" tone="attention">{{ t("attention.detail.sessionVoided") }}</UiFlash>
      <section>
        <h3>{{ t("attention.detail.whatWasDone") }}</h3>
        <p class="attention-detail__note">
          {{ session.title }} ·
          <time :datetime="session.completedAt">{{ formatDate(session.completedAt) }}</time>
        </p>
        <ul v-if="outcomes.length">
          <li v-for="(outcome, index) in outcomes" :key="index">{{ outcome }}</li>
        </ul>
        <p v-else class="attention-detail__text">{{ formatReadableSummary(session.summary) }}</p>
      </section>
      <section data-testid="attention-gaps">
        <h3>
          {{ t("attention.detail.notVerified") }}
          <StatusLabel :status="sessionVerificationVisual(session)" />
        </h3>
        <ul v-if="session.verification?.gaps?.length">
          <li v-for="(gap, index) in session.verification.gaps" :key="index">{{ gap }}</li>
        </ul>
        <p v-else class="attention-detail__note">
          {{ t(session.verification?.gaps ? "attention.detail.noGaps" : "attention.detail.gapsNotStated") }}
        </p>
      </section>
      <UiButton variant="link" :to="sessionRoute(session.id)" :trailing-icon="PhArrowRight">{{
        t("attention.detail.readSession", { title: session.title })
      }}</UiButton>
    </template>

    <template v-else-if="answer?.kind === 'knowledge'">
      <p class="attention-detail__text">{{ answer.knowledge.body }}</p>
      <section>
        <h3>{{ t("knowledge.appliesToPaths") }}</h3>
        <ul v-if="answer.knowledge.appliesTo.length">
          <li v-for="pattern in answer.knowledge.appliesTo" :key="pattern">
            <code>{{ pattern }}</code>
          </li>
        </ul>
        <p v-else class="attention-detail__note">{{ t("attention.detail.noPaths") }}</p>
      </section>
      <section v-if="answer.knowledge.review || answer.knowledge.possiblyStale || answer.knowledge.stalenessUnchecked">
        <h3>{{ t("attention.detail.whyCheck") }}</h3>
        <p v-if="answer.knowledge.review">
          {{ t("knowledge.aSessionReportedThatThis", { value: formatRelative(answer.knowledge.review.at) }) }}
        </p>
        <p v-if="answer.knowledge.possiblyStale">
          {{
            t("knowledge.changed", {
              sessionTitle: answer.knowledge.possiblyStale.sessionTitle,
              when: formatRelative(answer.knowledge.possiblyStale.completedAt),
            })
          }}
          <code>{{ answer.knowledge.possiblyStale.paths.join(t("common.listSeparator")) }}</code><template
            v-if="answer.knowledge.possiblyStale.sessionCount > 1"
            >{{
              t("knowledge.sessionsChangedThesePathsSince", {
                sessionCount: answer.knowledge.possiblyStale.sessionCount,
              })
            }}</template
          >{{ t("common.sentenceEnd") }}
        </p>
        <p v-if="answer.knowledge.stalenessUnchecked">{{ t("knowledge.stalenessUncheckedReason") }}</p>
      </section>
    </template>

    <template v-else-if="answer?.kind === 'knowledge_page'">
      <p class="attention-detail__text">{{ answer.page.question }}</p>
      <p v-if="answer.page.newSessionCount">
        {{ t("knowledge.newSessionsToAssessCount", { newSessionCount: answer.page.newSessionCount }) }}
      </p>
      <p v-if="answer.page.updateRequestedAt">{{ t("knowledge.pageRequestedReason") }}</p>
      <section v-if="answer.page.reviewSections?.length">
        <h3>{{ t("knowledge.citedSourcesNeedChecking") }}</h3>
        <ul>
          <li v-for="section in answer.page.reviewSections" :key="section.heading">{{ section.heading }}</li>
        </ul>
      </section>
    </template>

    <section v-else-if="answer?.kind === 'outstanding'">
      <h3>{{ t("attention.reasons.open", { count: answer.total }) }}</h3>
      <ul>
        <li v-for="entry in answer.items" :key="entry.id">
          {{ entry.text }}
          <RouterLink class="attention-detail__source" :to="sessionRoute(entry.sourceSessionId)">{{
            entry.sourceSessionTitle
          }}</RouterLink>
        </li>
      </ul>
    </section>

    <template v-else-if="answer?.kind === 'synthesis'">
      <p>
        {{
          t("attention.detail.synthesis", {
            from: answer.request.range.from,
            to: answer.request.range.to,
            count: answer.request.sourceSessionIds.length,
          })
        }}
      </p>
      <p v-if="answer.request.failureReason">
        {{ t("attention.detail.failureReason", { reason: answer.request.failureReason }) }}
      </p>
    </template>

    <template v-else-if="answer?.kind === 'backfill'">
      <p>{{ t("attention.detail.backfill", { count: answer.request.sourceSessionIds.length }) }}</p>
      <p v-if="answer.request.failureReason">
        {{ t("attention.detail.failureReason", { reason: answer.request.failureReason }) }}
      </p>
    </template>

    <template v-else-if="answer?.kind === 'metadata'">
      <p>{{ t("attention.detail.metadata", { count: answer.preview.totals.needsBackfill }) }}</p>
      <ul>
        <li>
          {{ t("attention.detail.changedFilesMissing", { count: answer.preview.totals.changedFilesMissing }) }}
        </li>
        <li>{{ t("attention.detail.verificationMissing", { count: answer.preview.totals.verificationMissing }) }}</li>
        <li>{{ t("attention.detail.verificationNotRun", { count: answer.preview.totals.verificationNotRun }) }}</li>
      </ul>
    </template>

    <UiButton variant="link" :to="attentionRoute(item)" :trailing-icon="PhArrowRight">{{ sourceLabel }}</UiButton>
  </div>
</template>

<style scoped>
.attention-detail {
  display: grid;
  justify-items: start;
  gap: var(--space-4);
  width: 100%;
}

.attention-detail section {
  display: grid;
  justify-items: start;
  gap: var(--space-2);
}

.attention-detail h3 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--text-lg);
}

.attention-detail p,
.attention-detail ul {
  margin: 0;
}

.attention-detail ul {
  display: grid;
  gap: var(--space-2);
  padding-left: var(--space-4);
}

.attention-detail__note {
  color: var(--fg-muted);
}

.attention-detail__text {
  white-space: pre-wrap;
}

.attention-detail__source {
  display: block;
  font-size: var(--text-sm);
}
</style>
