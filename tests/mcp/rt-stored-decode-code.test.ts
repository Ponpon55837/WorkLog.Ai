/*
 * Attacks on a stored JSON text that nobody can read. The rule, for the record that holds it and every public call
 * that reads, writes or carries it, then and later:
 *
 *   it takes away only itself; it is never said to be absent or 0; what depends on it does not move on and says so;
 *   its text is not overwritten unseen, and is gone with its record; a side that can be read is the one that is used
 *
 * `it` holds a finding by its number; the other tests are attacks that found nothing.
 */
import { describe, expect, it } from "vitest";
import {
  carry,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";
import { buildProjections } from "../helpers/build-projections.js";
import { at, section, setup } from "../helpers/page-machines.js";
import { reportWorksWorld } from "../helpers/report-works-fixture.js";
import { readKnowledgeRevision } from "../../packages/storage/src/agent-decision-order.js";

const BAD = '{"broken": zebracorn';
const MONTH = "period=month&date=2030-01-01&timeZone=UTC";
const FILE = "src/gate.ts";

const write = (c: EntryComputer, column: string, text: string, where = "1") => {
  const [table, name] = column.split(".");
  return Number(c.store.databaseHandle.prepare(`UPDATE ${table} SET ${name} = ? WHERE ${where}`).run(text).changes);
};
const damage = (c: EntryComputer, column: string, where?: string) => {
  expect(write(c, column, BAD, where), column).toBeGreaterThan(0);
};

/** Every column that holds the bad text. */
function holders({ store: { databaseHandle: db } }: EntryComputer): string[] {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB '*_fts*'").all();
  return tables.flatMap(({ name }) => {
    const rows = db.prepare(`SELECT * FROM "${String(name)}"`).all();
    const held = rows.flatMap((row) =>
      Object.keys(row).filter((column) => typeof row[column] === "string" && row[column].includes("zebracorn")),
    );
    return [...new Set(held)].map((column) => `${String(name)}.${column}`);
  });
}

/** A second computer that took everything `from` holds. */
async function second(from: EntryComputer): Promise<EntryComputer> {
  const to = await entryComputer({ tracked: false });
  await carry(from, to);
  return to;
}

async function deleteSession(c: EntryComputer, id: string): Promise<void> {
  await c.agent("work_void_session", { sessionId: id, reason: "Made by mistake." });
  await c.person("DELETE", `/sessions/${id}`, { confirm: true });
  expect(c.store.databaseHandle.prepare("SELECT 1 FROM sessions WHERE id = ?").get(id)).toBeUndefined();
}

describe("a bad text that an import replaced goes with its record", () => {
  async function replaced(column: string) {
    const a = await entryComputer();
    const id = await a.finalize("work", workSummary({ outcomes: ["Painted"] }));
    tick();
    await a.agent("work_update_session_title", { sessionId: id, title: "Work again" });
    await a.agent("work_update_session_metadata", { sessionId: id, verification: { status: "failed" } });
    await a.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: "more",
      mode: "patch",
      workSummary: { outcomes: ["Painted twice"] },
    });
    const b = await second(a);
    const { vv } = b.store.databaseHandle.prepare("SELECT vv FROM sessions").get()!;
    damage(b, column, `${column.split(".")[1]} > ''`);
    // The version stays the one of the file: what went bad is the text, not an edit.
    write(b, "sessions.vv", String(vv));
    await carry(a, b);
    const kept = holders(b);
    expect(kept).not.toEqual([]);
    // What is kept of an event's details is in the details of another event, so the cell itself is asked.
    const [table, name] = column.split(".");
    expect(b.store.databaseHandle.prepare(`SELECT 1 FROM ${table} WHERE ${name} = ?`).get(BAD)).toBeUndefined();
    return { b, id };
  }
  const OF_SESSION = [
    "work_events.details_json",
    "session_verification_updates.previous_json",
    "session_verification_updates.resulting_json",
    "session_work_summary_updates.work_summary_json",
  ];

  it.each(OF_SESSION)("H1: %s, once the Session is deleted for good", async (column) => {
    const { b, id } = await replaced(column);
    await deleteSession(b, id);
    expect(holders(b)).toEqual([]);
  });

  it.each(OF_SESSION)("H1: %s, once the project is deleted", async (column) => {
    const { b } = await replaced(column);
    await b.person("DELETE", `/projects/${await b.projectId()}`, { confirmationName: "Orchard" });
    expect(b.store.databaseHandle.prepare("SELECT 1 FROM projects").get()).toBeUndefined();
    expect(holders(b)).toEqual([]);
  });

  it("sessions.work_summary_json, once the project is deleted", async () => {
    const { b } = await replaced("sessions.work_summary_json");
    await b.person("DELETE", `/projects/${await b.projectId()}`, { confirmationName: "Orchard" });
    expect(holders(b)).toEqual([]);
  });
});

