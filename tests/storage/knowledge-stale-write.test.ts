/*
 * A person's write of a Knowledge record is stored <=> every field it rests on (`KNOWLEDGE_WRITE_BASIS`, and the
 * fields an edit writes over) is as their screen showed it. The key says whether it is the same operation, the fields
 * whether it is what was seen; both are asked of every write.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  KNOWLEDGE_WRITE_BASIS,
  type KnowledgeContent,
  type KnowledgeSeen,
  type UpdateKnowledgeByPersonInput,
} from "../../packages/core/src/index.js";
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
import { expectOutcome, rule, session, type World } from "../helpers/write-retry-flows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let world: World;
let knowledgeId: string;
let records = 0;

beforeAll(() => {
  const directory = makeTemporaryDirectory("work-intelligence-stale-write-");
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
function open({ given }: PersonWrite): KnowledgeSeen {
  given?.(world, knowledgeId);
  return seen(world, knowledgeId);
}

/** One change of each thing a person reads, none of them part of another. The status has tests of its own. */
const CHANGES = {
  kind: { kind: "pattern" },
  title: { title: "Rewritten elsewhere" },
  body: { body: "Rewritten elsewhere." },
  tags: { tags: ["fiction", "new"] },
  references: { references: ["docs/fiction.md"] },
  appliesTo: { appliesTo: ["src/elsewhere.ts"] },
} satisfies { [Field in Exclude<keyof KnowledgeContent, "status">]: Pick<KnowledgeContent, Field> };

it("rests on what the table of the REST document says", () => {
  const document = readFileSync(new URL("../../docs/rest-api.md", import.meta.url), "utf8");
  const documented = [...document.matchAll(/^\| [^|]+ \| `(confirm|status|convention)` \| ([^|]+) \|$/gm)].map(
    ([, judgement, fields]) => [judgement, [...fields!.matchAll(/`(\w+)`/g)].map(([, field]) => field)],
  );
  expect(Object.fromEntries(documented)).toEqual(KNOWLEDGE_WRITE_BASIS);
});

describe.each(PERSON_WRITES)("$name", (write) => {
  const changes = Object.entries(CHANGES);
  const related = changes.filter(([field]) => (write.basis as readonly string[]).includes(field));
  const beside = changes.filter((change) => !related.includes(change));

  it("is stored while the record is as it was shown", () => {
    const basedOn = open(write);
    expect(write.send(world.store, target(), { basedOn })).toMatchObject({ outcome: "knowledge_updated" });
  });

  it.each(related)("is not stored once another tab changed the %s, and answers the record as it is", (_, change) => {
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

  if (beside.length)
    it.each(beside)("is stored after another tab changed the %s, which it does not rest on", (_, change) => {
      const basedOn = open(write);
      elsewhere(world, knowledgeId, change);
      expect(write.send(world.store, target(), { basedOn })).toMatchObject({ outcome: "knowledge_updated" });
      expect(shown(world, knowledgeId)).toMatchObject(change);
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

  it("stands behind the words of a record archived meanwhile, which stays archived", () => {
    const basedOn = seen(world, knowledgeId);
    elsewhere(world, knowledgeId, { status: "archived" });
    expect(confirm({ basedOn })).toMatchObject({ outcome: "knowledge_updated", knowledge: { status: "archived" } });
  });

  it.each([
    { says: "the reports it read", seenContradictions: [] as string[] },
    { says: "nothing of any report", seenContradictions: undefined },
  ])("that says $says settles none that arrived after it was read", ({ seenContradictions }) => {
    const basedOn = seen(world, knowledgeId);
    session(world, `against ${knowledgeId}`, 2, { contradictedKnowledgeIds: [knowledgeId] });
    expect(confirm({ basedOn, seenContradictions })).toMatchObject({
      outcome: "knowledge_updated",
      knowledge: { review: { reason: "contradicted" } },
    });
    expect(shown(world, knowledgeId).review).toMatchObject({ reason: "contradicted" });
  });
});

describe.each([
  { asks: "archive", from: "active", to: "archived" },
  { asks: "restore", from: "archived", to: "active" },
] as const)("to $asks a record somebody else has just dealt with", ({ from, to }) => {
  const change = (says: object) => world.store.updateKnowledgeByPerson({ ...target(), status: to, ...says });

  it("changes nothing when it is sent again after they changed their mind", () => {
    if (from === "archived") elsewhere(world, knowledgeId, { status: from });
    const says = { basedOn: seen(world, knowledgeId), operationId: randomUUID() };
    elsewhere(world, knowledgeId, { status: to });
    expect(change(says)).toMatchObject({ outcome: "version_conflict", knowledge: { status: to } });
    elsewhere(world, knowledgeId, { status: from });
    const landed = change(says);
    elsewhere(world, knowledgeId, { status: from });
    const before = database();
    expect([landed.outcome, change(says)]).toMatchObject(["knowledge_updated", { duplicate: true }]);
    expect(database()).toEqual(before);
  });
});

/** No write of one's own says the same as an answer that wrote nothing, so no key tells its second sending. */
describe.each([
  { asks: "set", confirmed: true },
  { asks: "take away", confirmed: false },
])("to $asks a mark that somebody else has just dealt with", ({ confirmed }) => {
  const mark = (to: boolean, says: object = {}) =>
    world.store.setKnowledgeConvention({ ...target(), confirmed: to, ...says });
  const marked = () => Boolean(shown(world, knowledgeId).conventionConfirmedAt);

  beforeEach(() => {
    if (!confirmed) mark(true);
  });

  it("changes nothing when it is sent again after they changed their mind", () => {
    const says = { basedOn: seen(world, knowledgeId), operationId: randomUUID() };
    mark(confirmed);
    const first = mark(confirmed, says);
    mark(!confirmed);
    const before = database();
    const again = mark(confirmed, says);
    expect(database()).toEqual(before);
    expect(marked()).toBe(!confirmed);
    expect([first.outcome, again.outcome]).toEqual(["version_conflict", "version_conflict"]);
  });

  it("is refused after they did it and undid it, though the record looks as it did", () => {
    const basedOn = seen(world, knowledgeId);
    mark(confirmed);
    mark(!confirmed);
    expect(mark(confirmed, { basedOn, operationId: randomUUID() })).toMatchObject({ outcome: "version_conflict" });
    expect(marked()).toBe(!confirmed);
  });

  it("changes nothing when it asks for what the screen already showed, however often it is sent", () => {
    mark(confirmed);
    const says = { basedOn: seen(world, knowledgeId), operationId: randomUUID() };
    expect(mark(confirmed, says)).toMatchObject({ outcome: "knowledge_updated" });
    mark(!confirmed);
    expect(mark(confirmed, says)).toMatchObject({ outcome: "version_conflict" });
    expect(marked()).toBe(!confirmed);
  });

  it("is stored for somebody who read the record again", () => {
    mark(confirmed);
    mark(!confirmed);
    const says = { basedOn: seen(world, knowledgeId), operationId: randomUUID() };
    expect(mark(confirmed, says)).toMatchObject({ outcome: "knowledge_updated" });
    expect(marked()).toBe(confirmed);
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

  it("that also archives rests on the words it archives", () => {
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
