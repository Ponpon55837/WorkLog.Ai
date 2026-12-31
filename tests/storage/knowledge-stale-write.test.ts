/*
 * A person's write of a Knowledge record is stored <=> the record still holds what their screen showed: everything a
 * person reads of it for a judgement, the fields written over for an edit. The key says whether it is the same
 * operation, the content whether it is the version seen; both are asked of every write.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { KnowledgeContent, UpdateKnowledgeByPersonInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import {
  elsewhere,
  FORM,
  PERSON_WRITES,
  seen,
  shown,
  UNRELATED,
  type PersonWrite,
} from "../helpers/stale-write-cases.js";
import { expectOutcome, rule, type World } from "../helpers/write-retry-flows.js";

let world: World;
let knowledgeId: string;
let records = 0;

beforeAll(() => {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-stale-write-"));
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const { id: projectId } = store.addProject("Fictional orchard", root);
  store.updateProject(projectId, { status: "tracked" });
  buildProjections(store);
  world = { store, root, projectId, directory };
});

beforeEach(() => {
  knowledgeId = anotherRecord();
});

// A project holds five conventions, and an archive takes the mark away.
afterEach(() => {
  elsewhere(world, knowledgeId, { status: "archived" });
});

afterAll(() => {
  world.store.close();
  rmSync(world.directory, { recursive: true, force: true });
});

/** The same words under a key of its own, so every test has a record nothing has touched. */
function anotherRecord(): string {
  records += 1;
  const input = { ...rule(world, "kept"), idempotencyKey: `kept-${records}` };
  return expectOutcome(world.store.recordKnowledge(input, "agent"), "knowledge_recorded").knowledge.id;
}

/** Records what takes the record's place, which archives it. */
function replaced(): string {
  records += 1;
  const input = { ...rule(world, "newer", { supersedesId: knowledgeId }), idempotencyKey: `newer-${records}` };
  return expectOutcome(world.store.recordKnowledge(input, "agent"), "knowledge_recorded").knowledge.id;
}

const target = () => ({ projectRoot: world.root, knowledgeId });
const database = () => fingerprintConnection(world.store.databaseHandle);
const count = (sql: string) => (world.store.databaseHandle.prepare(sql).get(knowledgeId) as { n: number }).n;
const confirmations = () =>
  count("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE knowledge_id = ? AND kind = 'manual_confirm'");
const audits = () => count("SELECT COUNT(*) AS n FROM knowledge_audit WHERE knowledge_id = ?");

/** The record as the write finds it, and what the person saw of it. */
function open({ given }: PersonWrite): KnowledgeContent {
  given?.(world, knowledgeId);
  return seen(world, knowledgeId);
}

/** One change of each thing a person reads, none of them part of another. */
const CHANGES: ReadonlyArray<[string, Partial<KnowledgeContent>]> = [
  ["kind", { kind: "pattern" }],
  ["title", { title: "Rewritten elsewhere" }],
  ["body", { body: "Rewritten elsewhere." }],
  ["tags", { tags: ["fiction", "new"] }],
  ["references", { references: ["docs/fiction.md"] }],
  ["appliesTo", { appliesTo: ["src/elsewhere.ts"] }],
];

describe.each(PERSON_WRITES)("$name", (write) => {
  it("is stored while the record is as it was shown", () => {
    const basedOn = open(write);
    expect(write.send(world.store, target(), { basedOn })).toMatchObject({ outcome: "knowledge_updated" });
  });

  it.each(CHANGES)("is not stored once another tab changed the %s, and answers the record as it is", (_, change) => {
    const basedOn = open(write);
    elsewhere(world, knowledgeId, change);
    const before = database();
    const answer = write.send(world.store, target(), { basedOn, operationId: randomUUID() });
    expect(answer).toMatchObject({ outcome: "version_conflict", knowledge: { id: knowledgeId, ...change } });
    expect(database()).toEqual(before);
    expect(write.send(world.store, target(), { basedOn: seen(world, knowledgeId) })).toMatchObject({
      outcome: "knowledge_updated",
    });
  });

  it.each(UNRELATED)("is stored after what the person read stayed the same: $name", ({ change }) => {
    const basedOn = open(write);
    change(world, knowledgeId);
    expect(write.send(world.store, target(), { basedOn })).toMatchObject({ outcome: "knowledge_updated" });
  });

  it("is stored once when it is sent twice, also after the record changed again", () => {
    const says = { basedOn: open(write), operationId: randomUUID() };
    const first = write.send(world.store, target(), says);
    expect(first).toMatchObject({ outcome: "knowledge_updated" });
    expect(first).not.toHaveProperty("duplicate");
    let before = database();
    expect(write.send(world.store, target(), says)).toMatchObject({ outcome: "knowledge_updated", duplicate: true });
    expect(database()).toEqual(before);
    elsewhere(world, knowledgeId, { body: "Written after it." });
    before = database();
    expect(write.send(world.store, target(), says)).toMatchObject({
      outcome: "knowledge_updated",
      duplicate: true,
      knowledge: { body: "Written after it." },
    });
    expect(database()).toEqual(before);
  });

  it("refuses its key for another write, and for another record", () => {
    const operationId = randomUUID();
    write.send(world.store, target(), { basedOn: open(write), operationId });
    const elsewhereId = anotherRecord();
    write.given?.(world, elsewhereId);
    const before = database();
    expect(write.other(world.store, target(), { operationId })).toMatchObject({ outcome: "idempotency_conflict" });
    const second = { ...target(), knowledgeId: elsewhereId };
    expect(write.send(world.store, second, { operationId })).toMatchObject({ outcome: "idempotency_conflict" });
    expect(database()).toEqual(before);
    elsewhere(world, elsewhereId, { status: "archived" });
  });

  it("is stored without a word of what was seen, as a page without its version is", () => {
    open(write);
    elsewhere(world, knowledgeId, { body: "Rewritten elsewhere." });
    expect(write.send(world.store, target(), {})).toMatchObject({ outcome: "knowledge_updated" });
  });
});

