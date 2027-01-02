// The editor and record actions of useKnowledge and useKnowledgeCandidates over the real stores; only the writes are stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgeAuditRecord,
  KnowledgeCandidate,
  KnowledgeRecord,
  ProjectListRecord,
  ProjectRecord,
} from "@work-intelligence/core";
import { useKnowledgeActions } from "../../../apps/web/src/composables/useKnowledge.js";
import { useKnowledgeCandidates } from "../../../apps/web/src/composables/useKnowledgeCandidates.js";
import { useKnowledgeStore } from "../../../apps/web/src/stores/knowledge.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { useSessionDecisionsStore } from "../../../apps/web/src/stores/session-decisions.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { decisionReviewLabels } from "../../../apps/web/src/utils/labels.js";
import enUS from "../../../apps/web/src/i18n/locales/en-US.json";
import zhTW from "../../../apps/web/src/i18n/locales/zh-TW.json";
import { createStoreHarness } from "../helpers/store-harness.js";
import { formatDate } from "../../../apps/web/src/utils/format";

const showToast = vi.hoisted(() => vi.fn());
const confirmAction = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction }));

const project = { id: "p-1", name: "Orchard", rootPath: "/orchard" } as ProjectRecord;
const item = {
  id: "k-1",
  projectId: "p-1",
  kind: "gotcha",
  title: "Port",
  body: "Use port 1",
  tags: ["a", "b"],
  references: ["r"],
  appliesTo: ["x"],
  status: "active",
} as KnowledgeRecord;

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(() => {
  harness = createStoreHarness();
  showToast.mockReset();
  confirmAction.mockReset().mockResolvedValue(true);
  vi.spyOn(useProjectsStore(), "projects", "get").mockReturnValue([project as ProjectListRecord]);
});

afterEach(async () => harness.cleanup());

const update = (outcome: unknown) =>
  vi.spyOn(useKnowledgeStore(), "updateKnowledge").mockResolvedValue(outcome as never);
const lastToast = () => showToast.mock.calls.at(-1);

