import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { knowledgeContentOf, type KeepKnowledgeForkInput, type KnowledgeRecord } from "@work-intelligence/core";
import { ApiError } from "../api/transport";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { useProjectsStore } from "./projects";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** The item several rules replaced. */
export interface ForkTarget {
  projectId: string;
  knowledgeId: string;
}

/** `rules` are all that hold, in the order of the API, which says nothing about them. */
interface KnowledgeForkView {
  kind: "fork";
  replaced: KnowledgeRecord;
  open: boolean;
  rules: KnowledgeRecord[];
}

/** `changed`: the rules were not the ones on screen any more, so nothing was written. */
type ForkDecision = "go" | "changed" | "failed";

type ForkAnswer = KnowledgeForkView | { kind: "gone" } | { kind: "off" };

/** A rule the fork's answer names without its content. */
async function readRule(ruleId: string, projectRoot: string, signal: AbortSignal): Promise<KnowledgeRecord> {
  const result = await useApi().client.getKnowledgeHistory(ruleId, { projectRoot, limit: 1 }, signal);
  // One that no longer holds means the list is an old one: nothing is decided on it.
  if (result.outcome !== "knowledge_history" || result.knowledge.status !== "active") {
    throw new Error(t("knowledge.fork.reread"));
  }
  return result.knowledge;
}

async function readFork(knowledgeId: string, projectRoot: string, signal: AbortSignal): Promise<ForkAnswer> {
  const result = await useApi().client.getKnowledgeFork(knowledgeId, projectRoot, signal);
  if (result.outcome === "skipped") return { kind: "off" };
  if (result.outcome === "not_found") return { kind: "gone" };
  const read = new Set(result.rules.map(({ id }) => id));
  const others = result.ruleIds.filter((id) => !read.has(id));
  const rules = [...result.rules, ...(await Promise.all(others.map((id) => readRule(id, projectRoot, signal))))];
  return { kind: "fork", replaced: result.replaced, open: result.open, rules };
}

function contentOf({ rules }: KnowledgeForkView): string {
  return JSON.stringify(rules.map(({ id, title, body }) => [id, title, body]));
}

export const useKnowledgeForkStore = defineStore("knowledge-fork", () => {
  const projectsStore = useProjectsStore();
  const cache = useQueryCache();
  const target = shallowRef<ForkTarget | null>(null);
  /** The last decision was refused because the rules had changed; the ones on screen were read after it. */
  const changed = ref(false);
  const keepError = ref("");
  const projectRoot = computed(
    () => projectsStore.projects.find((project) => project.id === target.value?.projectId)?.rootPath ?? "",
  );
  const query = useQuery<ForkAnswer>({
    key: () => [...queryKeys.knowledge.fork, target.value?.knowledgeId ?? "", projectRoot.value],
    enabled: () => Boolean(target.value && projectRoot.value),
    query: ({ signal }) => readFork(target.value!.knowledgeId, projectRoot.value, signal),
  });
  const answer = computed(() => (target.value ? query.data.value : undefined));
  const fork = computed(() => (answer.value?.kind === "fork" ? answer.value : undefined));
  const error = computed(() => {
    if (!target.value) return "";
    if (query.error.value) return errorMessage(query.error.value, t("attention.detailFailed"));
    return projectsStore.initialDataReady && !projectRoot.value ? t("attention.detailFailed") : "";
  });

  const keepMutation = useMutation({
    mutation: async ({ knowledgeId, ...input }: KeepKnowledgeForkInput) => {
      const result = await useApi().client.keepKnowledgeFork(knowledgeId, input);
      if (result.outcome !== "knowledge_fork_kept") throw new Error(t("attention.detail.gone"));
    },
    onSuccess: reread,
  });
  const keeping = computed(() => keepMutation.isLoading.value);

  /** Everything that says which rules hold, the fork on screen included. */
  async function reread(): Promise<void> {
    await Promise.allSettled(
      [
        queryKeys.attention.list,
        queryKeys.knowledge.list,
        queryKeys.knowledge.history,
        queryKeys.knowledge.fork,
        queryKeys.commandPalette.search,
        queryKeys.views.graph,
      ].map((key) => cache.invalidateQueries({ key })),
    );
  }

  function show(next: ForkTarget): void {
    target.value = next;
    changed.value = false;
    keepError.value = "";
  }

  /** The screen that takes over asks before the one it replaces leaves, so only the asker's own target goes. */
  function leave(own: ForkTarget | null): void {
    if (target.value === own) target.value = null;
  }

  /** Reads the rules again before one is archived: "go" only while they still read as shown. */
  async function stillAsShown(): Promise<ForkDecision> {
    const asked = target.value;
    const shown = fork.value && contentOf(fork.value);
    changed.value = false;
    await query.refetch();
    if (target.value !== asked || error.value) return "failed";
    if (fork.value && contentOf(fork.value) === shown) return "go";
    await reread();
    changed.value = target.value === asked;
    return "changed";
  }

  /**
   * Keeps every rule on screen, and those only. Rules that changed since are read again and never kept unseen: the
   * person decides once more.
   */
  async function keepAll(): Promise<ForkDecision> {
    const asked = target.value;
    if (!asked || !fork.value || keeping.value) return "failed";
    const input = {
      projectRoot: projectRoot.value,
      ruleIds: fork.value.rules.map(({ id }) => id),
      seenRules: fork.value.rules.map((rule) => ({ id: rule.id, ...knowledgeContentOf(rule) })),
    };
    changed.value = false;
    keepError.value = "";
    try {
      await keepMutation.mutateAsync({ knowledgeId: asked.knowledgeId, ...input });
      return "go";
    } catch (failure) {
      const refused = failure instanceof ApiError && failure.code === "knowledge_fork_changed";
      if (refused) await reread();
      if (target.value === asked) {
        if (refused) changed.value = true;
        else keepError.value = errorMessage(failure, t("knowledge.couldNotUpdateKnowledge"));
      }
      return refused ? "changed" : "failed";
    }
  }

  function retry(): void {
    if (projectRoot.value) void query.refetch();
    else void projectsStore.loadProjects();
  }

  return { answer, fork, error, changed, keepError, keeping, show, leave, stillAsShown, keepAll, retry };
});
