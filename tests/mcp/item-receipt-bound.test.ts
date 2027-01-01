import { describe, expect, it } from "vitest";
import { ID_RULE } from "../../apps/mcp/src/agent-form.js";
import {
  ITEM_RECEIPT_BOUNDS,
  toDiagramReceipt,
  toEvidenceReceipt,
  toEvidenceVoidReceipt,
  toKnowledgeRecordReceipt,
  toKnowledgeUpdateReceipt,
} from "../../apps/mcp/src/item-receipt.js";
import { STRUCTURED_EXTRA } from "../../apps/mcp/src/receipt-blocks.js";
import { textResult } from "../../apps/mcp/src/result.js";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { times, wide, type World } from "./write-receipt-bounds/harness.js";
import {
  AROUND,
  AT,
  EVERY_KIND,
  FULL_ID,
  IMPORTED,
  MOST,
  SERVER,
  SKIPPED,
  SKIPPED_RECEIPT,
  WIDE_ID,
  database,
  outcomeBounds,
  type Any,
} from "./write-receipt-bounds/outcome-bounds.js";

// The receipts of evidence, diagrams and Knowledge items:
//   R1  max(T, S) ≤ bound(shape) ≤ AGENT_ANSWER_CHARACTERS, for every stored value
//   R2  every outcome has a shape    R4  what is left out is marked    R6  a request sent again answers alike

const { largest, opened, call, made } = outcomeBounds(ITEM_RECEIPT_BOUNDS);

const NOT_FOUND_RECEIPT = { outcome: "not_found", idRule: ID_RULE, server: SERVER };
const REFUSALS = [
  [SKIPPED, SKIPPED_RECEIPT],
  [{ outcome: "not_found", reason: IMPORTED, id: WIDE_ID }, NOT_FOUND_RECEIPT],
] as Array<[any, Any]>;
const SECRET = `sk-${"a".repeat(40)}`;

const knowledgeArgs = (world: World, key: string, more: Any = {}) => ({
  projectRoot: world.root,
  idempotencyKey: key,
  kind: "decision",
  title: wide(300),
  body: `${SECRET} ${wide(19_000)}`,
  tags: times(30, (tag) => `${tag}${wide(78)}`),
  references: times(30, (index) => `docs/${index}`),
  ...more,
});

/** A text of 30,000 escapes in every text column of a row, under an id only an import can bring. */
function imported(world: World, table: string, columns: readonly string[], id: string): void {
  const db = database(world);
  db.exec("PRAGMA foreign_keys = OFF");
  const texts = columns.map((column) => `${column} = @long`).join(", ");
  db.prepare(`UPDATE ${table} SET ${texts}, id = @wide WHERE id = @id`).run({ long: IMPORTED, wide: WIDE_ID, id });
  db.exec("PRAGMA foreign_keys = ON");
}

describe("static bounds", () => {
  it("every outcome of every operation is within one Agent answer", () => {
    console.info(`Item receipt bounds (characters): ${JSON.stringify(ITEM_RECEIPT_BOUNDS)}`);
    expect(ITEM_RECEIPT_BOUNDS).toEqual({
      work_void_evidence: { evidence_void_updated: 718, not_found: 233, skipped: 253 },
      work_attach_evidence: {
        evidence_attached: 714,
        evidence_voided: 357,
        idempotency_conflict: 176,
        not_found: 233,
        skipped: 253,
      },
      work_attach_diagram: {
        diagram_attached: 711,
        diagram_voided: 354,
        idempotency_conflict: 176,
        not_found: 233,
        skipped: 253,
      },
      work_record_knowledge: {
        knowledge_recorded: 1031,
        idempotency_conflict: 176,
        not_found: 233,
        rejected: 684,
        skipped: 253,
      },
      work_update_knowledge: { knowledge_updated: 1390, rejected: 797, not_found: 233, skipped: 253 },
    });
    for (const outcomes of Object.values(ITEM_RECEIPT_BOUNDS)) {
      expect(Math.max(...Object.values(outcomes))).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    }
  });

  it("no receipt has a session, so structuredContent adds nothing to the bound", () => {
    expect(STRUCTURED_EXTRA).toBeGreaterThan(0);
    const receipt = toEvidenceReceipt(
      { outcome: "evidence_attached", duplicate: false, evidence: { id: FULL_ID, capturedAt: AT } } as any,
      AROUND,
    );
    expect(textResult(receipt).structuredContent).toBeUndefined();
  });
});

