<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { PhProhibit, PhArrowCounterClockwise } from "@phosphor-icons/vue";
import type { EvidenceRecord, SessionDetail, SessionDiagramRecord } from "@work-intelligence/core";
import type { VoidTarget } from "../../composables/useRecordVoid";
import { commitUrl } from "../../utils/code-links";
import { evidenceFocusState } from "../../utils/evidence-focus";
import { formatDate, formatRelative } from "../../utils/format";
import { sessionGitSource } from "../../utils/session-git";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import VirtualList from "../VirtualList.vue";
import SessionDiagram from "./SessionDiagram.vue";
import { router } from "../../router";
import { useSessionsStore } from "../../stores/sessions";
import { t } from "../../i18n";

const props = defineProps<{ detail: SessionDetail }>();
const emit = defineEmits<{
  voidRecord: [target: VoidTarget];
  restoreRecord: [target: VoidTarget];
}>();

const route = useRoute();
const sessionsStore = useSessionsStore();
const { evidenceFocus } = storeToRefs(sessionsStore);
const sections = ref<HTMLElement | null>(null);
// The Session whose diagram an address named: its section stays open after the reader closes.
const linkedDiagramSession = ref("");
const evidenceList = ref<{ scrollToIndex(index: number): Promise<void> } | null>(null);
const session = computed(() => props.detail.session);
const hasGit = computed(() => Boolean(session.value.commitSha || session.value.gitBranch || session.value.checkout));
const commitLink = computed(() =>
  props.detail.project.status === "tracked"
    ? commitUrl(props.detail.project.repositoryUrl, session.value.commitSha)
    : undefined,
);
const voidedEvidenceCount = computed(() => props.detail.evidence.filter((item) => item.voided).length);
const focusedEvidence = computed(() => evidenceFocusState(props.detail.evidence, evidenceFocus.value?.evidenceId));
const liveDecisions = computed(() => props.detail.decisions.filter((item) => !item.retiredAt));
const retiredDecisions = computed(() => props.detail.decisions.filter((item) => item.retiredAt));

function openDiagram(id: string): void {
  void router.replace({ query: { ...route.query, session: session.value.id, diagram: id } });
}

function diagramTarget(item: SessionDiagramRecord): VoidTarget {
  return { type: "diagram", id: item.id, sessionId: item.sessionId, title: item.title };
}

function evidenceTarget(item: EvidenceRecord): VoidTarget {
  return { type: "evidence", id: item.id, sessionId: item.sessionId, title: `${item.kind} · ${item.reference}` };
}

/** Brings the attachment a report selected into view and moves focus to it, once its section has opened. */
async function showFocusedEvidence(): Promise<void> {
  const focus = focusedEvidence.value;
  if (focus.state !== "shown" && focus.state !== "voided") return;
  await nextTick();
  await evidenceList.value?.scrollToIndex(focus.index);
  const element = [...(sections.value?.querySelectorAll<HTMLElement>("[data-evidence-id]") ?? [])].find(
    (candidate) => candidate.dataset.evidenceId === focus.item.id,
  );
  element?.scrollIntoView?.({ block: "nearest" });
  element?.focus({ preventScroll: true });
}

function decisionOriginLabel(origin: string): string {
  if (origin === "user_requested") return t("session.requestedByYou");
  if (origin === "agent_autonomous") return t("session.agentSOwnChoice");
  return t("session.sourceNotMarked");
}

function evidenceKindLabel(kind: string): string {
  const labels: Record<string, string> = {
    test: t("session.kindTest"),
    screenshot: t("session.kindScreenshot"),
    command: t("session.kindCommand"),
  };
  return labels[kind] ?? kind;
}

watch(() => [evidenceFocus.value?.request, props.detail.session.id], showFocusedEvidence);
watch(
  () => route.query.diagram,
  (diagram) => {
    if (diagram) linkedDiagramSession.value = session.value.id;
  },
  { immediate: true },
);

onMounted(showFocusedEvidence);
</script>