describe("a Knowledge page whose sections nobody can read", () => {
  const PAGE = { slug: "gates" };
  async function page(c: EntryComputer) {
    const at = { projectRoot: c.root, ...PAGE };
    const first = await c.finalize("first", { changedFiles: [FILE] });
    await c.agent("work_request_knowledge_page_update", { ...at, title: "Gates", question: "Which are shut?" });
    tick();
    const { reviewToken } = await c.agent("work_get_knowledge_page_context", at);
    const sections = [{ heading: "North", content: "Shut at dusk.", sourceSessionIds: [first] }];
    await c.agent("work_save_knowledge_page", { ...at, idempotencyKey: "page", reviewToken, sections });
    tick();
  }
  const shown = async (c: EntryComputer) => ((await c.person("GET", "/knowledge-pages")).items as Answered[])[0]!;

  it("H2: is named so by the context of an Agent and of a person", async () => {
    const c = await entryComputer();
    await page(c);
    damage(c, "knowledge_pages.sections_json");
    const answers = {
      agent: await c.agent("work_get_context", { projectRoot: c.root }),
      person: await c.person("GET", `/context?${c.project}`),
    };
    const pages = Object.entries(answers).map(([by, { knowledgePages }]) => [by, knowledgePages[0].unreadable]);
    expect(Object.fromEntries(pages)).toEqual({ agent: ["sections"], person: ["sections"] });
  });

  async function checked(isDamaged: boolean) {
    const a = await entryComputer();
    await page(a);
    const b = await second(a);
    const at = { projectRoot: b.root, ...PAGE };
    const newer = await b.finalize("newer", { changedFiles: [FILE] });
    await b.agent("work_request_knowledge_page_update", { ...at, title: "Gates", question: "Is it still shut?" });
    tick();
    if (isDamaged) damage(b, "knowledge_pages.sections_json");
    const { reviewToken } = await b.agent("work_get_knowledge_page_context", at);
    const answer = await b.agent("work_mark_knowledge_page_checked", { ...at, throughSessionId: newer, reviewToken });
    return { a, b, at, newer, answer };
  }

  it("H3: is not marked as checked, and its request stays open", async () => {
    const { b } = await checked(true);
    expect(await shown(b)).toMatchObject({ status: "has_new_data", updateRequestsWaiting: 1 });
  });

  it("H3: lists what nobody compared with it, once a file brought its sections back", async () => {
    const { a, b, at, newer } = await checked(true);
    await carry(a, b);
    expect(await shown(b)).not.toHaveProperty("unreadable");
    const { sessions } = await b.agent("work_get_knowledge_page_context", at);
    expect(sessions.map(({ id }: Answered) => id)).toContain(newer);
  });

  it("H3: is not passed by a finalize that says the page was kept up", async () => {
    const c = await entryComputer();
    await page(c);
    damage(c, "knowledge_pages.sections_json");
    await c.finalize("newer", { changedFiles: [FILE], maintainedKnowledgePages: ["gates"] });
    expect(await shown(c)).toMatchObject({ status: "has_new_data", unreadable: ["sections"] });
  });
});

it("H4: a backfill whose list nobody can read does not say that nothing is left", async () => {
  const c = await entryComputer();
  const ids = [await c.finalize("one"), await c.finalize("two")];
  write(c, "sessions.verification_json", "null");
  const { request } = await c.agent("work_request_metadata_backfill", { projectRoot: c.root });
  damage(c, "metadata_backfill_requests.source_session_ids_json");
  const answer = await c.agent("work_apply_metadata_backfill", {
    requestId: request.id,
    updates: [{ sessionId: ids[0], changedFiles: [FILE], verification: { status: "passed" } }],
  });
  expect(answer.outcome).toBe("backfill_applied");
  expect(JSON.stringify(answer)).toMatch(/unreadable/u);
});