describe("evidence", () => {
  const operations = [
    ["work_attach_evidence", "evidence_attached", toEvidenceReceipt],
    ["work_void_evidence", "evidence_void_updated", toEvidenceVoidReceipt],
  ] as const;

  it.each(operations)("%s writes every leaf at its widest, and no text of the record", (operation, outcome, form) => {
    const evidence = {
      id: FULL_ID,
      sessionId: WIDE_ID,
      kind: IMPORTED,
      reference: IMPORTED,
      summary: IMPORTED,
      capturedAt: AT,
      voided: { at: AT, reason: IMPORTED },
    };
    const result = { outcome, duplicate: false, evidence, redactions: EVERY_KIND } as any;
    const receipt = made(operation, form(result, AROUND));
    expect(receipt).toEqual({
      outcome,
      duplicate: false,
      evidence: { id: FULL_ID, capturedAt: AT, voidedAt: AT },
      redactions: EVERY_KIND,
      server: SERVER,
    });
    // The widest answer but for the mark that takes the id's place.
    const bound = (ITEM_RECEIPT_BOUNDS[operation] as Record<string, number>)[outcome]!;
    expect(bound - JSON.stringify(receipt).length).toBe(`,"idOmitted":"too_wide"`.length);
    const odd = { ...evidence, id: WIDE_ID, capturedAt: IMPORTED, voided: { at: IMPORTED } };
    expect(made(operation, form({ ...result, evidence: odd }, AROUND)).evidence).toEqual({
      idOmitted: "too_wide",
      capturedAt: "other",
      voidedAt: "other",
    });
    for (const [refusal, expected] of REFUSALS) expect(made(operation, form(refusal, AROUND))).toEqual(expected);
  });

  it("holds over an imported record, and says the same of the request sent again", async () => {
    const world = await opened();
    const sessionId = world.seedSession("evidence").id;
    const args = { sessionId, kind: wide(80), reference: wide(1_000), summary: `${SECRET} ${wide(1_900)}` };
    const first = await call(world, "work_attach_evidence", args);
    expect(first).toMatchObject({ duplicate: false, redactions: { total: 1, byKind: { openai_token: 1 } } });
    const again = await call(world, "work_attach_evidence", args);
    expect(again).toMatchObject({ duplicate: true, evidence: first.evidence });
    const evidenceId = first.evidence.id;
    const stored = world.store.getSessionDetail(sessionId)!.evidence.find((item) => item.id === evidenceId)!;
    expect(first.evidence).toEqual({ id: evidenceId, capturedAt: stored.capturedAt });
    // What the receipt leaves out is read with work_get_session.
    expect(stored).toMatchObject({ kind: args.kind, reference: args.reference });

    const voiding = { evidenceId, voided: true, reason: wide(1_000) };
    const voided = await call(world, "work_void_evidence", voiding);
    expect(voided).toMatchObject({ duplicate: false, evidence: { id: evidenceId, voidedAt: expect.any(String) } });
    expect(await call(world, "work_void_evidence", voiding)).toEqual({ ...voided, duplicate: true });
    const refused = await call(world, "work_attach_evidence", { ...args, summary: "Another text." });
    expect(refused).toEqual({ outcome: "evidence_voided", evidence: voided.evidence, server: first.server });
    const correction = { ...args, summary: "Another text.", correctsVoidedAt: voided.evidence.voidedAt };
    const corrected = await call(world, "work_attach_evidence", correction);
    const live = { outcome: "evidence_attached", evidence: first.evidence, server: first.server };
    expect(corrected).toEqual({ ...live, duplicate: false });
    expect(await call(world, "work_attach_evidence", correction)).toEqual({ ...live, duplicate: true });
    expect((await call(world, "work_void_evidence", voiding)).duplicate).toBe(false);
    expect((await call(world, "work_void_evidence", { evidenceId, voided: false })).evidence).toEqual(first.evidence);

    imported(world, "evidence", ["reference", "summary", "kind"], evidenceId);
    const wideOne = await call(world, "work_void_evidence", { evidenceId: WIDE_ID, voided: true, reason: "Wrong" });
    expect(wideOne.evidence).toMatchObject({ idOmitted: "too_wide", capturedAt: stored.capturedAt });
    expect(wideOne.evidence).not.toHaveProperty("id");
    expect(await call(world, "work_void_evidence", { evidenceId: "none", voided: false })).toMatchObject({
      outcome: "not_found",
      idRule: ID_RULE,
    });
    expect(await call(world, "work_attach_evidence", { ...args, sessionId: WIDE_ID })).toMatchObject({
      outcome: "not_found",
    });
    world.store.updateProject(world.projectId, { status: "paused" });
    const paused = { outcome: "skipped", projectStatus: "paused" };
    expect(await call(world, "work_attach_evidence", args)).toMatchObject(paused);
    expect(await call(world, "work_void_evidence", { evidenceId: WIDE_ID, voided: false })).toMatchObject(paused);
  });
});