<template>
  <div ref="sections">
    <UiFlash
      v-if="focusedEvidence.state === 'missing'"
      class="session-panel__evidence-flash"
      tone="attention"
      data-testid="session-evidence-missing"
      >{{ t("session.selectedEvidenceMissing") }}</UiFlash
    >
    <UiFlash
      v-else-if="focusedEvidence.state === 'voided'"
      class="session-panel__evidence-flash"
      tone="attention"
      data-testid="session-evidence-voided"
      >{{ t("session.selectedEvidenceVoided", { reason: focusedEvidence.reason }) }}</UiFlash
    >
    <UiDisclosure
      flat
      heading
      v-if="detail.diagrams.length"
      :title="t('common.diagram')"
      :count="detail.diagrams.length"
      :open="linkedDiagramSession === session.id"
    >
      <div class="session-panel__diagrams">
        <div
          v-for="item in detail.diagrams"
          :key="item.id"
          :class="['session-panel__item', { 'is-voided': item.voided }]"
        >
          <div class="session-panel__item-head">
            <UiLabel v-if="item.voided" tone="danger" :icon="PhProhibit">{{ t("session.voidedLabel") }}</UiLabel><time
              :title="formatDate(item.createdAt)"
              >{{ formatRelative(item.createdAt) }}</time
            >
            <UiIconButton
              v-if="item.voided"
              class="session-panel__item-action"
              :icon="PhArrowCounterClockwise"
              :label="t('session.restoreDiagram')"
              size="sm"
              @click="emit('restoreRecord', diagramTarget(item))"
            />
            <UiIconButton
              v-else
              class="session-panel__item-action"
              :icon="PhProhibit"
              :label="t('session.voidDiagram')"
              size="sm"
              @click="emit('voidRecord', diagramTarget(item))"
            />
          </div>
          <template v-if="item.voided">
            <p class="session-panel__void-reason">
              {{ t("session.reason", { title: item.title, reason: item.voided.reason }) }}
            </p>
          </template>
          <SessionDiagram
            v-else
            :diagram="item"
            :project-root="detail.project.status === 'tracked' ? detail.project.rootPath : undefined"
            @expand="openDiagram(item.id)"
          />
        </div>
      </div>
    </UiDisclosure>
    <UiDisclosure
      flat
      heading
      v-if="detail.evidence.length"
      :key="evidenceFocus?.request ?? 0"
      :open="focusedEvidence.state === 'shown' || focusedEvidence.state === 'voided'"
      :title="t('session.sectionEvidence')"
      :count="detail.evidence.length"
      :hint="voidedEvidenceCount ? t('session.markedAsWrong', { voidedEvidenceCount }) : undefined"
    >
      <VirtualList
        ref="evidenceList"
        :list-id="session.id"
        :items="detail.evidence"
        :item-key="(item) => item.id"
        :enabled="detail.evidence.length > 3"
        :estimate-item-height="112"
        max-height="min(38vh, 360px)"
        :label="t('session.sessionEvidenceList')"
      >
        <template #default="{ item }">
          <div
            :class="[
              'session-panel__item',
              { 'is-voided': item.voided, 'is-focused': evidenceFocus?.evidenceId === item.id },
            ]"
            :data-evidence-id="item.id"
            :aria-current="evidenceFocus?.evidenceId === item.id ? 'true' : undefined"
            :tabindex="evidenceFocus?.evidenceId === item.id ? -1 : undefined"
            data-testid="session-evidence"
          >
            <div class="session-panel__evidence">
              <div>
                <p v-if="item.summary">{{ item.summary }}</p>
                <p class="session-panel__reference" :title="formatDate(item.capturedAt)">
                  {{ evidenceKindLabel(item.kind) }} · <code>{{ item.reference }}</code>
                </p>
              </div>
              <UiLabel v-if="item.voided" tone="danger" :icon="PhProhibit">{{
                t("session.markedAsWrongLabel")
              }}</UiLabel>
              <UiButton
                v-if="item.voided"
                size="sm"
                variant="link"
                @click="emit('restoreRecord', evidenceTarget(item))"
                >{{ t("session.restore") }}</UiButton
              >
              <UiButton v-else size="sm" variant="link" @click="emit('voidRecord', evidenceTarget(item))">{{
                t("session.markWrongShort")
              }}</UiButton>
            </div>
            <p v-if="item.voided" class="session-panel__void-reason">
              {{ t("session.reasonValue", { reason: item.voided.reason }) }}
            </p>
          </div>
        </template>
      </VirtualList>
    </UiDisclosure>
    <UiDisclosure flat heading v-if="hasGit" :title="t('session.sectionGit')">
      <dl class="session-panel__meta session-panel__meta--inset">
        <template v-if="session.gitBranch"
          ><dt>Branch</dt>
          <dd class="mono">{{ session.gitBranch }}</dd></template
        >
        <template v-if="session.commitSha"
          ><dt>Commit</dt>
          <dd class="mono">
            <a
              v-if="commitLink"
              :href="commitLink"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="commit-link"
              >{{ session.commitSha.slice(0, 12) }}</a><template v-else>{{ session.commitSha.slice(0, 12) }}</template>
          </dd></template
        >
        <dt>{{ t("session.gitProvenance") }}</dt>
        <dd data-testid="session-git-source">{{ sessionGitSource(session) }}</dd>
      </dl>
    </UiDisclosure>
    <UiDisclosure
      flat
      heading
      v-if="liveDecisions.length || retiredDecisions.length"
      :title="t('session.decisionsAndSources')"
      :count="liveDecisions.length + retiredDecisions.length"
    >
      <ul v-if="liveDecisions.length" class="session-panel__origins">
        <li v-for="item in liveDecisions" :key="item.id">
          {{ item.text }}<small>{{ decisionOriginLabel(item.origin) }}</small>
        </li>
      </ul>
      <div v-if="retiredDecisions.length" data-testid="session-retired-decisions">
        <h4 class="session-panel__subhead">{{ t("session.retiredDecisions") }}</h4>
        <p class="session-panel__note">{{ t("session.retiredDecisionsHint") }}</p>
        <VirtualList
          :list-id="session.id"
          :items="retiredDecisions"
          :enabled="retiredDecisions.length > 4"
          :estimate-item-height="96"
          max-height="min(38vh, 360px)"
          :label="t('session.retiredDecisionsList')"
        >
          <template #default="{ item }">
            <div class="session-panel__item" data-testid="session-retired-decision">
              <div class="session-panel__item-head">
                <span>{{ decisionOriginLabel(item.origin) }}</span>
              </div>
              <p>{{ item.text }}</p>
            </div>
          </template>
        </VirtualList>
      </div>
    </UiDisclosure>
  </div>