describe("a confirmation", () => {
  const confirm = (says: object) => world.store.updateKnowledgeByPerson({ ...target(), confirm: true, ...says });

  it("leaves one row when it is sent twice, and a second one when the person confirms again", () => {
    const says = { basedOn: seen(world, knowledgeId), operationId: randomUUID() };
    const rows = audits();
    confirm(says);
    confirm(says);
    expect([confirmations(), audits() - rows]).toEqual([1, 1]);
    confirm({ ...says, operationId: randomUUID() });
    expect([confirmations(), audits() - rows]).toEqual([2, 2]);
  });

  it("gives an unseen version no confirmation, under a new key too", () => {
    const basedOn = seen(world, knowledgeId);
    elsewhere(world, knowledgeId, { body: "Rewritten elsewhere." });
    confirm({ basedOn, operationId: randomUUID() });
    confirm({ basedOn, operationId: randomUUID() });
    expect(shown(world, knowledgeId).lastConfirmedAt).toBeUndefined();
    expect(confirmations()).toBe(0);
  });

  it("is not stored for a record archived meanwhile", () => {
    const basedOn = seen(world, knowledgeId);
    elsewhere(world, knowledgeId, { status: "archived" });
    expect(confirm({ basedOn })).toMatchObject({ outcome: "version_conflict", knowledge: { status: "archived" } });
  });
});

describe("an edit", () => {
  let opened: KnowledgeContent;
  const edit = (change: Partial<UpdateKnowledgeByPersonInput>) =>
    world.store.updateKnowledgeByPerson({ ...target(), basedOn: opened, ...change });

  beforeEach(() => {
    opened = seen(world, knowledgeId);
  });

  it("of the title alone writes over no body, so a new body does not stop it", () => {
    elsewhere(world, knowledgeId, { body: "Rewritten elsewhere.", tags: ["new"] });
    expect(edit({ title: "Rule, renamed" })).toMatchObject({
      outcome: "knowledge_updated",
      knowledge: { title: "Rule, renamed", body: "Rewritten elsewhere.", tags: ["new"] },
    });
  });

  it("that leaves the status alone is stored on a record archived meanwhile, which stays archived", () => {
    elsewhere(world, knowledgeId, { status: "archived" });
    expect(edit(FORM)).toMatchObject({ outcome: "knowledge_updated", knowledge: { status: "archived" } });
  });

  it("that also archives judges the whole record", () => {
    elsewhere(world, knowledgeId, { body: "Rewritten elsewhere." });
    expect(edit({ title: "Rule, renamed", status: "archived" })).toMatchObject({ outcome: "version_conflict" });
  });

  it("restores no record whose successor is in force, whether it says what was seen or not", () => {
    const successor = replaced();
    const refused = { outcome: "rejected", reason: "superseded_by_active", successorId: successor };
    expect(edit({ status: "active", basedOn: seen(world, knowledgeId) })).toMatchObject(refused);
    expect(world.store.updateKnowledgeByPerson({ ...target(), status: "active" })).toMatchObject(refused);
    elsewhere(world, successor, { status: "archived" });
  });

  it("says a stale write is stale before it says a replaced record cannot be restored", () => {
    const successor = replaced();
    const basedOn = seen(world, knowledgeId);
    elsewhere(world, knowledgeId, { body: "Rewritten elsewhere." });
    expect(edit({ status: "active", basedOn })).toMatchObject({ outcome: "version_conflict" });
    elsewhere(world, successor, { status: "archived" });
  });
});
