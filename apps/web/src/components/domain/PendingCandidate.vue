<script setup lang="ts">
import { RouterLink } from "vue-router";
import { PhArrowSquareOut, PhInfo } from "@phosphor-icons/vue";
import type { KnowledgeCandidate, KnowledgeCandidateOverlap } from "@work-intelligence/core";
import { formatPercent, formatRelative } from "../../utils/format";
import { knowledgeRoute } from "../../utils/knowledge-route";
import { knowledgeCandidateOverlapLabels } from "../../utils/labels";
import { knowledgeKindVisual } from "../../utils/status";
import UiButton from "../ui/UiButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import AgentReviewVerdict from "./AgentReviewVerdict.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

defineProps<{ candidate: KnowledgeCandidate; reviewed?: boolean }>();
const emit = defineEmits<{ source: [sessionId: string] }>();

function overlapLabel(overlap: KnowledgeCandidateOverlap): string {
  return (
    knowledgeCandidateOverlapLabels[`${overlap.relation}:${overlap.type}`] ?? t("labels.overlapDuplicateKnowledge")
  );
}
</script>

<template>
  <div class="pending-candidate">
    <div><StatusLabel :status="knowledgeKindVisual[candidate.kind]" /></div>
    <h2 class="pending-candidate__title">{{ candidate.title }}</h2>
    <p class="pending-candidate__meta">
      <span v-if="candidate.projectName">{{ candidate.projectName }} · </span>
      <span>{{ t("knowledge.proposed", { value: formatRelative(candidate.createdAt) }) }}</span>
    </p>
    <p class="pending-candidate__body">{{ candidate.body }}</p>
    <p class="pending-candidate__rationale">
      {{ t("knowledge.rationale", { rationale: candidate.rationale }) }}
    </p>
    <AgentReviewVerdict
      v-if="reviewed"
      :verdict="candidate.status === 'accepted' ? 'accepted' : 'rejected'"
      :reason="candidate.reviewReason"
      :reviewed-at="candidate.decidedAt"
    />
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
    <div class="pending-candidate__chips">
      <UiButton
        v-if="candidate.sessionId"
        size="sm"
        variant="invisible"
        :icon="PhArrowSquareOut"
        @click="emit('source', candidate.sessionId)"
        >{{ candidate.sessionTitle ?? t("common.sourceSession") }}</UiButton
      >
      <UiLabel v-for="tag in candidate.tags" :key="`tag-${tag}`">#{{ tag }}</UiLabel>
      <code v-for="pattern in candidate.appliesTo" :key="`applies-${pattern}`">{{
        t("knowledge.appliesTo", { pattern })
      }}</code>
    </div>
  </div>
</template>

<style scoped>
.pending-candidate__title {
  margin-top: var(--space-2);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.pending-candidate__meta {
  margin: var(--space-1) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.pending-candidate__body {
  margin-top: var(--space-2);
  color: var(--fg);
  font-size: var(--text-sm);
  line-height: 1.6;
  white-space: pre-line;
}

.pending-candidate__rationale {
  margin-top: var(--space-1);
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
  margin-top: var(--space-2);
}

.pending-candidate__chips code {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}
</style>