</template>

<style scoped>
.session-panel__diagrams {
  display: grid;
  gap: var(--space-3);
}

.session-panel__meta {
  display: grid;
  grid-template-columns: 110px minmax(0, 1fr);
  gap: var(--space-2) var(--space-4);
  margin: 0;
  font-size: var(--text-sm);
}

.session-panel__meta--inset {
  padding: var(--space-3);
}

.session-panel__meta dt {
  color: var(--fg-muted);
}

.session-panel__meta dd {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.session-panel__item {
  display: grid;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--border-muted);
  font-size: var(--text-sm);
}

.session-panel__item:first-child {
  border-top: 0;
}

/* The attachment a report selected: an accent bar on its leading edge, like a selected row. */
.session-panel__item.is-focused {
  box-shadow: inset 2px 0 0 var(--accent);
  background: var(--accent-soft);
}

.session-panel__item.is-focused:focus:not(:focus-visible) {
  outline: none;
}

.session-panel__evidence-flash {
  margin-bottom: var(--space-3);
}

.session-panel__evidence {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.session-panel__evidence > div {
  flex: 1;
  min-width: 0;
}

.session-panel__reference {
  color: var(--fg-muted);
  overflow-wrap: anywhere;
}

.session-panel__origins {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
}

.session-panel__origins small {
  display: block;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.session-panel__item-head {
  font-variant-numeric: tabular-nums;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.session-panel__item-action {
  margin-left: auto;
}

.session-panel__item.is-voided code,
.session-panel__item.is-voided p:not(.session-panel__void-reason) {
  text-decoration: line-through;
}

.session-panel__void-reason {
  color: var(--danger);
}

.session-panel__item code {
  color: var(--fg-muted);
  overflow-wrap: anywhere;
}

.session-panel__subhead {
  margin: var(--space-3) 0 var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-md);
  font-weight: 500;
}

.session-panel__note {
  margin: 0 0 var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
