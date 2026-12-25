<script setup lang="ts">
import { computed, onBeforeUnmount, watchEffect } from "vue";
import { storeToRefs } from "pinia";
import { PhArrowRight, PhBookOpen, PhCircleHalf, PhClockCounterClockwise, PhXCircle } from "@phosphor-icons/vue";
import type { AttentionItem } from "@work-intelligence/core";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import { useAttentionDetailStore } from "../../stores/attention-detail";
import { attentionRoute } from "../../utils/attention";
import { formatReadableSummary } from "../../utils/format";
import { t } from "../../i18n";

/** The part of a pointer that has to be read from its source; what the pointer itself says is above and already there. */
/** `actions`: the toolbar above offers "still true" and "update content" for this Knowledge. */
const props = defineProps<{ item: AttentionItem; actions?: boolean }>();

const detailStore = useAttentionDetailStore();
const { answer, error } = storeToRefs(detailStore);

const session = computed(() => (answer.value?.kind === "decision" ? answer.value.detail.session : undefined));
const failed = computed(() => session.value?.verification?.status === "failed");
const single = computed(() =>
  answer.value?.kind === "outstanding" && answer.value.total === 1 ? answer.value.items[0] : undefined,
);
const destination = computed(() => {
  switch (props.item.kind) {
    case "synthesis":
      return t("attention.detail.toSynthesis");
    case "backfill":
      return t("attention.detail.toBackfill");
    case "metadata":
      return t("attention.detail.toMetadata");
    case "knowledge_page":
      return t("attention.detail.toPage");
    case "outstanding":
      return answer.value?.kind === "outstanding" && answer.value.total > 1
        ? t("attention.detail.toProjectOutstanding", { count: answer.value.total })
        : "";
    default:
      return "";
  }
});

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
        <h3>{{ t("attention.detail.fromWork") }}</h3>
        <p class="attention-detail__text">{{ formatReadableSummary(session.summary) }}</p>
        <UiButton variant="link" :to="sessionRoute(session.id)">{{
          t("attention.detail.readSession", { title: session.title })
        }}</UiButton>
      </section>
      <section data-testid="attention-gaps">
        <h3>{{ t(failed ? "attention.detail.stillOpen" : "attention.detail.notVerified") }}</h3>
        <p v-if="failed">{{ t("attention.detail.verificationFailed") }}</p>
        <ul v-if="session.verification?.gaps?.length" class="attention-detail__marked">
          <li v-for="(gap, index) in session.verification.gaps" :key="index">
            <component :is="failed ? PhXCircle : PhCircleHalf" weight="fill" :size="16" aria-hidden="true" />{{ gap }}
          </li>
        </ul>
        <p v-else class="attention-detail__note">
          {{ t(session.verification?.gaps ? "attention.detail.noGaps" : "attention.detail.gapsNotStated") }}
        </p>
      </section>
    </template>

    <template v-else-if="answer?.kind === 'knowledge'">
      <div class="attention-detail__compare">
        <section class="attention-detail__panel">
          <h3>{{ t("attention.detail.written") }}</h3>
          <p class="attention-detail__text">{{ answer.knowledge.body }}</p>
        </section>
        <section v-if="answer.later" class="attention-detail__panel" data-testid="attention-later">
          <h3>{{ t("attention.detail.laterWork") }}</h3>
          <p class="attention-detail__text">{{ formatReadableSummary(answer.later.session.summary) }}</p>
          <UiButton variant="link" :to="sessionRoute(answer.later.session.id)">{{
            t("attention.detail.readSession", { title: answer.later.session.title })
          }}</UiButton>
        </section>
      </div>
      <p v-if="answer.knowledge.stalenessUnchecked">{{ t("knowledge.stalenessUncheckedReason") }}</p>
      <p v-if="actions">{{ t("attention.detail.whyChoice") }}</p>
      <section v-if="answer.source" data-testid="attention-related">
        <h3>{{ t("attention.detail.related") }}</h3>
        <div class="attention-detail__tree">
          <div class="attention-detail__root">
            <PhBookOpen :size="16" aria-hidden="true" />{{ answer.knowledge.title }}
          </div>
          <ul>
            <li>
              <RouterLink :to="sessionRoute(answer.source.session.id)">
                <PhClockCounterClockwise :size="16" aria-hidden="true" />
                <span
                  >{{ answer.source.session.title }}<small>{{ t("attention.detail.sourceWork") }}</small></span
                >
              </RouterLink>
            </li>
          </ul>
        </div>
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

    <template v-else-if="answer?.kind === 'outstanding' && single">
      <section v-if="answer.source?.session.verification?.gaps?.length">
        <h3>{{ t("attention.detail.asItStood") }}</h3>
        <ul class="attention-detail__marked">
          <li v-for="(gap, index) in answer.source.session.verification.gaps" :key="index">
            <PhCircleHalf weight="fill" :size="16" aria-hidden="true" />{{ gap }}
          </li>
        </ul>
      </section>
      <section>
        <h3>{{ t("attention.detail.leftBy") }}</h3>
        <p v-if="answer.source" class="attention-detail__text">
          {{ formatReadableSummary(answer.source.session.summary) }}
        </p>
        <UiButton variant="link" :to="sessionRoute(single.sourceSessionId)">{{
          t("attention.detail.readSession", { title: single.sourceSessionTitle })
        }}</UiButton>
      </section>
    </template>

    <section v-else-if="answer?.kind === 'outstanding'">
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

    <!-- A decision, a piece of knowledge and a single open item are settled here; the rest name where to go. -->
    <UiButton v-if="destination" variant="link" :to="attentionRoute(item)" :trailing-icon="PhArrowRight">{{
      destination
    }}</UiButton>
  </div>
</template>

<style scoped>
.attention-detail {
  display: grid;
  justify-items: start;
  gap: var(--space-8);
  width: 100%;
  margin-top: var(--space-4);
  font-size: var(--text-lg);
  line-height: 1.75;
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
  font-weight: 600;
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

.attention-detail ul.attention-detail__marked {
  padding-left: 0;
  list-style: none;
}

.attention-detail__marked li {
  display: flex;
  gap: var(--space-3);
}

.attention-detail__marked svg {
  flex: none;
  margin-top: 3px;
  color: var(--attention);
}

.attention-detail__compare {
  display: grid;
  gap: var(--space-3);
  width: 100%;
}

.attention-detail section.attention-detail__panel {
  width: 100%;
  padding: var(--space-4) var(--space-6);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
  overflow-wrap: anywhere;
}

/* The panels are captions over the two texts, not headings of the page. */
.attention-detail__panel h3 {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}

.attention-detail__root {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 40px;
  color: var(--fg-muted);
}

/* One elbow from the root down to each thing it came from. */
.attention-detail .attention-detail__tree ul {
  margin-left: var(--space-4);
  padding-left: 0;
  list-style: none;
}

.attention-detail__tree li {
  position: relative;
  padding-left: var(--space-6);
}

.attention-detail__tree li::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: var(--space-4);
  height: 14px;
  border: solid var(--border);
  border-width: 0 0 1px 1px;
  border-bottom-left-radius: var(--radius);
}

.attention-detail__tree a {
  display: flex;
  gap: var(--space-2);
  color: var(--fg);
}

.attention-detail__tree a svg {
  flex: none;
  margin-top: 6px;
  color: var(--fg-muted);
}

.attention-detail__tree small {
  display: block;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

@container workbench-reader (max-width: 520px) {
  .attention-detail section.attention-detail__panel {
    padding: var(--space-4);
  }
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
