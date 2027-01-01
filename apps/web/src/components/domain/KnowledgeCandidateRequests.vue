<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { PhLightbulb } from "@phosphor-icons/vue";
import type { ProjectRecord } from "@work-intelligence/core";
import type { SelectOption } from "../ui/types";
import { useKnowledgeCandidates } from "../../composables/useKnowledgeCandidates";
import { useKnowledgeStore } from "../../stores/knowledge";
import { candidateRequestVisual } from "../../utils/status";
import AgentHandoffNotice from "./AgentHandoffNotice.vue";
import StatusLabel from "./StatusLabel.vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiButton from "../ui/UiButton.vue";
import { useProjectsStore } from "../../stores/projects";
import { t } from "../../i18n";

/** Asking the Agent for candidates from work that has none yet, and the requests still waiting. */
const props = defineProps<{ projects: readonly ProjectRecord[]; projectRoot?: string }>();

const {
  openCandidateRequests,
  elsewhereCandidateRequests,
  candidateRequesting,
  requestCandidates,
  cancelCandidateRequest,
} = useKnowledgeCandidates();
const projectsStore = useProjectsStore();
const { candidatesLoaded, candidateBacklog } = storeToRefs(useKnowledgeStore());

const openRows = computed(() =>
  openCandidateRequests.value.map((request) => ({
    request,
    remaining: candidateBacklog.value.find((entry) => entry.projectId === request.projectId)?.highValueSessions ?? 0,
  })),
);
const backlogRows = computed(() => {
  if (!candidatesLoaded.value) return [];
  return candidateBacklog.value.flatMap((entry) => {
    const project = props.projects.find((item) => item.id === entry.projectId);
    const isOpen = openCandidateRequests.value.some((request) => request.projectId === entry.projectId);
    return project && !isOpen
      ? [
          {
            projectId: project.id,
            name: projectsStore.displayName(project.id, project.name),
            highValue: entry.highValueSessions,
            unreadable: entry.unreadableRequests,
          },
        ]
      : [];
  });
});
const organizeItems = computed<SelectOption<string>[]>(() =>
  props.projects
    .filter((project) => !props.projectRoot || project.rootPath === props.projectRoot)
    .map((project) => {
      const highValue = candidateBacklog.value.find((entry) => entry.projectId === project.id)?.highValueSessions;
      const isOpen = openCandidateRequests.value.some((request) => request.projectId === project.id);
      return {
        value: project.id,
        label: projectsStore.displayName(project.id, project.name),
        ...(highValue !== undefined ? { count: t("knowledge.candidateBacklogCount", { n: highValue }) } : {}),
        ...(isOpen ? { disabled: true, description: t("knowledge.candidateMenuOpen") } : {}),
      };
    }),
);

function nameOf(request: { projectId: string; projectName?: string }): string {
  return projectsStore.displayName(request.projectId, request.projectName ?? "");
}

function onRequest(projectId: string): void {
  if (candidateRequesting.value) return;
  const project = props.projects.find((item) => item.id === projectId);
  if (project) {
    void requestCandidates(project, props.projectRoot);
  }
}
</script>