describe("a verification that only one of TypeScript and SQL can read", () => {
  const INNER = [
    ["a part of another type", '{"status":"passed","gaps":"none"}'],
    ["an entry of another type", '{"status":"passed","gaps":[7]}'],
  ] as const;
  async function one(text: string) {
    const c = await entryComputer();
    const id = await c.finalize("work", { changedFiles: [FILE] });
    expect(write(c, "sessions.verification_json", text)).toBe(1);
    const report = await c.person("GET", `/reports?${MONTH}`);
    return { c, report, session: (await c.person("GET", `/sessions/${id}`)).session as Answered };
  }

  it.each(INNER)("M1: is not counted as passed in a report: %s", async (_name, text) => {
    const { report, session } = await one(text);
    expect(session.unreadable).toEqual(["verification"]);
    expect(report.totals.verification.passed).toBe(0);
  });

  it.fails("M1: says one status where a key stands twice", async () => {
    const { report, session } = await one('{"status":"failed","status":"passed"}');
    expect(report.totals.verification[session.verification.status]).toBe(1);
  });

  it("M1: counts no changed files of a list whose record says it cannot be read", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", { changedFiles: [FILE] });
    expect(write(c, "sessions.changed_files_json", `["${FILE}",7,null]`)).toBe(1);
    const { session } = await c.person("GET", `/sessions/${id}`);
    expect(session.unreadable).toEqual(["changedFiles"]);
    expect((await c.person("GET", `/reports?${MONTH}`)).totals.changedFiles).not.toBe(3);
  });

  it.fails("L4: reads a text nested past the depth SQLite takes as both do", async () => {
    const { report, session } = await one(`{"status":"passed","more":${"[".repeat(1100)}${"]".repeat(1100)}}`);
    expect(report.totals.verification.passed).toBe(session.unreadable ? 0 : 1);
  });
});

describe("a row of a list names what nobody can read", () => {
  async function damaged(column: string) {
    const c = await entryComputer();
    await c.finalize("good", { changedFiles: [FILE] });
    tick();
    const id = await c.finalize("bad", { changedFiles: [FILE], ...workSummary({ outcomes: ["Painted"] }) });
    damage(c, column, `id = '${id}'`);
    buildProjections(c.store);
    return { c, id };
  }

  it("M2: the history of a file, which counts it as not reported", async () => {
    const { c, id } = await damaged("sessions.verification_json");
    const { files } = await c.agent("work_get_file_history", { projectRoot: c.root, paths: [FILE] });
    const row = (files[0].recent.items as Answered[]).find((item) => item.id === id)!;
    expect(row.verificationStatus).toBe("not_supplied");
    expect(row.unreadable).toEqual(["verification"]);
  });

  it("M3: a Session of the report an Agent reads", async () => {
    const { c, id } = await damaged("sessions.verification_json");
    const report = await c.agent("work_get_report", { period: "month", date: "2030-01-01" });
    const row = (report.sessions as Answered[]).find((item) => item.id === id)!;
    expect(row.verificationStatus).toBe("not_supplied");
    expect(row.unreadable).toEqual(["verification"]);
  });

  it("L1: a day of the report, whose passed Sessions are fewer", async () => {
    const { c } = await damaged("sessions.verification_json");
    const { days } = await c.person("GET", `/reports?${MONTH}`);
    const day = (days as Answered[]).find((item) => item.sessions === 2)!;
    expect(day.passed).toBe(1);
    expect(JSON.stringify(day)).toMatch(/unreadable/iu);
  });

  it("L3: the comparison with the period before", async () => {
    const { c } = await damaged("sessions.changed_files_json");
    const report = await c.person("GET", "/reports?period=month&date=2030-02-01&timeZone=UTC");
    expect(report.comparison.changedFiles.previous).toBe(1);
    expect(JSON.stringify(report)).toMatch(/unreadable/iu);
  });

  it("the totals of that report", async () => {
    const { c } = await damaged("sessions.verification_json");
    const { totals } = await c.person("GET", `/reports?${MONTH}`);
    expect(totals.verification).toMatchObject({ passed: 1, not_supplied: 0 });
    expect(JSON.stringify(totals)).toMatch(/unreadable/iu);
  });
});

it("M4: what a decision left is taken from the file that holds it whole", async () => {
  const a = await entryComputer();
  const decision = { text: "Paint it", origin: "user_requested", places: [{ place: "the gate", nextStep: 0 }] };
  await a.finalize("work", workSummary({ decisions: [decision], nextSteps: ["Paint the gate"] }));
  const b = await second(a);
  const db = b.store.databaseHandle;
  const row = () => db.prepare("SELECT left_json, vv FROM session_decisions").get()!;
  const whole = row();
  // The table takes JSON only, so the text is of another shape.
  expect(write(b, "session_decisions.left_json", '["zebracorn"]')).toBe(1);
  write(b, "session_decisions.vv", String(whole.vv));
  await carry(a, b);
  expect(row()).toEqual(whole);
});

