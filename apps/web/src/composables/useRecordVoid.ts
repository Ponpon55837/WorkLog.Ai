import { storeToRefs } from "pinia";
import { useRecordVoidStore, type VoidTarget } from "../stores/record-void";
import { errorMessage, withRewriteNote } from "../utils/format";
import { onceAtATime } from "../utils/once-at-a-time";
import { useSessionsStore } from "../stores/sessions";
import { useApi } from "./useApi";
import { confirmAction } from "./useConfirm";
import { useToast } from "./useToast";
import { t, translatedRecord } from "../i18n";

export type { VoidTarget } from "../stores/record-void";

/** How many titles the question before a permanent deletion names. */
const NAMED_KNOWLEDGE = 5;

const voidedMessages = translatedRecord({
  session: "session.sessionVoided",
  evidence: "session.evidenceMarkedAsWrong",
  diagram: "session.diagramVoided",
});
const restoreTitles = translatedRecord({
  session: "session.restoreThisSession",
  evidence: "session.restoreThisEvidence",
  diagram: "session.restoreThisDiagram",
});
const restoreEffects = translatedRecord({
  session: "session.onceRestoredItReappearsInTheWorkHistory",
  evidence: "session.onceRestoredItReappearsIn",
  diagram: "session.onceRestoredTheDiagramIs",
});
const restoredMessages = translatedRecord({
  session: "session.sessionRestored",
  evidence: "session.evidenceRestored",
  diagram: "session.diagramRestored",
});

function openVoidDialog(target: VoidTarget): void {
  useRecordVoidStore().voidTarget = target;
  useRecordVoidStore().voidReason = "";
  useRecordVoidStore().voidError = "";
}

function closeVoidDialog(): void {
  if (useRecordVoidStore().voidSaving) {
    return;
  }
  useRecordVoidStore().voidTarget = null;
  useRecordVoidStore().voidError = "";
}

async function applyVoid(target: VoidTarget, voided: boolean, reason?: string): Promise<void> {
  const store = useSessionsStore();
  const result =
    target.type === "session"
      ? await store.setSessionVoid({ sessionId: target.id, voided, reason })
      : target.type === "diagram"
        ? await store.setDiagramVoid({ diagramId: target.id, sessionId: target.sessionId, voided, reason })
        : await store.setEvidenceVoid({ evidenceId: target.id, sessionId: target.sessionId, voided, reason });
  if (result.outcome === "not_found") {
    throw new Error(t("session.recordNotFoundItMay"));
  }
  if (result.outcome === "skipped") {
    throw new Error(result.reason);
  }
}

function afterChange(message: string): void {
  useToast().showToast(message);
}

async function submitVoid(): Promise<void> {
  const target = useRecordVoidStore().voidTarget;
  const reason = useRecordVoidStore().voidReason.trim();
  if (!target) {
    return;
  }
  if (!reason) {
    useRecordVoidStore().voidError = t("session.enterAReasonForVoiding");
    return;
  }
  useRecordVoidStore().voidSaving = true;
  useRecordVoidStore().voidError = "";
  try {
    await applyVoid(target, true, reason);
  } catch (error) {
    useRecordVoidStore().voidError = errorMessage(error, t("session.couldNotVoid"));
    useRecordVoidStore().voidSaving = false;
    return;
  }
  useRecordVoidStore().voidSaving = false;
  useRecordVoidStore().voidTarget = null;
  afterChange(voidedMessages[target.type]);
}

async function restoreRecord(target: VoidTarget): Promise<void> {
  const confirmed = await confirmAction({
    title: restoreTitles[target.type],
    message: `${target.title}\n${restoreEffects[target.type]}`,
    confirmLabel: t("session.restore"),
  });
  if (!confirmed) {
    return;
  }
  try {
    await applyVoid(target, false);
  } catch (error) {
    useToast().showToast(errorMessage(error, t("session.couldNotRestore")), "danger");
    return;
  }
  afterChange(restoredMessages[target.type]);
}

/** What the question before a permanent deletion says of the Knowledge that came from the Session, as a paragraph. */
async function sourcedKnowledgeNote(sessionId: string): Promise<string> {
  const impact = await useApi()
    .client.getSessionDeletionImpact(sessionId)
    .catch(() => undefined);
  if (impact?.outcome !== "session_deletion_impact") return `\n${t("session.deleteSessionKnowledgeFailed")}`;
  const { items, total: count } = impact.knowledge;
  if (count === 0) return "";
  const named = items.slice(0, NAMED_KNOWLEDGE).map(({ title }) => title);
  if (named.length < count) named.push(t("session.deleteSessionKnowledgeMore"));
  return `\n${t("session.deleteSessionKnowledge", { count, titles: named.join(t("common.listSeparator")) })}`;
}

async function askAndDeleteSession(target: VoidTarget): Promise<void> {
  const effect = t("session.deleteSessionPermanentlyMessage", { title: target.title });
  const confirmed = await confirmAction({
    title: t("session.deleteSessionPermanently"),
    message: effect + (await sourcedKnowledgeNote(target.id)),
    confirmLabel: t("session.deletePermanently"),
    danger: true,
  });
  if (!confirmed) {
    return;
  }
  try {
    const result = await useSessionsStore().deleteSession(target.id);
    const message = t("session.sessionDeleted", { backupFileName: result.backupFileName });
    useToast().showToast(withRewriteNote(message, result.fileRewritten), "success", undefined, {
      persist: !result.fileRewritten,
    });
  } catch (error) {
    useToast().showToast(errorMessage(error, t("session.couldNotDeleteSession")), "danger");
  }
}

async function deleteVoidedSession(target: VoidTarget): Promise<void> {
  if (target.type !== "session") {
    return;
  }
  const { deletingSessionIds } = storeToRefs(useRecordVoidStore());
  await onceAtATime(deletingSessionIds, target.id, () => askAndDeleteSession(target));
}

export function useRecordVoid() {
  const { voidTarget, voidReason, voidSaving, voidError, deletingSessionIds, impact, impactFailed } =
    storeToRefs(useRecordVoidStore());
  return {
    voidTarget,
    voidReason,
    voidSaving,
    voidError,
    deletingSessionIds,
    impact,
    impactFailed,
    openVoidDialog,
    closeVoidDialog,
    submitVoid,
    restoreRecord,
    deleteVoidedSession,
  };
}