<template>
  <div class="candidate-requests" data-testid="knowledge-candidate-requests">
    <div class="candidate-requests__head">
      <UiBoxTitle :icon="PhLightbulb" :title="t('knowledge.askCandidatesRow')" />
      <UiActionMenu
        :label="t('knowledge.synthesizeCandidates')"
        :header="t('knowledge.chooseAProjectToSynthesize')"
        :items="organizeItems"
        variant="button"
        size="sm"
        align="end"
        @select="onRequest"
      />
    </div>
    <p class="candidate-requests__about">{{ t("knowledge.candidateRequestsAbout") }}</p>
    <div v-if="openRows.length" class="candidate-requests__handoff" data-testid="knowledge-candidates-handoff">
      <AgentHandoffNotice
        :title="t('knowledge.candidateRequestsTitle')"
        :message="t('knowledge.candidateRequestMessage')"
        :command="t('knowledge.candidateRequestCommand')"
      >
        <ul class="candidate-requests__backlog-list">
          <li
            v-for="{ request, remaining } in openRows"
            :key="request.id"
            data-testid="knowledge-candidates-open-request"
          >
            <StatusLabel :status="candidateRequestVisual[request.status]" />
            <span>
              {{
                request.unreadable
                  ? t("unreadable.requestSources", { project: nameOf(request) })
                  : remaining > 0
                    ? t("knowledge.candidateBacklogOpen", {
                        project: nameOf(request),
                        length: request.sourceSessionIds.length,
                        n: remaining,
                      })
                    : t("knowledge.candidateRequestWaiting", {
                        project: nameOf(request),
                        length: request.sourceSessionIds.length,
                      })
              }}
              <template v-if="request.status === 'failed'">{{ t("knowledge.interruptedLastTimeCanBe") }}</template>
            </span>
            <UiButton
              size="sm"
              :disabled="candidateRequesting"
              :aria-label="t('knowledge.candidateRequestStopLabel', { project: nameOf(request) })"
              @click="cancelCandidateRequest(request)"
              >{{ t("knowledge.candidateRequestStop") }}</UiButton
            >
          </li>
        </ul>
      </AgentHandoffNotice>
    </div>
    <div
      v-if="elsewhereCandidateRequests.length"
      class="candidate-requests__handoff"
      data-testid="knowledge-candidates-elsewhere"
    >
      <AgentHandoffNotice
        :title="t('knowledge.candidateRequestsElsewhereTitle')"
        :message="t('common.requestElsewhereMessage')"
      >
        <ul class="candidate-requests__backlog-list">
          <li v-for="request in elsewhereCandidateRequests" :key="request.id">
            <StatusLabel :status="candidateRequestVisual[request.status]" />
            <span>{{
              request.unreadable
                ? t("unreadable.requestSources", { project: nameOf(request) })
                : t("knowledge.candidateRequestElsewhere", {
                    project: nameOf(request),
                    length: request.sourceSessionIds.length,
                  })
            }}</span>
          </li>
        </ul>
      </AgentHandoffNotice>
    </div>
    <section v-if="backlogRows.length" class="candidate-requests__backlog" data-testid="knowledge-candidates-backlog">
      <h3 class="candidate-requests__backlog-title">{{ t("knowledge.candidateBacklogTitle") }}</h3>
      <p>{{ t("knowledge.candidateBacklogHint") }}</p>
      <p>{{ t("knowledge.candidateBacklogExplainer") }}</p>
      <ul class="candidate-requests__backlog-list">
        <li v-for="row in backlogRows" :key="row.projectId" data-testid="knowledge-candidates-backlog-row">
          <span class="candidate-requests__backlog-project">{{ row.name }}</span>
          <span>{{ t("knowledge.candidateBacklogCount", { n: row.highValue }) }}</span>
          <span v-if="row.unreadable">{{ t("unreadable.backlog", { count: row.unreadable }) }}</span>
          <UiButton
            size="sm"
            :disabled="candidateRequesting"
            :aria-label="t('knowledge.organizeProjectLabel', { project: row.name })"
            @click="onRequest(row.projectId)"
            >{{ t("knowledge.organizeProject") }}</UiButton
          >
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.candidate-requests__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: var(--space-2);
}

.candidate-requests__about {
  margin: 0;
  padding-bottom: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.candidate-requests__handoff {
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--border-muted);
}

.candidate-requests__backlog {
  display: grid;
  gap: var(--space-1);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--border-muted);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.candidate-requests__backlog p,
.candidate-requests__backlog-title {
  margin: 0;
}

.candidate-requests__backlog-title {
  color: var(--fg);
  font-size: var(--text-sm);
  font-weight: 600;
}

.candidate-requests__backlog-list {
  display: grid;
  gap: var(--space-1);
  margin: var(--space-1) 0 0;
  padding: 0;
  list-style: none;
}

.candidate-requests__backlog-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-3);
}

.candidate-requests__backlog-project {
  color: var(--fg);
  font-weight: 600;
  overflow-wrap: anywhere;
}
</style>