describe("round 2: what nobody can read is taken for nothing left to do", () => {
  const verification = (c: EntryComputer, text: string, id: string) =>
    expect(write(c, "sessions.verification_json", text, `id = '${id}'`)).toBe(1);

  it("R2-H1: a Session whose status alone can be read leaves the report without a word", async () => {
    const c = await entryComputer();
    const one = await c.finalize("one", { changedFiles: [FILE] });
    await c.finalize("two");
    verification(c, '{"status":"in_progress","gaps":"none"}', one);
    const report = await c.person("GET", `/reports?${MONTH}`);
    expect([report.totals.sessions, report.unreadableSessions]).not.toEqual([1, undefined]);
  });

  it("R2-H1: a Session whose status alone can be read is listed as passed", async () => {
    const c = await entryComputer();
    verification(c, '{"status":"passed","gaps":7}', await c.finalize("one"));
    const { items } = await c.person("GET", "/sessions?verification=passed");
    expect(items).toEqual([]);
  });

  /** A page that passed the Session it answers before a link made that one matter: it is late now. */
  async function lateSession(c: EntryComputer): Promise<string> {
    const page = { projectRoot: c.root, slug: "gates" };
    const finalize = async (title: string, file: string) => {
      const id = await c.finalize(title, { changedFiles: [file] });
      tick();
      return id;
    };
    const about = await finalize("about", FILE);
    await c.agent("work_request_knowledge_page_update", { ...page, title: "Gates", question: "Which gates?" });
    const first = await c.agent("work_get_knowledge_page_context", page);
    const sections = [{ heading: "All", content: "Shut.", sourceSessionIds: [about] }];
    const text = { idempotencyKey: "page", reviewToken: first.reviewToken, sections };
    await c.agent("work_save_knowledge_page", { ...page, ...text });
    tick();
    const other = await finalize("other", "docs/guide.md");
    const throughSessionId = await finalize("middle", FILE);
    const { reviewToken } = await c.agent("work_get_knowledge_page_context", page);
    await c.agent("work_mark_knowledge_page_checked", { ...page, throughSessionId, reviewToken });
    tick();
    const link = { sessionId: other, relatedSessionId: about, relation: "related", linked: true };
    await c.agent("work_link_sessions", link);
    return other;
  }

  it.each([
    ["R2-H2", "knowledge_pages.review_basis_json", BAD],
    ["R2-H2", "knowledge_pages.review_basis_json", "[1]"],
    ["R2-H7", "sessions.changed_files_json", BAD],
    ["R2-H7", "sessions.changed_files_json", "[1]"],
  ])("%s: a page does not list a late Session with %s %s", async (_finding, column, text) => {
    const c = await entryComputer();
    const late = await lateSession(c);
    expect(write(c, column, text, column.startsWith("sessions.") ? `id = '${late}'` : "1")).toBe(1);
    const { items } = await c.person("GET", "/knowledge-pages");
    // Under a lost basis what was seen is not known, so the one checked before is listed again too.
    const lateSessionCount = column.startsWith("sessions.") ? 1 : 2;
    expect(items[0]).toMatchObject({ status: "has_new_data", lateSessionCount });
  });

  it.each([BAD, "[1]"])("R2-H7: an Agent that reads the page is not given the late Session %s", async (text) => {
    const c = await entryComputer();
    const late = await lateSession(c);
    expect(write(c, "sessions.changed_files_json", text, `id = '${late}'`)).toBe(1);
    const { sessions } = await c.agent("work_get_knowledge_page_context", { projectRoot: c.root, slug: "gates" });
    expect(sessions.map(({ id }: Answered) => id)).toContain(late);
  });

  it("an Agent that reads the page is given the late Session", async () => {
    const c = await entryComputer();
    const late = await lateSession(c);
    const { sessions } = await c.agent("work_get_knowledge_page_context", { projectRoot: c.root, slug: "gates" });
    expect(sessions.map(({ id }: Answered) => id)).toContain(late);
  });

  it("R2-H3: a report takes a Session from outside its request", async () => {
    const c = await entryComputer();
    const old = await c.finalize("old", workSummary({ outcomes: ["Painted"] }));
    tick(40 * 86_400_000);
    await c.finalize("now", workSummary({ outcomes: ["Hung"] }));
    const asked = { period: "month", projectId: await c.projectId(), idempotencyKey: "month" };
    const { request } = await c.agent("work_request_report_synthesis", asked);
    damage(c, "report_synthesis_requests.source_session_ids_json");
    await c.agent("work_get_report_context", { requestId: request.id });
    const saved = await c.agent("work_save_report_summary", {
      requestId: request.id,
      title: "Month",
      executiveSummary: "Done.",
      highlights: [{ title: "Gate", detail: "Painted.", sourceSessionIds: [old] }],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [old],
      generatedByAgent: "test",
      promptVersion: "4",
    });
    expect(saved.outcome).not.toBe("report_summary_saved");
  });

  it("R2-H3: a request for candidates takes a Session from outside it", async () => {
    const c = await entryComputer();
    await c.finalize("asked", workSummary({ outcomes: ["Painted"], decisions: ["Green"] }));
    const { request } = await c.agent("work_request_knowledge_candidates", { projectRoot: c.root });
    tick();
    const sourceSessionId = await c.finalize("later", workSummary({ outcomes: ["Hung"] }));
    damage(c, "knowledge_candidate_requests.source_session_ids_json");
    const text = { title: "Gate", body: "The gate stays shut.", rationale: "Seen." };
    const none = { tags: [], references: [], appliesTo: [] };
    const candidates = [{ sourceSessionId, kind: "gotcha", ...text, ...none }];
    await c.agent("work_submit_knowledge_candidates", { requestId: request.id, candidates });
    expect(c.store.databaseHandle.prepare("SELECT 1 FROM knowledge_candidates").all()).toEqual([]);
  });

  it.each([BAD, '{"status":"failed","gaps":7}'])("R2-H4: a thread owes nothing by %s", async (text) => {
    const c = await entryComputer();
    const first = await c.finalize("first");
    tick();
    const failed = { status: "failed", summary: "Red." };
    const last = await c.finalize("last", { parentSessionId: first, verification: failed });
    verification(c, text, last);
    buildProjections(c.store);
    const { total, items, completeness, ...more } = await c.person("GET", `/threads/${first}/owed`);
    expect({ total, items, completeness, more: "unreadableSessions" in more }).not.toEqual({
      total: 0,
      items: [],
      completeness: { state: "complete" },
      more: false,
    });
  });

  it("R2-M1: contradictions a person has seen stay unread though the file has them", async () => {
    const a = await entryComputer();
    const text = { kind: "gotcha", title: "Gate rule", body: "The gate stays shut.", tags: ["gate"] };
    await a.agent("work_record_knowledge", { projectRoot: a.root, idempotencyKey: "rule", ...text });
    const [{ id }] = (await a.knowledge("active")) as [Answered];
    tick();
    const against = await a.finalize("against", { contradictedKnowledgeIds: [id] });
    tick();
    const seen = { projectRoot: a.root, confirm: true, seenContradictions: [against] };
    await a.person("PATCH", `/knowledge/${id}`, seen);
    const b = await second(a);
    expect(write(b, "knowledge_feedback.seen_json", '{"zebracorn":1}', "seen_json <> '[]'")).toBe(1);
    await carry(a, b);
    expect(holders(b)).not.toContain("knowledge_feedback.seen_json");
  });

  it("R2-L3: how a convention was withdrawn stays unread though the file has it", async () => {
    const a = await entryComputer();
    const text = { kind: "gotcha", title: "Gate rule", body: "The gate stays shut." };
    await a.agent("work_record_knowledge", { projectRoot: a.root, idempotencyKey: "rule", ...text });
    const [{ id }] = (await a.knowledge("active")) as [Answered];
    for (const confirmed of [true, false]) {
      tick();
      await a.person("PUT", `/knowledge/${id}/convention`, { projectRoot: a.root, confirmed });
    }
    const b = await second(a);
    const { vv } = b.store.databaseHandle.prepare("SELECT vv FROM knowledge").get()!;
    damage(b, "knowledge.convention_withdrawal_json");
    // The version stays the one of the file: what went bad is the text, not an edit.
    write(b, "knowledge.vv", String(vv));
    await carry(a, b);
    expect(holders(b)).not.toContain("knowledge.convention_withdrawal_json");
  });

  it("R2-L3: what a candidate overlaps stays unread though the file has it", async () => {
    const a = await entryComputer();
    const sourceSessionId = await a.finalize("seen", workSummary({ outcomes: ["Painted"], decisions: ["Green"] }));
    const { request } = await a.agent("work_request_knowledge_candidates", { projectRoot: a.root });
    const text = { kind: "gotcha", title: "Gate rule", body: "The gate stays shut.", rationale: "Seen." };
    const candidates = [{ sourceSessionId, ...text, tags: [], references: [], appliesTo: [] }];
    await a.agent("work_submit_knowledge_candidates", { requestId: request.id, candidates });
    const b = await second(a);
    const stored = (c: EntryComputer) =>
      c.store.databaseHandle.prepare("SELECT overlaps_json FROM knowledge_candidates").all();
    const { vv } = b.store.databaseHandle.prepare("SELECT vv FROM knowledge_candidates").get()!;
    damage(b, "knowledge_candidates.overlaps_json");
    write(b, "knowledge_candidates.vv", String(vv));
    await carry(a, b);
    expect(stored(b)).toEqual(stored(a));
  });
});

