import type { KnowledgeRecord } from "@work-intelligence/core";
import type { KnowledgeAction } from "../components/domain/KnowledgeReader.vue";
import { useKnowledgeActions } from "./useKnowledge";

/** What each action of an open Knowledge record does, wherever the record is read. */
export function useKnowledgeRecordAction() {
  const actions = useKnowledgeActions();

  return (action: KnowledgeAction, item: KnowledgeRecord): void => {
    if (action === "confirm") {
      void actions.confirmKnowledge(item);
    } else if (action === "stale-source") {
      void actions.openKnowledgeStaleSession(item);
    } else if (action === "edit") {
      actions.openKnowledgeEditor(item);
    } else if (action === "convention") {
      void actions.setKnowledgeConvention(item, !item.conventionConfirmedAt);
    } else if (action === "source") {
      void actions.openKnowledgeSession(item);
    } else {
      void actions.setKnowledgeStatus(item, item.status === "active" ? "archived" : "active");
    }
  };
}
