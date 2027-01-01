import { storeToRefs } from "pinia";
import type { GraphNode, ProjectStatus } from "@work-intelligence/core";
import { router } from "../router";
import { useGraphStore } from "../stores/graph";
import { useSessionsStore } from "../stores/sessions";
import { useKnowledgeActions } from "./useKnowledge";
import { graphNodeLabel, graphNodeLabelTail } from "../utils/format";
import { statusLabels } from "../utils/labels";
import { unreadableStatus, verificationVisual } from "../utils/status";
import { t } from "../i18n";

function splitFilePath(path: string): { name: string; folder: string } {
  const normalized = path.replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  return index < 0
    ? { name: normalized, folder: "" }
    : { name: normalized.slice(index + 1), folder: normalized.slice(0, index) };
}

export function useGraph() {
  const store = useGraphStore();
  const { openKnowledgeEditorById } = useKnowledgeActions();
  const { graph } = storeToRefs(store);

  function graphNodeDisplayLabel(node: GraphNode, maxDisplayUnits = 25): string {
    return graphNodeLabel(node.kind === "file" ? splitFilePath(node.label).name : node.label, maxDisplayUnits);
  }

  function graphNodeDescription(node: GraphNode, maxDisplayUnits = 30): string {
    if (node.kind === "session") {
      // Missing verification is historical not_supplied (未回報), never not_run.
      const status = String(node.metadata.verification ?? "not_supplied");
      const { label } = node.unreadable?.includes("verification") ? unreadableStatus : verificationVisual(status);
      if (node.unreadable?.includes("changedFiles")) return `${label} · ${t("unreadable.files")}`;
      return t("graph.files", { label, value: String(node.metadata.changedFilesCount ?? 0) });
    }
    if (node.kind === "knowledge") return String(node.metadata.kind ?? "knowledge");
    if (node.kind === "evidence") return String(node.metadata.kind ?? "evidence");
    if (node.kind === "file") {
      return graphNodeLabelTail(splitFilePath(node.label).folder || t("graph.projectRoot"), maxDisplayUnits);
    }
    const status = String(node.metadata.status ?? "tracked");
    return status in statusLabels ? statusLabels[status as ProjectStatus] : status;
  }

  function graphNodeProjectName(node: GraphNode): string {
    if (!node.projectId) return "—";
    return graph.value?.projects.find((project) => project.id === node.projectId)?.name ?? t("common.trackedProjects");
  }

  // Opening what a node stands for leaves the finder: the record takes its place.
  function closeFinder(): void {
    store.pathFinderOpen = false;
    store.selectGraphNode(null);
  }

  function openGraphSession(node: GraphNode): void {
    closeFinder();
    void useSessionsStore().openSessionDetail(node.sessionId, { failureMessage: t("graph.couldNotLoadTheSession") });
  }

  async function openGraphKnowledge(node: GraphNode): Promise<void> {
    if (await openKnowledgeEditorById(node.projectId, node.id.replace(/^knowledge:/, ""))) closeFinder();
  }

  function openGraphProject(): void {
    closeFinder();
    void router.push({ name: "projects" });
  }

  return {
    graphNodeDescription,
    graphNodeDisplayLabel,
    graphNodeProjectName,
    openGraphSession,
    openGraphKnowledge,
    openGraphProject,
  };
}