describe("round 2: what nobody can read stands under a NOT", () => {
  /** What a computer was sent of a page whose source B says less there than here, and the Session that only B here ties to it. */
  function pageFromFile() {
    const env = setup();
    const { left, a, b } = env.written();
    const late = left.finalize(["src/z.ts"], at(9));
    left.mark();
    const right = env.machine(left.dump());
    const sections = [section("A", [a], "Rewritten."), section("B", [b])];
    right.save({ reviewToken: right.read().reviewToken, sections });
    env.tick();
    left.setFiles(b, ["src/b.ts", "src/z.ts"]);
    return { left, late, b, file: right.dump() };
  }

  it("a page taken from a file whose sources can be read lists the Session", () => {
    const { left, late, file } = pageFromFile();
    left.load(file);
    expect(left.drain()).toContain(late);
  });

  it.each([BAD, "[1]"])("R2-H8: a page taken from a file passes what its bad source %s never showed", (text) => {
    const { left, late, b, file } = pageFromFile();
    file.tables.sessions.find(({ id }) => id === b)!.changed_files_json = text;
    left.load(file);
    expect(left.drain()).toContain(late);
  });

  /** A person takes a source out of a page that changed since the page's writer knew it. */
  function droppedSource(basis?: string) {
    const { left, a, b } = setup().written();
    left.setFiles(b, ["src/b.ts", "src/a.ts"]);
    const { id: pageId } = left.db.prepare("SELECT id FROM knowledge_pages").get() as { id: string };
    left.db.prepare("UPDATE knowledge_pages SET reviewed_through_revision = ?").run(left.revision());
    if (basis) left.db.prepare("UPDATE knowledge_pages SET review_basis_json = ?").run(basis);
    const saved = left.store.updateKnowledgePage({ pageId, sections: [section("A", [a])] });
    expect(saved.outcome).toBe("knowledge_page_updated");
    return { given: left.drain(), changed: b };
  }

  it("a source that changed unseen comes back after an edit drops it", () => {
    const { given, changed } = droppedSource();
    expect(given).toContain(changed);
  });

  it.each([BAD, "[1]"])("R2-H2: a source that changed unseen is known by the basis %s", (basis) => {
    const { given, changed } = droppedSource(basis);
    expect(given).toContain(changed);
  });

  it("R2-M5: a work is passed though an earlier record of it may name gaps", () => {
    const { db, add, ask, read, close } = reportWorksWorld();
    try {
      const earlier = add("Earlier", 8, "partial");
      const last = add("Last", 9, "passed", { continues: earlier });
      db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(BAD, earlier);
      const [work] = read(ask(), [[earlier, last]]).works;
      expect(work!.verification === "passed" && !("unreadable" in work!)).toBe(false);
    } finally {
      close();
    }
  });
});