describe("work_attach_diagram", () => {
  const source = JSON.stringify({ version: 1, nodes: [{ id: "a", label: "A", description: "x".repeat(1_000) }] });

  it("writes every leaf at its widest, and no source", () => {
    const diagram = { id: FULL_ID, title: IMPORTED, source: IMPORTED, createdAt: AT, voided: { at: AT } };
    const result = { outcome: "diagram_attached", duplicate: false, diagram, redactions: EVERY_KIND } as any;
    const receipt = made("work_attach_diagram", toDiagramReceipt(result, AROUND));
    expect(receipt).toEqual({
      outcome: "diagram_attached",
      duplicate: false,
      diagram: { id: FULL_ID, createdAt: AT, voidedAt: AT },
      redactions: EVERY_KIND,
      server: SERVER,
    });
    expect(ITEM_RECEIPT_BOUNDS.work_attach_diagram.diagram_attached - JSON.stringify(receipt).length).toBe(
      `,"idOmitted":"too_wide"`.length,
    );
    const odd = { ...diagram, id: WIDE_ID, createdAt: IMPORTED, voided: { at: "" } };
    expect(made("work_attach_diagram", toDiagramReceipt({ ...result, diagram: odd }, AROUND)).diagram).toEqual({
      idOmitted: "too_wide",
      createdAt: "other",
      voidedAt: "other",
    });
    for (const [refusal, expected] of REFUSALS) {
      expect(made("work_attach_diagram", toDiagramReceipt(refusal, AROUND))).toEqual(expected);
    }
  });

  it("holds over an imported record, and names each refusal", async () => {
    const world = await opened();
    const sessionId = world.seedSession("diagram").id;
    const args = {
      sessionId,
      idempotencyKey: "one",
      title: `${wide(100)} ${SECRET}`,
      kind: "architecture",
      formatVersion: 1,
      source,
    };
    const first = await call(world, "work_attach_diagram", args);
    expect(first).toMatchObject({ outcome: "diagram_attached", duplicate: false, redactions: { total: 1 } });
    const again = await call(world, "work_attach_diagram", args);
    expect(again).toMatchObject({ duplicate: true, diagram: first.diagram });
    const [stored] = world.store.getSessionDetail(sessionId)!.diagrams;
    expect(first.diagram).toEqual({ id: stored!.id, createdAt: stored!.createdAt });
    // What the receipt leaves out is read with work_get_session.
    expect(JSON.parse(stored!.source)).toMatchObject({ nodes: [{ id: "a" }] });
    world.store.setDiagramVoid({ diagramId: stored!.id, voided: true, reason: "Wrong flow." });
    expect(await call(world, "work_attach_diagram", args)).toEqual({
      outcome: "diagram_voided",
      diagram: { ...first.diagram, voidedAt: expect.any(String) },
      server: first.server,
    });
    world.store.setDiagramVoid({ diagramId: stored!.id, voided: false });
    expect(await call(world, "work_attach_diagram", { ...args, title: "Another" })).toMatchObject({
      outcome: "idempotency_conflict",
    });
    database(world).exec("PRAGMA foreign_keys = OFF");
    database(world).prepare("UPDATE session_diagrams SET id = ? WHERE id = ?").run(WIDE_ID, stored!.id);
    const wideOne = await call(world, "work_attach_diagram", args);
    expect(wideOne.diagram).toEqual({ idOmitted: "too_wide", createdAt: stored!.createdAt });
    expect(await call(world, "work_attach_diagram", { ...args, sessionId: "none" })).toMatchObject({
      outcome: "not_found",
    });
    world.store.updateProject(world.projectId, { status: "ignored" });
    expect(await call(world, "work_attach_diagram", args)).toMatchObject({ projectStatus: "ignored" });
  });
});