describe("useKnowledgeActions record changes", () => {
  it.each([
    [{ outcome: "skipped", reason: "Not tracked." }, "Not tracked."],
    [{ outcome: "rejected" }, "knowledge.thisKnowledgeWasReplaced"],
    [{ outcome: "not_found" }, "knowledge.thisKnowledgeNoLongerExists"],
  ] as const)("reports %j and claims no success", async (outcome, expected) => {
    update(outcome);
    expect(await useKnowledgeActions().confirmKnowledge(item)).toBe(false);
    expect(showToast.mock.calls).toEqual([[expected.startsWith("knowledge.") ? t(expected as never) : expected]]);
  });

  it("confirms, archives and restores with the message of what happened", async () => {
    update({ outcome: "knowledge_updated", knowledge: item });
    const actions = useKnowledgeActions();
    expect(await actions.confirmKnowledge(item)).toBe(true);
    expect(lastToast()).toEqual([t("knowledge.confirmedThatThisKnowledgeStill")]);
    await actions.setKnowledgeStatus(item, "archived");
    expect(lastToast()).toEqual([t("knowledge.knowledgeArchived")]);
    await actions.setKnowledgeStatus(item, "active");
    expect(lastToast()).toEqual([t("knowledge.knowledgeRestored")]);
  });

  it.each([
    ["restored", "knowledge.overturnedConventionRestored"],
    ["convention_limit_reached", "knowledge.overturnedConventionLimit"],
    ["needs_review", "knowledge.overturnedConventionNeedsReview"],
    ["text_changed", "knowledge.overturnedConventionChanged"],
    [undefined, undefined],
  ] as const)("says after a restore what became of the convention mark: %s", async (convention, key) => {
    update({ outcome: "knowledge_updated", knowledge: item, ...(convention && { convention }) });
    const said = (message: string) => [key ? t(key, { message, limit: 5 }) : message];
    const archived = { ...item, status: "archived" as const };
    const actions = useKnowledgeActions();
    await actions.setKnowledgeStatus(archived, "active");
    expect(lastToast()).toEqual(said(t("knowledge.knowledgeRestored")));

    actions.openKnowledgeEditor(archived);
    actions.knowledgeEditorForm.value.status = "active";
    await actions.saveKnowledge();
    expect(lastToast()).toEqual(said(t("knowledge.knowledgeUpdated")));
  });

  it("says when a restored version ends the convention of the one it replaces", async () => {
    update({ outcome: "knowledge_updated", knowledge: item, warningCodes: ["convention_withdrawn"] });
    await useKnowledgeActions().setKnowledgeStatus(item, "active");
    expect(lastToast()).toEqual([t("knowledge.knowledgeRestored") + t("knowledge.replacedConventionEnded")]);

    update({
      ...{ outcome: "knowledge_updated", knowledge: item },
      ...{ warningCodes: ["convention_withdrawn"], convention: "restored" },
    });
    await useKnowledgeActions().setKnowledgeStatus({ ...item, status: "archived" }, "active");
    const back = t("knowledge.overturnedConventionRestored", { message: t("knowledge.knowledgeRestored") });
    expect(lastToast()).toEqual([back + t("knowledge.replacedConventionEnded")]);
  });

  it("sends one confirmation of a record at a time", async () => {
    let answer = (_: unknown): void => undefined;
    const write = vi
      .spyOn(useKnowledgeStore(), "updateKnowledge")
      .mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    const { confirmKnowledge, isConfirming } = useKnowledgeActions();
    const first = confirmKnowledge(item);
    expect([isConfirming(item.id), isConfirming("another")]).toEqual([true, false]);
    expect(await confirmKnowledge(item)).toBe(false);
    answer({ outcome: "not_found" });
    expect(await first).toBe(false);
    expect([write.mock.calls.length, isConfirming(item.id)]).toEqual([1, false]);
  });

  it("confirms what the record on screen showed, and says when a report it did not show is left", async () => {
    const at = "2030-01-01T00:00:00.000Z";
    const shown = { reason: "contradicted" as const, sessionId: "s-2", at };
    const write = update({ outcome: "knowledge_updated", knowledge: item });
    const { confirmKnowledge } = useKnowledgeActions();
    await confirmKnowledge(item);
    await confirmKnowledge({ ...item, review: { ...shown, reason: "source_voided" } });
    await confirmKnowledge({ ...item, review: shown });
    await confirmKnowledge({ ...item, review: { ...shown, sessionIds: ["s-2", "s-1"] } });
    expect(write.mock.calls.map(([input]) => input.seenContradictions)).toEqual([[], [], ["s-2"], ["s-2", "s-1"]]);

    update({ outcome: "knowledge_updated", knowledge: { ...item, review: { ...shown, sessionId: "s-3" } } });
    expect(await confirmKnowledge({ ...item, review: shown })).toBe(false);
    expect(lastToast()).toEqual([t("knowledge.confirmedButStillReported")]);
    // The report left may be older than the ones shown, past their limit, so neither language says when it came.
    for (const { knowledge } of [zhTW, enUS]) {
      expect(knowledge.confirmedButStillReported).not.toMatch(/之後|之前|後來|since|after|later|newer/i);
    }
  });

  it("says nothing of a status that was not changed, and why the write threw", async () => {
    vi.spyOn(useKnowledgeStore(), "updateKnowledge").mockRejectedValue(new Error("Offline."));
    await useKnowledgeActions().setKnowledgeStatus(item, "archived");
    expect(showToast.mock.calls).toEqual([["Offline."]]);
  });

  it("writes nothing for a record whose project is not listed", async () => {
    const write = update({ outcome: "knowledge_updated" });
    const convention = vi.spyOn(useKnowledgeStore(), "setKnowledgeConvention");
    const stray = { ...item, projectId: "p-9" };
    await useKnowledgeActions().setKnowledgeStatus(stray, "archived");
    await useKnowledgeActions().setKnowledgeConvention(stray, true);
    expect(write).not.toHaveBeenCalled();
    expect(convention).not.toHaveBeenCalled();
    expect(showToast.mock.calls).toEqual([
      [t("knowledge.knowledgeProjectNotFound")],
      [t("knowledge.knowledgeProjectNotFound")],
    ]);
  });

  it.each([
    [true, { outcome: "knowledge_updated" }, "knowledge.conventionSetDone"],
    [false, { outcome: "knowledge_updated" }, "knowledge.conventionUnsetDone"],
    [true, { outcome: "not_found" }, "knowledge.couldNotUpdateConvention"],
  ] as const)("says the result of setting a convention to %s: %j", async (confirmed, outcome, message) => {
    vi.spyOn(useKnowledgeStore(), "setKnowledgeConvention").mockResolvedValue(outcome as never);
    await useKnowledgeActions().setKnowledgeConvention(item, confirmed);
    expect(showToast.mock.calls).toEqual([[t(message)]]);
  });

  it("names each changed field of an audit entry, and a snapshot with none", () => {
    const { knowledgeAuditFields } = useKnowledgeActions();
    expect(
      knowledgeAuditFields({ changedFields: ["title", "appliesTo", "toString"] } as unknown as KnowledgeAuditRecord),
    ).toBe([t("knowledge.title"), t("knowledge.appliesToPaths"), "toString"].join(t("common.listSeparator")));
    expect(knowledgeAuditFields({ changedFields: [] } as unknown as KnowledgeAuditRecord)).toBe(
      t("knowledge.statusSnapshot"),
    );
  });
});

