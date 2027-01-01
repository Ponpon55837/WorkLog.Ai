import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord, WorkSessionRecord } from "@work-intelligence/core";
import { knowledgeSeenOf } from "../../../packages/core/src/index.js";
import { useRecordVoid } from "../../../apps/web/src/composables/useRecordVoid.js";
import { useSessionLinks } from "../../../apps/web/src/composables/useSessionLinks.js";
import { useKnowledgeRecordAction } from "../../../apps/web/src/composables/useKnowledgeRecordAction.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { useKnowledgeEditorStore } from "../../../apps/web/src/stores/knowledge-editor.js";
import { useKnowledgeStore } from "../../../apps/web/src/stores/knowledge.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const showToast = vi.hoisted(() => vi.fn());
const confirmAction = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction }));

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(() => {
  harness = createStoreHarness();
  showToast.mockReset();
  confirmAction.mockReset().mockResolvedValue(true);
});

afterEach(async () => harness.cleanup());

const updated = { outcome: "session_voided" } as never;

describe("useRecordVoid", () => {
  const target = { type: "evidence", id: "e-1", sessionId: "s-1", title: "Log" } as const;

  function opened(type: "session" | "evidence" | "diagram" = "evidence") {
    const actions = useRecordVoid();
    actions.openVoidDialog({ ...target, type });
    return actions;
  }

  it("asks for a reason before voiding and writes nothing without one", async () => {
    const actions = opened();
    const write = vi.spyOn(useSessionsStore(), "setEvidenceVoid");
    actions.voidReason.value = "  ";
    await actions.submitVoid();
    expect(actions.voidError.value).toBe(t("session.enterAReasonForVoiding"));
    expect(actions.voidTarget.value).not.toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    ["session", "setSessionVoid", { sessionId: "e-1", voided: true, reason: "Wrong" }, "session.sessionVoided"],
    [
      "evidence",
      "setEvidenceVoid",
      { evidenceId: "e-1", sessionId: "s-1", voided: true, reason: "Wrong" },
      "session.evidenceMarkedAsWrong",
    ],
    [
      "diagram",
      "setDiagramVoid",
      { diagramId: "e-1", sessionId: "s-1", voided: true, reason: "Wrong" },
      "session.diagramVoided",
    ],
  ] as const)("voids a %s through its own write, closes and says so", async (type, method, input, message) => {
    const actions = opened(type);
    const write = vi.spyOn(useSessionsStore(), method).mockResolvedValue(updated);
    actions.voidReason.value = " Wrong ";
    await actions.submitVoid();
    expect(write).toHaveBeenCalledWith(input);
    expect(actions.voidTarget.value).toBeNull();
    expect(actions.voidSaving.value).toBe(false);
    expect(showToast).toHaveBeenCalledWith(t(message));
  });

  it.each([
    [{ outcome: "not_found" }, "session.recordNotFoundItMay"],
    [{ outcome: "skipped", reason: "Not tracked." }, undefined],
  ] as const)("keeps the dialog open and says why on %j", async (outcome, message) => {
    const actions = opened();
    vi.spyOn(useSessionsStore(), "setEvidenceVoid").mockResolvedValue(outcome as never);
    actions.voidReason.value = "Wrong";
    await actions.submitVoid();
    expect(actions.voidError.value).toBe(message ? t(message) : "Not tracked.");
    expect(actions.voidSaving.value).toBe(false);
    expect(actions.voidTarget.value).not.toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("does not close while a write is in flight", () => {
    const actions = opened();
    actions.voidSaving.value = true;
    actions.closeVoidDialog();
    expect(actions.voidTarget.value).not.toBeNull();
    actions.voidSaving.value = false;
    actions.closeVoidDialog();
    expect(actions.voidTarget.value).toBeNull();
  });

  it("restores only after a yes, and reports a refusal", async () => {
    const actions = useRecordVoid();
    const write = vi.spyOn(useSessionsStore(), "setDiagramVoid").mockResolvedValue(updated);
    confirmAction.mockResolvedValueOnce(false);
    await actions.restoreRecord({ ...target, type: "diagram" });
    expect(write).not.toHaveBeenCalled();
    await actions.restoreRecord({ ...target, type: "diagram" });
    expect(write).toHaveBeenCalledWith({ diagramId: "e-1", sessionId: "s-1", voided: false, reason: undefined });
    expect(showToast).toHaveBeenLastCalledWith(t("session.diagramRestored"));
    write.mockRejectedValue(new Error("Locked."));
    await actions.restoreRecord({ ...target, type: "diagram" });
    expect(showToast).toHaveBeenLastCalledWith("Locked.", "danger");
  });

  it("deletes a voided Session permanently only after a yes, keeping the note up when the file is not rewritten", async () => {
    const actions = useRecordVoid();
    const remove = vi
      .spyOn(useSessionsStore(), "deleteSession")
      .mockResolvedValue({ backupFileName: "b.db", fileRewritten: false } as never);
    await actions.deleteVoidedSession(target);
    confirmAction.mockResolvedValueOnce(false);
    await actions.deleteVoidedSession({ ...target, type: "session" });
    expect(remove).not.toHaveBeenCalled();
    await actions.deleteVoidedSession({ ...target, type: "session" });
    expect(remove).toHaveBeenCalledWith("e-1");
    expect(showToast).toHaveBeenLastCalledWith(
      `${t("session.sessionDeleted", { backupFileName: "b.db" })} ${t("common.databaseFileNotRewritten")}`,
      "success",
      undefined,
      { persist: true },
    );
    remove.mockRejectedValue(new Error("Busy."));
    await actions.deleteVoidedSession({ ...target, type: "session" });
    expect(showToast).toHaveBeenLastCalledWith("Busy.", "danger");
  });

  it("asks and deletes once while a deletion is under way, and again after it", async () => {
    const actions = useRecordVoid();
    let finish = (): void => undefined;
    const remove = vi
      .spyOn(useSessionsStore(), "deleteSession")
      .mockImplementation(
        () =>
          new Promise((resolve) => (finish = () => resolve({ backupFileName: "b.db", fileRewritten: true } as never))),
      );
    const first = actions.deleteVoidedSession({ ...target, type: "session" });
    await actions.deleteVoidedSession({ ...target, type: "session" });
    await eventually(() => expect(remove).toHaveBeenCalledOnce());
    expect(confirmAction).toHaveBeenCalledOnce();
    expect(actions.deletingSessionIds.value).toEqual(["e-1"]);
    finish();
    await first;
    expect(actions.deletingSessionIds.value).toEqual([]);
  });

  it.each([
    [{ items: [], total: 0 }, undefined],
    [
      { items: [{ id: "k-1", title: "One" }], total: 1 },
      { count: 1, titles: "One" },
    ],
    [
      { items: ["A", "B", "C", "D", "E", "F"].map((title) => ({ id: title, title })), total: 60 },
      { count: 60, titles: `A、B、C、D、E、${t("session.deleteSessionKnowledgeMore")}` },
    ],
  ])("names before a permanent deletion the Knowledge that came from the Session: %j", async (knowledge, named) => {
    harness.setResponder(() => ({ outcome: "session_deletion_impact", sessionId: "e-1", knowledge }));
    confirmAction.mockResolvedValue(false);
    await useRecordVoid().deleteVoidedSession({ ...target, type: "session" });
    const [effect, note] = (confirmAction.mock.calls[0]![0] as { message: string }).message.split("\n");
    expect(effect).toBe(t("session.deleteSessionPermanentlyMessage", { title: "Log" }));
    expect(note).toBe(named && t("session.deleteSessionKnowledge", named));
  });

  it("still offers the deletion when that Knowledge cannot be read", async () => {
    harness.setResponder(() => Promise.reject(new Error("Offline.")));
    confirmAction.mockResolvedValue(false);
    await useRecordVoid().deleteVoidedSession({ ...target, type: "session" });
    const { message } = confirmAction.mock.calls[0]![0] as { message: string };
    expect(message.endsWith(t("session.deleteSessionKnowledgeFailed"))).toBe(true);
  });
});

describe("useSessionLinks", () => {
  const source = { id: "s-1", title: "Port" } as WorkSessionRecord;

  function opened() {
    const sessions = useSessionsStore();
    vi.spyOn(sessions, "openLinkCandidates").mockImplementation(() => undefined);
    const close = vi.spyOn(sessions, "closeLinkCandidates").mockImplementation(() => undefined);
    const links = useSessionLinks();
    links.openLinkDialog(source);
    return { links, sessions, close };
  }

  it("asks for a target before linking", async () => {
    const { links, sessions } = opened();
    const write = vi.spyOn(sessions, "linkSessions");
    await links.saveLink();
    expect(links.linkError.value).toBe(t("session.chooseASessionToLink"));
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    ["continues", "s-1", "s-2", "continues"],
    ["continued_by", "s-2", "s-1", "continues"],
    ["related", "s-1", "s-2", "related"],
  ] as const)("writes a %s link from the right side", async (direction, sessionId, relatedSessionId, relation) => {
    const { links, sessions, close } = opened();
    const write = vi.spyOn(sessions, "linkSessions").mockResolvedValue({ outcome: "session_link_updated" } as never);
    links.linkDirection.value = direction;
    links.linkTargetId.value = "s-2";
    await links.saveLink();
    expect(write).toHaveBeenCalledWith({ sessionId, relatedSessionId, relation });
    expect(links.linkSource.value).toBeNull();
    expect(close).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(t("session.sessionLinkCreated"));
  });

  it("keeps the dialog open with the refusal of a link", async () => {
    const { links, sessions } = opened();
    vi.spyOn(sessions, "linkSessions").mockResolvedValue({ outcome: "not_found" } as never);
    links.linkTargetId.value = "s-2";
    await links.saveLink();
    expect(links.linkError.value).toBe(t("session.sessionNotFound"));
    expect(links.linkSaving.value).toBe(false);
    expect(links.linkSource.value).not.toBeNull();
  });

  it("searches only while a dialog is open, and does not close while saving", () => {
    const { links, sessions, close } = opened();
    const search = vi.spyOn(sessions, "searchLinkCandidates").mockImplementation(() => undefined);
    links.linkQuery.value = "port";
    links.searchLinkCandidates();
    expect(search).toHaveBeenCalledWith("port");
    links.linkSaving.value = true;
    links.closeLinkDialog();
    expect(close).not.toHaveBeenCalled();
    links.linkSaving.value = false;
    links.closeLinkDialog();
    links.searchLinkCandidates();
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("removes a link only after a yes and reports a refusal", async () => {
    const { links, sessions } = opened();
    const write = vi.spyOn(sessions, "unlinkSessions").mockResolvedValue({ outcome: "session_link_updated" } as never);
    confirmAction.mockResolvedValueOnce(false);
    await links.removeLink("s-1", "s-2", "Other");
    expect(write).not.toHaveBeenCalled();
    await links.removeLink("s-1", "s-2", "Other");
    expect(write).toHaveBeenCalledWith({ sessionId: "s-1", relatedSessionId: "s-2" });
    expect(showToast).toHaveBeenLastCalledWith(t("session.sessionLinkRemoved"));
    write.mockResolvedValue({ outcome: "skipped", reason: "Not tracked." } as never);
    await links.removeLink("s-1", "s-2", "Other");
    expect(showToast).toHaveBeenLastCalledWith("Not tracked.", "danger");
  });
});

describe("useKnowledgeRecordAction", () => {
  const item = { id: "k-1", projectId: "p-1", sessionId: "s-1", status: "active" } as KnowledgeRecord;

  beforeEach(() => {
    vi.spyOn(useProjectsStore(), "projects", "get").mockReturnValue([{ id: "p-1", rootPath: "/orchard" }] as never);
  });

  it("opens the editor for Edit and the source Sessions for the two source actions", () => {
    const open = vi.spyOn(useSessionsStore(), "openSessionDetail").mockResolvedValue("shown");
    const run = useKnowledgeRecordAction();
    run("edit", { ...item, tags: [], references: [], appliesTo: [] } as KnowledgeRecord);
    expect(useKnowledgeEditorStore().knowledgeEditor?.id).toBe("k-1");
    run("source", item);
    run("stale-source", { ...item, possiblyStale: { sessionId: "s-9" } } as KnowledgeRecord);
    expect(open.mock.calls.map(([id]) => id)).toEqual(["s-1", "s-9"]);
  });

  it.each([
    ["confirm", item, { confirm: true, seenContradictions: [] }],
    ["toggle-status", item, { status: "archived" }],
    ["toggle-status", { ...item, status: "archived" }, { status: "active" }],
  ] as const)("sends %s as its own change", async (action, record, change) => {
    const write = vi
      .spyOn(useKnowledgeStore(), "updateKnowledge")
      .mockResolvedValue({ outcome: "knowledge_updated", knowledge: record } as never);
    useKnowledgeRecordAction()(action as never, record as KnowledgeRecord);
    await eventually(() =>
      expect(write).toHaveBeenCalledWith({
        knowledgeId: "k-1",
        projectRoot: "/orchard",
        ...change,
        basedOn: knowledgeSeenOf(record as KnowledgeRecord),
      }),
    );
  });

  it.each([
    [undefined, true],
    ["2030-01-01T00:00:00.000Z", false],
  ])("turns a convention confirmed at %s into confirmed=%s", async (conventionConfirmedAt, confirmed) => {
    const write = vi
      .spyOn(useKnowledgeStore(), "setKnowledgeConvention")
      .mockResolvedValue({ outcome: "knowledge_updated" } as never);
    useKnowledgeRecordAction()("convention", { ...item, conventionConfirmedAt });
    await eventually(() =>
      expect(write).toHaveBeenCalledWith({
        knowledgeId: "k-1",
        projectRoot: "/orchard",
        confirmed,
        basedOn: knowledgeSeenOf({ ...item, conventionConfirmedAt }),
      }),
    );
  });
});
