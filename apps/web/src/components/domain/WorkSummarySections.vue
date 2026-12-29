<script setup lang="ts">
import { computed, useSlots } from "vue";
import { PhCheck, PhCheckSquare, PhSquare, PhWarning } from "@phosphor-icons/vue";
import { PhCircleHalfFill, PhDotOutlineFill, PhXCircleFill } from "../ui/filledIcons";
import type { NextStepStatus, WorkSummarySections } from "@work-intelligence/core";
import { workSummarySectionLabels } from "../../utils/labels";
import { verificationNote } from "../../utils/verification-note";
import VirtualList from "../VirtualList.vue";
import WorkPoint from "./WorkPoint.vue";
import { t } from "../../i18n";

/** `verification` is the one-line account of the checks, `gaps` what was not checked. */
const props = defineProps<{
  summary?: WorkSummarySections;
  nextStepStatuses?: NextStepStatus[];
  verification?: string;
  gaps: string[];
  gapsNote?: string;
  failed?: boolean;
}>();

const slots = useSlots();

const note = computed(() => verificationNote(props.verification, props.summary?.verification ?? []));

/** Only sections with something in them. */
const sections = computed(() =>
  workSummarySectionLabels.map((section) => {
    const items = props.summary?.[section.key] ?? [];
    const checks = section.key === "verification";
    const extra =
      (checks && (Boolean(note.value) || props.gaps.length > 0)) ||
      (section.key === "decisions" && Boolean(slots.decisions));
    return { ...section, items, checks, shown: items.length > 0 || extra };
  }),
);

function statusOf(section: keyof WorkSummarySections, index: number): NextStepStatus | undefined {
  return section === "nextSteps" ? props.nextStepStatuses?.[index] : undefined;
}

function markOf(section: keyof WorkSummarySections, index: number) {
  if (section === "verification") return props.failed ? PhXCircleFill : PhCheck;
  if (section === "nextSteps") return statusOf(section, index) === "completed" ? PhCheckSquare : PhSquare;
  return PhDotOutlineFill;
}
</script>

<template>
  <div data-testid="session-work-summary">
    <p v-if="!summary" class="reader-caution">
      <PhWarning :size="18" aria-hidden="true" />{{ t("session.thisSessionHasNoFive") }}
    </p>
    <template v-for="section in sections" :key="section.key">
      <section v-if="section.shown" class="reader-section">
        <h3>{{ section.label }}</h3>
        <slot v-if="section.key === 'decisions' && $slots.decisions" name="decisions" />
        <template v-else>
          <h4 v-if="section.checks && (section.items.length || note)">{{ t("session.checked") }}</h4>
          <p v-if="section.checks && note" class="reader-text work-summary__note">{{ note }}</p>
          <VirtualList
            v-if="section.items.length > 4"
            :items="section.items"
            :enabled="true"
            :estimate-item-height="29"
            max-height="min(24vh, 240px)"
            :label="t('session.list', { label: section.label })"
          >
            <template #default="{ item, index }">
              <WorkPoint
                :icon="markOf(section.key, index)"
                :tone="section.checks && failed ? 'danger' : undefined"
                :status="statusOf(section.key, index)"
                >{{ item }}</WorkPoint
              >
            </template>
          </VirtualList>
          <ul v-else-if="section.items.length" class="reader-points">
            <li v-for="(item, index) in section.items" :key="index">
              <WorkPoint
                :icon="markOf(section.key, index)"
                :tone="section.checks && failed ? 'danger' : undefined"
                :status="statusOf(section.key, index)"
                >{{ item }}</WorkPoint
              >
            </li>
          </ul>
        </template>
        <div v-if="section.checks && gaps.length" class="work-summary__gaps" data-testid="verification-gaps">
          <h4 :title="gapsNote">{{ failed ? t("session.stillUnsolved") : t("session.verificationGapsAtFinish") }}</h4>
          <ul class="reader-points">
            <li v-for="(gap, index) in gaps" :key="index">
              <WorkPoint :icon="PhCircleHalfFill" tone="attention">{{ gap }}</WorkPoint>
            </li>
          </ul>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.work-summary__note {
  margin: 0;
}

.work-summary__gaps {
  margin-top: var(--space-4);
}

h3 + .work-summary__gaps {
  margin-top: 0;
}
</style>
