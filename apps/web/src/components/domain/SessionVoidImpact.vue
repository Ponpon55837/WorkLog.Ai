<script setup lang="ts">
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import type { SessionVoidImpactResult, VoidImpactReport } from "@work-intelligence/core";
import { formatDateRangeText } from "../../utils/format";
import { knowledgePageTitle } from "../../utils/knowledge-page-words";
import { knowledgeRoute } from "../../utils/knowledge-route";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { t } from "../../i18n";

/** What cites the Session about to be voided and what came from it. It only informs: no state here blocks the void. */
const props = defineProps<{
  impact?: Extract<SessionVoidImpactResult, { outcome: "session_void_impact" }>;
  failed: boolean;
}>();

const emit = defineEmits<{ navigate: [to: RouteLocationRaw] }>();

/** Each list as the read cut it, and how many there are. */
const lists = computed(() => {
  const { pages, reports, knowledge } = props.impact ?? {};
  return [
    { shown: pages?.items.length ?? 0, total: pages?.total ?? 0 },
    { shown: reports?.items.length ?? 0, total: reports?.count ?? 0 },
    { shown: knowledge?.items.length ?? 0, total: knowledge?.total ?? 0 },
  ];
});
const cited = computed(() => lists.value.slice(0, 2).some(({ total }) => total > 0));
const listed = computed(() => lists.value.some(({ shown }) => shown > 0));
const truncated = computed(() => lists.value.some(({ shown, total }) => shown < total));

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

function pageLocation(pageId: string) {
  return { name: "knowledge", params: { tab: "pages" }, query: { knowledgePage: pageId } };
}

/** A plain click is the dialog's to answer, which may hold an unsaved reason; one for a new tab leaves nothing. */
function open(event: MouseEvent, to: RouteLocationRaw): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  emit("navigate", to);
}
</script>

<template>
  <div class="void-impact" data-testid="void-impact">
    <p v-if="failed" class="void-impact__line">{{ t("session.voidImpactFailed") }}</p>
    <UiSkeleton v-else-if="!impact" variant="text" :count="1" :label="t('session.voidImpactLoading')" />
    <p
      v-else-if="!cited && !impact.unreadable && impact.knowledge.total === 0 && impact.candidates === 0"
      class="void-impact__line"
    >
      {{ t("session.voidImpactNone") }}
    </p>
    <template v-else>
      <p v-if="cited" class="void-impact__line">
        {{
          t("session.voidImpactSummary", {
            pages: impact.pages.total,
            reports: impact.reports.count,
          })
        }}
      </p>
      <p v-if="impact.unreadable" class="void-impact__line">
        {{ t("session.voidImpactUnreadable", impact.unreadable) }}
      </p>
      <p v-if="impact.knowledge.total > 0" class="void-impact__line">
        {{ t("session.voidImpactKnowledge", { count: impact.knowledge.total }) }}
      </p>
      <p v-if="impact.candidates > 0" class="void-impact__line">
        {{ t("session.voidImpactCandidates", { count: impact.candidates }) }}
      </p>
      <UiDisclosure v-if="listed" :title="t('session.voidImpactShowList')">
        <ul class="void-impact__list">
          <li v-for="page in impact.pages.items" :key="page.id">
            <RouterLink :to="pageLocation(page.id)" @click.capture="open($event, pageLocation(page.id))">{{
              knowledgePageTitle(page.title, page.slug)
            }}</RouterLink>
            <span class="void-impact__meta">{{ page.sections.join(t("common.listSeparator")) }}</span>
          </li>
          <li v-for="report in impact.reports.items" :key="report.id">
            <RouterLink :to="reportLocation(report)" @click.capture="open($event, reportLocation(report))">{{
              report.title
            }}</RouterLink>
            <span class="void-impact__meta">{{
              formatDateRangeText({ from: report.rangeFrom, to: report.rangeTo })
            }}</span>
          </li>
          <li v-for="item in impact.knowledge.items" :key="item.id">
            <RouterLink
              :to="knowledgeRoute(undefined, item.id)"
              @click.capture="open($event, knowledgeRoute(undefined, item.id))"
              >{{ item.title }}</RouterLink
            >
            <span v-if="item.replaced" class="void-impact__meta">{{
              t("session.voidImpactReplaced", { title: item.replaced.title })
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