describe("round 2: what nobody can read decides an answer, or is lost by another write", () => {
  const RULE = { kind: "gotcha", title: "Gate rule", body: "The gate stays shut.", appliesTo: ["src/**"] };
  const textOf = (c: EntryComputer, sql: string) =>
    c.store.databaseHandle.prepare(sql).all() as Array<Record<string, string | null>>;
  const rule = async (c: EntryComputer): Promise<string> => {
    const { knowledge } = await c.agent("work_record_knowledge", {
      projectRoot: c.root,
      idempotencyKey: "rule",
      ...RULE,
    });
    tick();
    return knowledge.id as string;
  };
  /** A person overturns what the Agent did to the one item the page shows. */
  const overturn = async (c: EntryComputer, id: string): Promise<Answered> => {
    const { items } = await c.person("GET", `/agent-review-knowledge?${c.project}`);
    return c.person("POST", `/knowledge/${id}/overturn`, {
      projectRoot: c.root,
      expectedRequestId: items[0].requestId,
      expectedKnowledgeRevision: items[0].knowledgeRevision,
    });
  };

  it("R2-H5: an overturn says it is done and leaves the Knowledge archived", async () => {
    const c = await entryComputer();
    const id = await rule(c);
    await c.finalize("against", { contradictedKnowledgeIds: [id] });
    buildProjections(c.store);
    const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey: "review" });
    const { items } = await c.agent("work_get_agent_review_context", { requestId: request.id });
    const verdict = { itemKind: "knowledge", itemId: id, seen: items[0].seen, verdict: "archive", reason: "Old." };
    await c.agent("work_submit_agent_review_verdicts", {
      requestId: request.id,
      idempotencyKey: "verdict",
      verdicts: [verdict],
    });
    tick();
    damage(c, "knowledge_audit.after_json", "action = 'archived'");
    const answer = await overturn(c, id);
    const active = await c.knowledge("active");
    expect([answer.outcome, active.length]).not.toEqual(["agent_review_overturned", 0]);
  });

  it.each(["before_json", "changed_fields_json"])(
    "R2-M2: an overturn loses the mark of a convention without a word where %s cannot be read",
    async (column) => {
      const c = await entryComputer();
      const id = await rule(c);
      await c.setConvention(id);
      tick();
      const seen = readKnowledgeRevision(c.store.databaseHandle, id);
      const review = { seen, reason: "Old." };
      await c.agent("work_update_knowledge", { projectRoot: c.root, knowledgeId: id, status: "archived", review });
      tick();
      damage(c, `knowledge_audit.${column}`, "action = 'archived'");
      const { reviewedKnowledge } = await overturn(c, id);
      expect(reviewedKnowledge.action).toBe("restored");
      expect(reviewedKnowledge.convention ?? reviewedKnowledge.knowledge.conventionConfirmedAt).toBeDefined();
    },
  );

  it("R2-H6: a search that could not read a summary says there is nothing", async () => {
    const c = await entryComputer();
    const id = await c.finalize("one", workSummary({ outcomes: ["Painted gate"] }));
    write(c, "sessions.work_summary_json", '{"outcomes":["Painted gate"', `id = '${id}'`);
    buildProjections(c.store);
    const found = await c.person("GET", "/search?q=painted");
    expect(found.hits).toEqual([]);
    expect(found.completeness).toEqual({
      state: "pending",
      projection: "search",
      reason: "skipped",
      skippedRecords: 1,
    });
  });

  it("R2-M3: a text with a NUL behind it is unreadable to SQL and to the program", async () => {
    const c = await entryComputer();
    const id = await c.finalize("one", { changedFiles: [FILE] });
    write(c, "sessions.verification_json", '{"status":"passed"}\u0000', `id = '${id}'`);
    const { session } = await c.person("GET", `/sessions/${id}`);
    expect(session.unreadable).toEqual(["verification"]);
    const { totals, unreadableSessions } = await c.person("GET", `/reports?${MONTH}`);
    expect([totals.verification.passed, unreadableSessions ?? totals.unreadableSessions]).not.toEqual([1, undefined]);
  });

  it("R2-M4: a long text that an edit replaces is cut, and the event says so", async () => {
    const c = await entryComputer();
    const id = await c.finalize("one");
    const text = `{"outcomes":["${'\\"x'.repeat(400_000)} zebracorn`;
    write(c, "sessions.work_summary_json", text, `id = '${id}'`);
    await c.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: "whole",
      mode: "replace",
      ...workSummary({ outcomes: ["Painted"] }),
    });
    const [event] = textOf(c, "SELECT summary FROM work_events WHERE summary LIKE '%could not be read%'");
    expect(event!.summary).toContain(
      `its text of ${text.length} characters was too long to keep, so this event has only the start of it`,
    );
    expect(holders(c)).not.toContain("work_events.details_json");
  });

  it("R2-L1: what a decision left is gone with the decision, unsaid", async () => {
    const c = await entryComputer();
    const id = await c.finalize("one", workSummary({ decisions: [{ text: "Green", origin: "agent_autonomous" }] }));
    expect(write(c, "session_decisions.left_json", '{"zebracorn":1}')).toBe(1);
    tick();
    await c.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: "none",
      mode: "replace",
      ...workSummary({ outcomes: ["Painted"] }),
    });
    expect(holders(c)).not.toEqual([]);
  });

  it("R2-L2: deleting a Session leaves the basis of a page unreadable where it may name it", async () => {
    const c = await entryComputer();
    const page = { projectRoot: c.root, slug: "gates" };
    const about = await c.finalize("about", { changedFiles: ["src/gate.tsx"] });
    tick();
    const other = await c.finalize("other", { changedFiles: [FILE] });
    tick();
    await c.agent("work_request_knowledge_page_update", { ...page, title: "Gates", question: "Which gates?" });
    const { reviewToken } = await c.agent("work_get_knowledge_page_context", page);
    const sections = [{ heading: "All", content: "Shut.", sourceSessionIds: [about] }];
    await c.agent("work_save_knowledge_page", { ...page, idempotencyKey: "page", reviewToken, sections });
    const bad = '{"broken": zebracorn, "files":["src/gate.tsx"]';
    write(c, "knowledge_pages.review_basis_json", bad);
    await c.agent("work_void_session", { sessionId: other, voided: true, reason: "Mistake." });
    await c.person("DELETE", `/sessions/${other}`, { confirm: true });
    expect(holders(c)).toEqual([]);
    const { items } = await c.person("GET", "/knowledge-pages");
    expect(items[0].unreadable).toEqual(["reviewBasis"]);
  });
});

