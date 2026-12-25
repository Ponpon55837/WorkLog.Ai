<script setup lang="ts">
import { RouterLink } from "vue-router";
import { PhArrowSquareOut, PhInfo, PhLightbulb } from "@phosphor-icons/vue";
import type { KnowledgeCandidate, KnowledgeCandidateOverlap } from "@work-intelligence/core";
import { formatPercent } from "../../utils/format";
import { knowledgeRoute } from "../../utils/knowledge-route";
import { knowledgeCandidateOverlapLabels } from "../../utils/labels";
import { knowledgeKindVisual } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import AgentReviewVerdict from "./AgentReviewVerdict.vue";
import RecordFacts from "./RecordFacts.vue";
import StatusLabel from "./StatusLabel.vue";
import type { RecordFact } from "../../utils/record-facts";
import { t } from "../../i18n";

defineProps<{ candidate: KnowledgeCandidate; facts: readonly RecordFact[]; reviewed?: boolean }>();
const emit = defineEmits<{ source: [sessionId: string] }>();

function overlapLabel(overlap: KnowledgeCandidateOverlap): string {
  return (
    knowledgeCandidateOverlapLabels[`${overlap.relation}:${overlap.type}`] ?? t("labels.overlapDuplicateKnowledge")
  );
}
</script>

<template>
  <div class="pending-candidate">
    <p class="pending-candidate__kicker">
      <PhLightbulb :size="18" aria-hidden="true" />{{ t("knowledge.pendingCandidatesGroup") }}
    </p>
    <h2 class="pending-candidate__title">{{ candidate.title }}</h2>
    <p class="pending-candidate__rationale">
      {{ t("knowledge.rationale", { rationale: candidate.rationale }) }}
    </p>
    <RecordFacts :facts="facts" placement="under" />
    <AgentReviewVerdict
      v-if="reviewed"
      :verdict="candidate.status === 'accepted' ? 'accepted' : 'rejected'"
      :reason="candidate.reviewReason"
      :reviewed-at="candidate.decidedAt"
    />
    <div class="pending-candidate__panel">
      <h3>{{ t("knowledge.candidateWillBeSaved") }}</h3>
      <p class="pending-candidate__body">{{ candidate.body }}</p>
    </div>
    <div
      v-if="!reviewed && candidate.overlaps?.length"
      class="pending-candidate__overlaps"
      role="note"
      data-testid="knowledge-candidate-overlaps"
    >
      <p class="pending-candidate__overlaps-note">
        <PhInfo :size="18" aria-hidden="true" />
        <span>{{ t("knowledge.overlapAdvisory") }}</span>
      </p>
      <ul class="pending-candidate__overlaps-list" :aria-label="t('knowledge.overlapList')">
        <li v-for="overlap in candidate.overlaps" :key="`${overlap.type}:${overlap.id}`">
          <span class="pending-candidate__overlap-relation">{{ overlapLabel(overlap) }}</span>
          <RouterLink
            v-if="overlap.type === 'knowledge' && overlap.title"
            class="pending-candidate__overlap-link"
            :to="knowledgeRoute(candidate.projectId, overlap.id)"
            >{{ overlap.title }}</RouterLink
          >
          <span v-else-if="overlap.title" class="pending-candidate__overlap-title">{{ overlap.title }}</span>
          <span v-else class="pending-candidate__overlap-gone">{{ t("knowledge.overlapRecordGone") }}</span>
          <span class="pending-candidate__overlap-score">{{
            t("knowledge.overlapSimilarity", { score: formatPercent(overlap.score) })
          }}</span>
        </li>
      </ul>
    </div>
    <h3>{{ t("knowledge.candidateScope") }}</h3>
    <div class="pending-candidate__chips">
      <StatusLabel :status="knowledgeKindVisual[candidate.kind]" />
      <code v-for="pattern in candidate.appliesTo" :key="`applies-${pattern}`">{{
        t("knowledge.appliesTo", { pattern })
      }}</code>
      <UiLabel v-for="tag in candidate.tags" :key="`tag-${tag}`">#{{ tag }}</UiLabel>
    </div>
    <template v-if="candidate.sessionId">
      <h3>{{ t("knowledge.candidateOrigin") }}</h3>
      <UiButton
        class="pending-candidate__source"
        size="sm"
        variant="invisible"
        :icon="PhArrowSquareOut"
        @click="emit('source', candidate.sessionId)"
        >{{ candidate.sessionTitle ?? t("common.sourceSession") }}</UiButton
      >
    </template>
  </div>
</template>

<style scoped>
.pending-candidate {
  display: grid;
  justify-items: start;
  gap: var(--space-3);
}

.pending-candidate__kicker {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.pending-candidate h3 {
  margin-top: var(--space-4);
  font-size: var(--text-lg);
  font-weight: 600;
}

.pending-candidate__panel {
  justify-self: stretch;
  padding: var(--space-1) var(--space-6) var(--space-4);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
}

.pending-candidate__source {
  max-width: 100%;
  white-space: normal;
  text-align: start;
}

.pending-candidate__title {
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.pending-candidate__body {
  margin-top: var(--space-2);
  color: var(--fg);
  line-height: 1.8;
  white-space: pre-line;
}

.pending-candidate__rationale {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.pending-candidate__overlaps {
  margin-top: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
  background: var(--bg-canvas);
  font-size: var(--text-sm);
  justify-self: stretch;
}

.pending-candidate__overlaps-note {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  color: var(--fg-muted);
}

.pending-candidate__overlaps-note svg {
  flex: none;
}

.pending-candidate__overlaps-list {
  display: grid;
  gap: var(--space-1);
  margin: var(--space-1) 0 0;
  padding: 0 0 0 calc(16px + var(--space-2));
  list-style: none;
}

.pending-candidate__overlaps-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 var(--space-2);
  min-width: 0;
}

.pending-candidate__overlap-relation,
.pending-candidate__overlap-score,
.pending-candidate__overlap-gone {
  color: var(--fg-muted);
}

.pending-candidate__overlap-link,
.pending-candidate__overlap-title {
  color: var(--fg);
  overflow-wrap: anywhere;
}

.pending-candidate__overlap-link {
  color: var(--accent);
  text-decoration: none;
}

.pending-candidate__overlap-link:hover {
  text-decoration: underline;
}

.pending-candidate__overlap-score {
  font-size: var(--text-sm);
}

.pending-candidate__chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.pending-candidate__chips code {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}
</style>
