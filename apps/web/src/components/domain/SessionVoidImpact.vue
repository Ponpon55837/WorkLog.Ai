<script setup lang="ts">
import { computed } from "vue";
import type { SessionVoidImpactResult, VoidImpactReport } from "@work-intelligence/core";
import { formatDateRangeText } from "../../utils/format";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { t } from "../../i18n";

/** What cites the Session about to be voided. It only informs: no state here blocks the void. */
const props = defineProps<{
  impact?: Extract<SessionVoidImpactResult, { outcome: "session_void_impact" }>;
  failed: boolean;
}>();

const emit = defineEmits<{ navigate: [] }>();

const partial = computed(() => props.impact?.reports.completeness.state === "partial");
const uncited = computed(() => !partial.value && props.impact?.pages.total === 0 && props.impact.reports.count === 0);
const listed = computed(() => (props.impact?.pages.items.length ?? 0) + (props.impact?.reports.items.length ?? 0));
const truncated = computed(() => {
  const impact = props.impact;
  return Boolean(
    impact && (impact.pages.items.length < impact.pages.total || impact.reports.items.length < impact.reports.count),
  );
});

function reportLocation(report: VoidImpactReport) {
  const range =
    report.period === "custom" ? { from: report.rangeFrom, to: report.rangeTo } : { date: report.rangeFrom };
  return {
    name: "reports",
    // Named, or a narrow screen shows the chapter list instead of the report.
    params: { tab: "overview" },
    query: {
      period: report.period,
      ...range,
      ...(report.projectId ? { project: report.projectId } : {}),
      report: report.id,
    },
  };
}
</script>

<template>
  <div class="void-impact" data-testid="void-impact">
    <p v-if="failed" class="void-impact__line">{{ t("session.voidImpactFailed") }}</p>
    <UiSkeleton v-else-if="!impact" variant="text" :count="1" :label="t('session.voidImpactLoading')" />
    <p v-else-if="uncited" class="void-impact__line">{{ t("session.voidImpactNone") }}</p>
    <template v-else>
      <p class="void-impact__line">
        {{
          t(partial ? "session.voidImpactSummaryAtLeast" : "session.voidImpactSummary", {
            pages: impact.pages.total,
            reports: impact.reports.count,
          })
        }}
      </p>
      <UiDisclosure v-if="listed > 0" :title="t('session.voidImpactShowList')">
        <ul class="void-impact__list">
          <li v-for="page in impact.pages.items" :key="page.id">
            <RouterLink
              :to="{ name: 'knowledge', params: { tab: 'pages' }, query: { knowledgePage: page.id } }"
              @click="emit('navigate')"
              >{{ page.title }}</RouterLink
            >
            <span class="void-impact__meta">{{ page.sections.join(t("common.listSeparator")) }}</span>
          </li>
          <li v-for="report in impact.reports.items" :key="report.id">
            <RouterLink :to="reportLocation(report)" @click="emit('navigate')">{{ report.title }}</RouterLink>
            <span class="void-impact__meta">{{
              formatDateRangeText({ from: report.rangeFrom, to: report.rangeTo })
            }}</span>
          </li>
        </ul>
        <p v-if="truncated" class="void-impact__meta">{{ t("session.voidImpactTruncated") }}</p>
      </UiDisclosure>
    </template>
  </div>
</template>

<style scoped>
.void-impact__line {
  margin: 0 0 var(--space-2);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.void-impact__list {
  display: grid;
  gap: var(--space-2);
  max-height: 200px;
  margin: 0;
  padding: var(--space-2) var(--space-3);
  overflow-y: auto;
  list-style: none;
  font-size: var(--text-sm);
}

.void-impact__list li {
  display: grid;
  overflow-wrap: anywhere;
}

.void-impact__meta {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