describe("useKnowledgeActions editor", () => {
  it("fills the form from the record and sends back split, trimmed, unique values", async () => {
    const write = update({ outcome: "knowledge_updated", knowledge: item });
    const actions = useKnowledgeActions();
    actions.openKnowledgeEditor(item);
    expect(actions.knowledgeEditorForm.value).toMatchObject({ tags: "a, b", references: "r", appliesTo: "x" });
    Object.assign(actions.knowledgeEditorForm.value, { title: " Port 2 ", tags: "a, c\n a ,", appliesTo: "y\ny" });
    await actions.saveKnowledge();
    expect(write.mock.calls[0]![0]).toMatchObject({ title: "Port 2", tags: ["a", "c"], appliesTo: ["y"] });
    expect(actions.knowledgeEditor.value).toBeNull();
    expect(actions.knowledgeEditorSaving.value).toBe(false);
    expect(lastToast()).toEqual([t("knowledge.knowledgeUpdated")]);
  });

  it("warns of a path rule that matches too much, after an archiving save", async () => {
    update({ outcome: "knowledge_updated", appliesToBreadth: { broad: true, sessions: 8, share: 0.5 } });
    const actions = useKnowledgeActions();
    actions.openKnowledgeEditor(item);
    actions.knowledgeEditorForm.value.status = "archived";
    await actions.saveKnowledge();
    expect(showToast.mock.calls).toEqual([
      [t("knowledge.knowledgeUpdatedAndArchived")],
      [t("knowledge.appliesToTooBroad", { sessions: 8, percent: 50 })],
    ]);
  });

  it("asks for a title and a body, and stays open when the write is refused", async () => {
    const write = update({ outcome: "not_found" });
    const actions = useKnowledgeActions();
    actions.openKnowledgeEditor(item);
    actions.knowledgeEditorForm.value.body = "  ";
    await actions.saveKnowledge();
    expect(actions.knowledgeEditorError.value).toBe(t("knowledge.titleAndBodyCannotBe"));
    expect(write).not.toHaveBeenCalled();
    actions.knowledgeEditorForm.value.body = "Body";
    await actions.saveKnowledge();
    expect(actions.knowledgeEditor.value).not.toBeNull();
  });

  it("does not close while saving, and saves nothing while closed", async () => {
    const write = update({ outcome: "knowledge_updated" });
    const actions = useKnowledgeActions();
    await actions.saveKnowledge();
    expect(write).not.toHaveBeenCalled();
    actions.openKnowledgeEditor(item);
    actions.knowledgeEditorSaving.value = true;
    actions.closeKnowledgeEditor();
    expect(actions.knowledgeEditor.value).not.toBeNull();
    actions.knowledgeEditorSaving.value = false;
    actions.closeKnowledgeEditor();
    expect(actions.knowledgeEditor.value).toBeNull();
  });

  const decision = { id: "d-1", sessionId: "s-1", text: "Use port 2", reviewStatus: "pending" };
  const stored = { kind: "decision", title: "Port", body: "Use port 2", tags: [], references: [], appliesTo: [] };
  function promoting(...answers: unknown[]) {
    const review = vi.spyOn(useSessionDecisionsStore(), "reviewDecision");
    for (const answer of answers) review.mockResolvedValueOnce(answer as never);
    const actions = useKnowledgeActions();
    actions.openAgentDecisionEditor(decision as never, project);
    actions.knowledgeEditorForm.value.title = "Port";
    return { review, actions };
  }

  it("sends the Knowledge of an Agent decision with its review, in one request", async () => {
    const { review, actions } = promoting({ outcome: "session_decision_reviewed", duplicate: false });
    await actions.saveKnowledge();
    expect(review.mock.calls).toEqual([
      [
        {
          decisionId: "d-1",
          projectRoot: "/orchard",
          reviewStatus: "promoted",
          knowledge: { ...stored, idempotencyKey: expect.any(String) },
          expectedStatus: "pending",
        },
      ],
    ]);
    expect(actions.knowledgeEditorCreating.value).toBe(false);
    expect(lastToast()).toEqual([t("knowledge.knowledgeCreatedAndLinkedTo")]);
  });

  it("tells of a review found since, and links the decision over it only when asked again", async () => {
    const { review, actions } = promoting(
      { outcome: "version_conflict", decision: { ...decision, reviewStatus: "rejected" } },
      { outcome: "session_decision_reviewed", duplicate: false },
    );
    await actions.saveKnowledge();
    expect(actions.knowledgeEditorError.value).toContain(decisionReviewLabels.rejected);
    expect(actions.knowledgeEditorForm.value.title).toBe("Port");
    await actions.saveKnowledge();
    expect(review.mock.calls.map(([input]) => input.expectedStatus)).toEqual(["pending", "rejected"]);
    expect(actions.knowledgeEditorCreating.value).toBe(false);
  });

  it.each([
    ["agent", "knowledge.decisionPromotedByAgent"],
    ["user", "knowledge.decisionPromotedByUser"],
  ] as const)("says what comes first when the %s made the decision Knowledge", async (reviewedBy, first) => {
    const { actions } = promoting({
      outcome: "decision_promoted",
      reason: "POST /api/x",
      decision: { ...decision, reviewStatus: "promoted", reviewedBy },
    });
    await actions.saveKnowledge();
    expect(actions.knowledgeEditorError.value).toBe(t(first));
    expect(actions.knowledgeEditorForm.value.title).toBe("Port");
  });

  it.each([
    ["its answer was lost and it still says the draft", {}, true],
    ["its answer was lost and somebody rewrote it since", { body: "Use port 3" }, false],
  ])("sent again when %s", async (_when, since, done) => {
    const recorded = { outcome: "knowledge_recorded", duplicate: true, knowledge: { ...stored, ...since } };
    const { actions } = promoting({ outcome: "session_decision_reviewed", duplicate: true, recorded });
    await actions.saveKnowledge();
    expect(actions.knowledgeEditorCreating.value).toBe(!done);
    expect(actions.knowledgeEditorError.value).toBe(done ? "" : t("knowledge.decisionKnowledgeDiffers"));
  });

  it.each([
    ["idempotency_conflict", "knowledge.decisionKnowledgeDiffers"],
    ["not_found", "knowledge.theSourceSessionNoLonger"],
  ] as const)("keeps the draft and says why when the answer is %s", async (outcome, said) => {
    const { actions } = promoting({ outcome, reason: "From the server." });
    await actions.saveKnowledge();
    expect(actions.knowledgeEditorError.value).toBe(t(said));
    expect(actions.knowledgeEditorCreating.value).toBe(true);
  });

  it("says why creating failed when the request throws", async () => {
    const { review, actions } = promoting();
    review.mockRejectedValue("offline");
    await actions.saveKnowledge();
    expect(actions.knowledgeEditorError.value).toBe(t("knowledge.couldNotCreateKnowledge"));
    expect(actions.knowledgeEditorSaving.value).toBe(false);
  });
});