describe("a page that a file brings with sections nobody can read", () => {
  /** What a computer with a Session of its own links to the page's source sees of that page once it took the file. */
  async function taken(sections?: string) {
    const from = await entryComputer();
    const to = await entryComputer({ tracked: false });
    const page = { projectRoot: from.root, slug: "gates" };
    const other = await from.finalize("other", { changedFiles: ["docs/other.md"] });
    tick();
    const about = await from.finalize("about", { changedFiles: ["src/gate.tsx"] });
    await carry(from, to);
    await to.agent("work_link_sessions", { sessionId: other, relatedSessionId: about, relation: "related" });
    await from.agent("work_request_knowledge_page_update", { ...page, title: "Gates", question: "Which gates?" });
    const { reviewToken } = await from.agent("work_get_knowledge_page_context", page);
    await from.agent("work_save_knowledge_page", {
      ...page,
      idempotencyKey: "page",
      reviewToken,
      sections: [{ heading: "All", content: "Shut.", sourceSessionIds: [about] }],
    });
    const bundle = await from.file();
    const take = async (file: Answered) => {
      tick();
      const remap = [{ from: from.root, to: to.root }];
      const answer = await to.person("POST", "/import", { bundle: file, remap, strategy: "newer-wins" });
      expect(answer.outcome, JSON.stringify(answer)).toBe("project_data_imported");
    };
    const bad = structuredClone(bundle);
    if (sections !== undefined) for (const row of bad.tables.knowledge_pages) row.sections_json = sections;
    await take(bad);
    const listed = async () => {
      buildProjections(to.store);
      const context = await to.agent("work_get_knowledge_page_context", { ...page, projectRoot: to.root });
      return (context.sessions as Answered[]).map(({ id }) => id);
    };
    return { other, listed, repair: () => take(bundle) };
  }

  it("lists the Session where its sections can be read", async () => {
    const { other, listed } = await taken();
    expect(await listed()).toContain(other);
  });

  it.each([BAD, "[1]"])("R3-H9: is taken for checked up to the place the file gives: %s", async (text) => {
    const { other, listed } = await taken(text);
    expect(await listed()).toContain(other);
  });

  it.each([BAD, "[1]"])("R3-H9: stays so once a good file brought its sections back: %s", async (text) => {
    const { other, listed, repair } = await taken(text);
    await repair();
    expect(await listed()).toContain(other);
  });
});

describe("a list by verification with a voided Session nobody can read the verification of", () => {
  /** What the list says it leaves out, before and after the indexes have caught up. */
  async function leftOut(voided: "exclude" | "include" | "only") {
    const c = await entryComputer();
    const id = await c.finalize("one");
    tick();
    write(c, "sessions.verification_json", BAD, `id = '${id}'`);
    await c.agent("work_void_session", { sessionId: id, voided: voided !== "exclude", reason: "Mistake." });
    const list = () => c.person("GET", `/sessions?verification=failed&voided=${voided}`);
    const behind = await list();
    buildProjections(c.store);
    return [behind, await list()].map(({ unreadableSessions }) => unreadableSessions);
  }

  it("counts one that is not voided", async () => {
    expect(await leftOut("exclude")).toEqual([{ verification: 1 }, { verification: 1 }]);
  });

  it.each(["include", "only"] as const)("counts a voided one: voided=%s", async (voided) => {
    expect(await leftOut(voided)).toEqual([{ verification: 1 }, { verification: 1 }]);
  });
});
