<script setup lang="ts">
import { computed } from "vue";
import { PhCheckSquare, PhMinusSquare, PhSquare } from "@phosphor-icons/vue";
import type { DecisionFollowUpState, ListedSessionDecision, NextStepStatus } from "@work-intelligence/core";
import { useProjectsStore } from "../../stores/projects";
import { decisionStanding } from "../../utils/decision-follow-up";
import { formatDayTime, formatShortDate } from "../../utils/format";
import { ownEntry } from "../../utils/own-entry";
import UiButton from "../ui/UiButton.vue";
import type { IconComponent } from "../ui/types";
import DecisionFollowUp from "./DecisionFollowUp.vue";
import ListReader from "./ListReader.vue";
import WorkPoint from "./WorkPoint.vue";
import { t } from "../../i18n";

type PartPoint = { icon: IconComponent; status: NextStepStatus };

/** The decision chosen in the list, with the open items that are part of it. */
const props = defineProps<{
  decision: ListedSessionDecision;
  /** Place among all matching decisions, from 0; the total is unset while it is being counted. */
  position: { index: number; total?: number; hasNext: boolean };
}>();
const emit = defineEmits<{ step: [offset: 1 | -1]; back: []; openSession: [sessionId: string] }>();

const projectsStore = useProjectsStore();

const standing = computed(() => decisionStanding(props.decision));
const decidedAt = computed(() => props.decision.sessionCompletedAt ?? "");
/** A part nobody wrote down has no words to list; the sentence above says so. */
const parts = computed(() =>
  (props.decision.followUp?.parts ?? []).flatMap(({ text, itemId, state, reason }) =>
    text ? [{ id: itemId ?? text, text, ...pointOf(state, reason) }] : [],
  ),
);

/** What replaced an item is told above, so the item itself reads as no longer needed. */
function pointOf(state: DecisionFollowUpState, reason: string | undefined): PartPoint {
  const closed: PartPoint = { icon: PhMinusSquare, status: { status: "not_needed" } };
  if (reason === "replaced" || reason === "dropped") return closed;
  const points: Record<string, PartPoint> = {
    open: { icon: PhSquare, status: { status: "pending" } },
    done: { icon: PhCheckSquare, status: { status: "completed" } },
    not_needed: closed,
  };
  const unknown: PartPoint = { icon: PhMinusSquare, status: { status: "unknown" } };
  return ownEntry(points, state, unknown);
}
</script>

<template>
  <ListReader
    data-testid="user-decision-reader"
    :record-id="decision.id"
    :position="position"
    :previous-label="t('followUp.previous')"
    :next-label="t('followUp.next')"
    @step="emit('step', $event)"
    @back="emit('back')"
  >
    <DecisionFollowUp v-if="standing" :standing="standing" />
    <h2 class="reader-title list-reader__title">{{ decision.text }}</h2>
    <p class="list-reader__muted">
      {{ projectsStore.displayName(decision.projectId, decision.projectName) }} ·
      <time :datetime="decidedAt" :title="formatDayTime(decidedAt)">{{
        t("followUp.decidedOn", { date: formatShortDate(decidedAt) })
      }}</time>
    </p>
    <template v-if="parts.length > 0">
      <h3 class="list-reader__heading">{{ t("followUp.parts") }}</h3>
      <ul class="reader-points">
        <li v-for="part in parts" :key="part.id">
          <WorkPoint :icon="part.icon" :status="part.status">{{ part.text }}</WorkPoint>
        </li>
      </ul>
    </template>
    <h3 class="list-reader__heading">{{ t("followUp.recordedIn") }}</h3>
    <UiButton variant="link" class="list-reader__source" @click="emit('openSession', decision.sessionId)">{{
      t("outstanding.readWholeSession", { title: decision.sessionTitle ?? "" })
    }}</UiButton>
  </ListReader>
</template>
