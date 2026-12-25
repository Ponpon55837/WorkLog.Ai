<script setup lang="ts">
import { computed, useSlots } from "vue";
import { PhCheck, PhX } from "@phosphor-icons/vue";
import { PhCircleHalfFill } from "../ui/filledIcons";
import type { NextStepStatus, WorkSummarySections } from "@work-intelligence/core";
import { workSummarySectionLabels } from "../../utils/labels";
import VirtualList from "../VirtualList.vue";
import NextStepStatusLabel from "./NextStepStatusLabel.vue";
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

/** Only sections with something in them. */
const sections = computed(() =>
  workSummarySectionLabels.map((section) => {
    const items = props.summary?.[section.key] ?? [];
    const checks = section.key === "verification";
    const extra =
      (checks && (Boolean(props.verification) || props.gaps.length > 0)) ||
      (section.key === "decisions" && Boolean(slots.decisions));
    return { ...section, items, checks, shown: items.length > 0 || extra };
  }),
);

function statusOf(section: keyof WorkSummarySections, index: number): NextStepStatus | undefined {
  return section === "nextSteps" ? props.nextStepStatuses?.[index] : undefined;
}
</script>

<template>
  <div class="work-summary" data-testid="session-work-summary">
    <p v-if="!summary" class="work-summary__legacy">{{ t("session.thisSessionHasNoFive") }}</p>
    <template v-for="section in sections" :key="section.key">
      <section v-if="section.shown" class="work-summary__section">
        <h3>{{ section.label }}</h3>
        <slot v-if="section.key === 'decisions' && $slots.decisions" name="decisions" />
        <template v-else>
          <h4 v-if="section.checks && (section.items.length || verification)">{{ t("session.checked") }}</h4>
          <p v-if="section.checks && verification" class="work-summary__note">{{ verification }}</p>
          <VirtualList
            v-if="section.items.length > 4"
            :items="section.items"
            :enabled="true"
            :estimate-item-height="56"
            max-height="min(24vh, 240px)"
            :label="t('session.list', { label: section.label })"
          >
            <template #default="{ item, index }">
              <p :class="['work-summary__item', { 'is-check': section.checks }]">
                <component
                  :is="failed ? PhX : PhCheck"
                  v-if="section.checks"
                  :size="14"
                  :class="['work-summary__mark', { 'is-failed': failed }]"
                  aria-hidden="true"
                />{{ item }}
                <NextStepStatusLabel v-if="statusOf(section.key, index)" :status="statusOf(section.key, index)!" />
              </p>
            </template>
          </VirtualList>
          <ul v-else-if="section.items.length" :class="{ 'work-summary__marked': section.checks }">
            <li v-for="(item, index) in section.items" :key="index">
              <component
                :is="failed ? PhX : PhCheck"
                v-if="section.checks"
                :size="14"
                :class="['work-summary__mark', { 'is-failed': failed }]"
                aria-hidden="true"
              />{{ item }}
              <NextStepStatusLabel v-if="statusOf(section.key, index)" :status="statusOf(section.key, index)!" />
            </li>
          </ul>
        </template>
        <div v-if="section.checks && gaps.length" class="work-summary__gaps" data-testid="verification-gaps">
          <h4>{{ failed ? t("session.stillUnsolved") : t("session.verificationGapsAtFinish") }}</h4>
          <ul class="work-summary__marked">
            <li v-for="(gap, index) in gaps" :key="index">
              <PhCircleHalfFill :size="14" class="work-summary__mark is-gap" aria-hidden="true" />{{ gap }}
            </li>
          </ul>
          <p v-if="gapsNote" class="work-summary__gaps-note">{{ gapsNote }}</p>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.work-summary {
  display: grid;
  gap: var(--space-4);
}

.work-summary__legacy {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.work-summary__section h3 {
  margin-bottom: var(--space-2);
  color: var(--fg);
  font-size: var(--text-lg);
  font-weight: 600;
}

.work-summary__note {
  margin: 0 0 var(--space-2);
  line-height: 1.6;
}

.work-summary__section ul {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding-left: 20px;
  line-height: 1.6;
}

.work-summary__item {
  margin: 0;
  padding: 2px 0 2px 20px;
  line-height: 1.6;
}

.work-summary__section h4 {
  margin: 0 0 var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-md);
  font-weight: 500;
}

.work-summary__section ul.work-summary__marked {
  padding-left: 0;
  list-style: none;
}

.work-summary__marked li,
.work-summary__item.is-check {
  position: relative;
  padding-left: 22px;
}

.work-summary__mark {
  position: absolute;
  top: 0.35em;
  left: 0;
}

.work-summary__mark.is-gap {
  color: var(--attention);
}

.work-summary__mark.is-failed {
  color: var(--danger);
}

.work-summary__gaps {
  margin-top: var(--space-4);
}

.work-summary__gaps-note {
  margin: var(--space-2) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.work-summary__section li::marker {
  color: var(--fg-muted);
}
</style>