describe("useKnowledgeActions opening by id", () => {
  const tracked = () =>
    vi.spyOn(useProjectsStore(), "findTrackedProject").mockResolvedValue({ outcome: "tracked", project } as never);
  const history = (result: unknown) =>
    harness.setResponder(({ url }) => (url.pathname.endsWith("/history") ? result : {}));

  it("opens only the record of the project asked for", async () => {
    tracked();
    history({ outcome: "knowledge_history", knowledge: { ...item, projectId: "p-9" } });
    expect(await useKnowledgeActions().openKnowledgeEditorById("p-1", "k-1")).toBe(false);
    expect(lastToast()).toEqual([t("knowledge.knowledgeGone"), "danger"]);
    history({ outcome: "skipped", reason: "Not tracked." });
    expect(await useKnowledgeActions().openKnowledgeEditorById("p-1", "k-1")).toBe(false);
    expect(lastToast()).toEqual(["Not tracked.", "danger"]);
  });

  it("opens nothing for a call a later one replaced, and says nothing of it", async () => {
    const answers: Array<(value: unknown) => void> = [];
    vi.spyOn(useProjectsStore(), "findTrackedProject").mockImplementation(
      () => new Promise((resolve) => answers.push(resolve as (value: unknown) => void)),
    );
    const actions = useKnowledgeActions();
    const first = actions.openKnowledgeEditorById("p-1", "k-1");
    const second = actions.openKnowledgeEditorById("p-1", "k-1");
    answers[0]!({ outcome: "missing" });
    answers[1]!({ outcome: "missing" });
    expect([await first, await second]).toEqual([false, false]);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});

describe("useKnowledgeCandidates", () => {
  const candidate = {
    id: "c-1",
    kind: "pattern",
    title: "Retry",
    body: "Back off",
    tags: ["t"],
    appliesTo: ["p"],
    createdAt: "2030-01-01T00:00:00.000Z",
  } as KnowledgeCandidate;
  const decide = (outcome: unknown) =>
    vi.spyOn(useKnowledgeStore(), "decideKnowledgeCandidate").mockResolvedValue(outcome as never);

  it.each([
    [{ outcome: "knowledge_candidates_not_needed", reason: "Nothing new." }, ["Nothing new."]],
    [{ outcome: "skipped", reason: "Not tracked." }, ["Not tracked.", "danger"]],
    [{ outcome: "knowledge_candidate_request", duplicate: true }, undefined],
  ] as const)("says what asking for candidates did: %j", async (outcome, expected) => {
    vi.spyOn(useKnowledgeStore(), "requestKnowledgeCandidates").mockResolvedValue(outcome as never);
    await useKnowledgeCandidates().requestCandidates(project);
    expect(showToast.mock.calls).toEqual([expected ?? [t("knowledge.alreadyHasARequestWaiting", { name: "Orchard" })]]);
  });

  it("counts the Sessions of a new request, and reports a throw", async () => {
    const request = vi
      .spyOn(useKnowledgeStore(), "requestKnowledgeCandidates")
      .mockResolvedValueOnce({ outcome: "requested", request: { sourceSessionIds: ["a", "b"] } } as never)
      .mockRejectedValue(new Error("Offline."));
    const { requestCandidates } = useKnowledgeCandidates();
    await requestCandidates(project, "/orchard");
    expect(lastToast()).toEqual([t("knowledge.createdASynthesisRequestFor", { name: "Orchard", length: 2 })]);
    expect(request).toHaveBeenCalledWith("/orchard", "/orchard");
    await requestCandidates(project);
    expect(lastToast()).toEqual(["Offline.", "danger"]);
  });

  it("does not ask again while a request is in flight", async () => {
    vi.spyOn(useKnowledgeStore(), "candidateRequesting", "get").mockReturnValue(true);
    const request = vi.spyOn(useKnowledgeStore(), "requestKnowledgeCandidates");
    const cancel = vi.spyOn(useKnowledgeStore(), "cancelKnowledgeCandidateRequest");
    const { requestCandidates, cancelCandidateRequest, wasStoppedByUser } = useKnowledgeCandidates();
    await requestCandidates(project);
    await cancelCandidateRequest({ id: "r-busy" } as never);
    expect([request.mock.calls.length, cancel.mock.calls.length, wasStoppedByUser("r-busy")]).toEqual([0, 0, false]);
  });

  it.each([
    [{ outcome: "already_decided" }, true, "knowledge.thisCandidateHasAlreadyBeen"],
    [{ outcome: "skipped_source_voided" }, false, "knowledge.candidateSourceVoided"],
    [{ outcome: "not_found" }, false, "knowledge.candidateNotFound"],
    [{ outcome: "knowledge_candidate_decided" }, true, "knowledge.addedToKnowledge"],
  ] as const)("accepting: %j resolves %s", async (outcome, resolved, message) => {
    decide(outcome);
    expect(await useKnowledgeCandidates().acceptCandidate(candidate)).toBe(resolved);
    expect(lastToast()![0]).toBe(t(message));
  });

  it("sends one answer about a candidate at a time", async () => {
    let answer = (_: unknown): void => undefined;
    const write = vi
      .spyOn(useKnowledgeStore(), "decideKnowledgeCandidate")
      .mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    const { acceptCandidate, rejectCandidate, isDeciding } = useKnowledgeCandidates();
    const first = acceptCandidate(candidate);
    expect([isDeciding("c-1"), isDeciding("c-2")]).toEqual([true, false]);
    expect(await acceptCandidate(candidate)).toBe(false);
    expect(await rejectCandidate(candidate)).toBe(false);
    answer({ outcome: "skipped", reason: "No." });
    expect(await first).toBe(false);
    expect([write.mock.calls.length, isDeciding("c-1")]).toEqual([1, false]);
  });

  it("rejects only after a yes", async () => {
    const write = decide({ outcome: "knowledge_candidate_decided" });
    confirmAction.mockResolvedValueOnce(false);
    const { rejectCandidate } = useKnowledgeCandidates();
    expect(await rejectCandidate(candidate)).toBe(false);
    const named = t("recordMark.at", { name: candidate.title, time: formatDate(candidate.createdAt) });
    expect(confirmAction.mock.lastCall![0].message).toBe(t("knowledge.willNotBecomeKnowledgeAnd", { title: named }));
    expect(write).not.toHaveBeenCalled();
    expect(await rejectCandidate(candidate, "/orchard")).toBe(true);
    expect(write).toHaveBeenCalledWith({ candidateId: "c-1", decision: "reject", edits: undefined }, "/orchard");
    expect(lastToast()).toEqual([t("knowledge.candidateRejected")]);
  });

  it("saves an edited candidate and closes only when it was accepted", async () => {
    const write = decide({ outcome: "skipped", reason: "No." });
    const editor = useKnowledgeCandidates();
    await editor.saveCandidateEditor();
    editor.openCandidateEditor(candidate);
    editor.candidateForm.value.title = " ";
    await editor.saveCandidateEditor();
    expect(editor.candidateError.value).toBe(t("knowledge.titleAndBodyCannotBe"));
    expect(write).not.toHaveBeenCalled();
    editor.candidateForm.value.title = " Retry 2 ";
    editor.candidateForm.value.tags = "t, u,t";
    await editor.saveCandidateEditor();
    // What nobody changed is accepted as proposed: the server takes its own copy of it.
    expect(write.mock.calls[0]![0].edits).toEqual({ title: "Retry 2", tags: ["t", "u"] });
    expect(editor.candidateEditor.value).not.toBeNull();
    write.mockResolvedValue({ outcome: "knowledge_candidate_decided" } as never);
    await editor.saveCandidateEditor();
    expect(editor.candidateEditor.value).toBeNull();
    expect(editor.candidateSaving.value).toBe(false);
  });

  it("does not close the editor while saving", () => {
    const editor = useKnowledgeCandidates();
    editor.openCandidateEditor(candidate);
    editor.candidateSaving.value = true;
    editor.closeCandidateEditor();
    expect(editor.candidateEditor.value).not.toBeNull();
    editor.candidateSaving.value = false;
    editor.closeCandidateEditor();
    expect(editor.candidateEditor.value).toBeNull();
  });

  it("loads quietly on a refresh", () => {
    const load = vi.spyOn(useKnowledgeStore(), "loadCandidates").mockResolvedValue(undefined);
    const { loadCandidates, refreshCandidates } = useKnowledgeCandidates();
    void loadCandidates("/orchard");
    void refreshCandidates("/orchard");
    expect(load.mock.calls).toEqual([["/orchard"], ["/orchard", true]]);
  });
});