describe("Knowledge", () => {
  const WARNINGS = [
    "supersedes_not_found",
    "convention_withdrawn",
    "applies_to_broad",
    "breadth_unchecked",
    "contradictions_not_named",
  ] as const;
  const knowledge = {
    id: FULL_ID,
    status: "archived",
    title: IMPORTED,
    body: IMPORTED,
    createdAt: AT,
    updatedAt: AT,
    lastConfirmedAt: AT,
    forkedWith: { sourceId: WIDE_ID, ids: [WIDE_ID], total: 1 },
  };
  const written = {
    duplicate: false,
    knowledge,
    warnings: WARNINGS.map(() => IMPORTED),
    warningCodes: [...WARNINGS],
    appliesToBreadth: { share: 0.123, sessions: MOST, windowLimit: MOST, broad: false },
    redactions: EVERY_KIND,
  };
  const receiptOf = {
    knowledge: { id: FULL_ID, status: "archived", createdAt: AT, updatedAt: AT, lastConfirmedAt: AT, forked: true },
    appliesToBreadth: written.appliesToBreadth,
    redactions: EVERY_KIND,
    server: SERVER,
  };

  it("writes every leaf at its widest, and no text of the record", () => {
    const recorded = { outcome: "knowledge_recorded", ...written } as any;
    const record = made("work_record_knowledge", toKnowledgeRecordReceipt({ supersedesId: "x" }, recorded, AROUND));
    expect(record).toEqual({
      outcome: "knowledge_recorded",
      duplicate: false,
      warnings: [...WARNINGS],
      ...receiptOf,
    });
    const idOmitted = `,"idOmitted":"too_wide"`.length;
    const unreadable = `,"unreadable":9999999`.length;
    expect(ITEM_RECEIPT_BOUNDS.work_record_knowledge.knowledge_recorded - JSON.stringify(record).length).toBe(
      idOmitted + unreadable,
    );
    const updated = { outcome: "knowledge_updated", ...written } as any;
    expect(made("work_update_knowledge", toKnowledgeUpdateReceipt(updated, AROUND))).toEqual({
      outcome: "knowledge_updated",
      warnings: WARNINGS.slice(1),
      ...receiptOf,
    });
  });

  it("marks an id too wide, and a status, a time or a warning it does not know", () => {
    const odd = {
      ...knowledge,
      id: WIDE_ID,
      status: IMPORTED,
      createdAt: IMPORTED,
      updatedAt: "2026-06-01",
      lastConfirmedAt: "",
    };
    const result = { outcome: "knowledge_updated", knowledge: odd, warningCodes: [IMPORTED] } as any;
    const receipt = made("work_update_knowledge", toKnowledgeUpdateReceipt(result, AROUND));
    expect(receipt.knowledge).toEqual({
      idOmitted: "too_wide",
      status: "other",
      createdAt: "other",
      updatedAt: "other",
      lastConfirmedAt: "other",
      forked: true,
    });
    expect(receipt).not.toHaveProperty("warnings");
  });

  it("says only the code for a key that holds other content", () => {
    const conflict = { outcome: "idempotency_conflict" as const, reason: IMPORTED };
    const said = { outcome: "idempotency_conflict", server: SERVER };
    expect(made("work_record_knowledge", toKnowledgeRecordReceipt({}, conflict, AROUND))).toEqual(said);
    expect(made("work_attach_evidence", toEvidenceReceipt(conflict, AROUND))).toEqual(said);
  });

  it("each refusal has its own shape", () => {
    for (const [refusal, expected] of REFUSALS) {
      expect(made("work_record_knowledge", toKnowledgeRecordReceipt({}, refusal, AROUND))).toEqual(expected);
      expect(made("work_update_knowledge", toKnowledgeUpdateReceipt(refusal, AROUND))).toEqual(expected);
    }
    const rejected = (successorId: string) =>
      made(
        "work_update_knowledge",
        toKnowledgeUpdateReceipt(
          { outcome: "rejected", reason: "superseded_by_active", knowledgeId: WIDE_ID, successorId },
          AROUND,
        ),
      );
    const said = { outcome: "rejected", reason: "superseded_by_active", server: SERVER };
    const refused = {
      outcome: "rejected",
      reason: "overturned_by_person",
      knowledgeId: FULL_ID,
      fix: wide(400),
    } as const;
    expect(made("work_record_knowledge", toKnowledgeRecordReceipt({}, refused, AROUND))).toMatchObject({
      knowledgeId: FULL_ID,
    });
    expect(made("work_update_knowledge", toKnowledgeUpdateReceipt(refused, AROUND))).toMatchObject({
      knowledgeId: FULL_ID,
    });
    expect(rejected(FULL_ID)).toEqual({ ...said, successorId: FULL_ID });
    expect(rejected(WIDE_ID)).toEqual({ ...said, successorIdOmitted: "too_wide" });
  });

  it("holds over an imported record, and says the same of the request sent again", async () => {
    const world = await opened();
    const args = knowledgeArgs(world, "one", { supersedesId: wide(200) });
    const first = await call(world, "work_record_knowledge", args);
    expect(first).toMatchObject({ duplicate: false, warnings: ["supersedes_not_found"], redactions: { total: 1 } });
    const again = await call(world, "work_record_knowledge", args);
    // The request sent again masks nothing new, so only that count is not repeated.
    const { redactions: _masked, ...facts } = first;
    expect(again).toMatchObject({ ...facts, duplicate: true });

    const knowledgeId = first.knowledge.id;
    const update = { projectRoot: world.root, knowledgeId, body: wide(20_000), title: wide(300) };
    const updated = await call(world, "work_update_knowledge", update);
    const history = world.store.getKnowledgeHistory({ projectRoot: world.root, knowledgeId });
    if (history.outcome !== "knowledge_history") throw new Error(history.outcome);
    // What the receipt leaves out is read with work_get_knowledge_history.
    expect(history.history.items[0]!.after).toMatchObject({ title: update.title, body: update.body });
    expect(updated.knowledge).toMatchObject({ id: knowledgeId, status: "active" });

    imported(world, "knowledge", ["title", "body"], knowledgeId);
    const wideOne = await call(world, "work_update_knowledge", { ...update, knowledgeId: WIDE_ID, tags: ["new"] });
    expect(wideOne.knowledge).toMatchObject({ idOmitted: "too_wide", status: "active" });
    expect(wideOne.knowledge).not.toHaveProperty("id");
    const successor = await call(world, "work_record_knowledge", {
      ...knowledgeArgs(world, "two"),
      supersedesId: WIDE_ID,
    });
    expect(successor).not.toHaveProperty("warnings");
    const restore = { projectRoot: world.root, knowledgeId: WIDE_ID, status: "active" };
    expect(await call(world, "work_update_knowledge", restore)).toMatchObject({
      outcome: "rejected",
      reason: "superseded_by_active",
      successorId: successor.knowledge.id,
    });
    expect(await call(world, "work_update_knowledge", { ...restore, knowledgeId: "none" })).toMatchObject({
      outcome: "not_found",
    });
    world.store.updateProject(world.projectId, { status: "paused" });
    const paused = { outcome: "skipped", projectStatus: "paused" };
    expect(await call(world, "work_update_knowledge", restore)).toMatchObject(paused);
    expect(await call(world, "work_record_knowledge", args)).toMatchObject(paused);
  });

  it("the codes name the sentences the REST API reads, in the same order", async () => {
    const world = await opened();
    const rule = world.store.recordKnowledge(
      {
        projectRoot: world.root,
        idempotencyKey: "rule",
        kind: "pattern",
        title: "Rule",
        body: "Synthetic.",
      },
      "agent",
    );
    if (rule.outcome !== "knowledge_recorded") throw new Error(rule.outcome);
    const { id } = rule.knowledge;
    world.store.setKnowledgeConvention({ knowledgeId: id, projectRoot: world.root, confirmed: true });
    for (const index of times(12, (value) => value)) world.seedSession(`s${index}`, { changedFiles: ["src/a.ts"] });
    const read = world.store.getKnowledgeHistory({ knowledgeId: id, view: "current" });
    if (read.outcome !== "knowledge_current") throw new Error(read.outcome);
    // A convention is replaced only with the state that was read.
    const review = { seen: read.seen, reason: "Synthetic." };
    const args = knowledgeArgs(world, "next", { supersedesId: id, appliesTo: ["src/**"], review });
    const receipt = await call(world, "work_record_knowledge", args);
    expect(receipt.warnings).toEqual(["convention_withdrawn", "applies_to_broad"]);
    const direct = world.store.updateKnowledge(
      {
        projectRoot: world.root,
        knowledgeId: receipt.knowledge.id,
        appliesTo: ["src/**", "src/a.ts"],
      },
      "agent",
    );
    expect(direct).toMatchObject({
      warnings: [expect.stringContaining("Narrow it")],
      warningCodes: ["applies_to_broad"],
    });
  });
});

describe("measured", () => {
  it("prints the largest answer of each outcome", () => {
    console.info(`Item receipt sizes (characters): ${JSON.stringify(largest)}`);
    expect(Object.keys(largest).sort()).toEqual(
      Object.entries(ITEM_RECEIPT_BOUNDS)
        .flatMap(([operation, outcomes]) => Object.keys(outcomes).map((outcome) => `${operation} ${outcome}`))
        .sort(),
    );
  });
});
