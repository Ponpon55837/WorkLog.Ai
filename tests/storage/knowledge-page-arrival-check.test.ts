import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { KnowledgePageService } from "../../packages/storage/src/knowledge-page-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";

/*
 * The list read of the Knowledge pages rules out late arrivals from the minimum completion time of the Sessions after
 * each page's reviewed revision. Every answer here is read twice, with that check and with it turned off (the read of
 * every page, as before), and compared byte for byte. Synthetic data only.
 */

const SLUGS = ["architecture", "in-progress", "pitfalls"] as const;
const FILES = ["src/a.ts", "src/b.ts"];
const HISTORIES = 320;
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
let probe: { off: boolean; ruledOut: number } | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  probe = undefined;
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Internals {
  db: DatabaseSync;
  knowledgePages: KnowledgePageService;
}
const internals = (store: WorkIntelligenceStore) => store as unknown as Internals;

type Check = (row: unknown, after: unknown) => boolean;
interface Probed {
  noArrivalsCheck(rows: unknown, readRevision: number): Check;
}
const prototype = KnowledgePageService.prototype as unknown as Probed;
const realCheck = prototype.noArrivalsCheck;

/** Keeps the check in use and counts the pages it ruled out; `off` reads every page, as before. */
function instrument() {
  const state = { off: false, ruledOut: 0 };
  vi.spyOn(prototype, "noArrivalsCheck").mockImplementation(function (this: Probed, rows, readRevision) {
    if (state.off) return () => false;
    const check = realCheck.call(this, rows, readRevision);
    return (row, after) => {
      const out = check(row, after);
      if (out) state.ruledOut += 1;
      return out;
    };
  });
  return state;
}

function withoutCheck<T>(read: () => T): T {
  probe ??= instrument();
  probe.off = true;
  try {
    return read();
  } finally {
    probe.off = false;
  }
}

const POSITIONS = `SELECT id, version, covered_through_completed_at, covered_through_session_id,
  reviewed_through_revision, review_basis_json FROM knowledge_pages ORDER BY id`;
const positions = (store: WorkIntelligenceStore) => JSON.stringify(internals(store).db.prepare(POSITIONS).all());

interface Project {
  id: string;
  root: string;
}

/** Every read that goes through the shared list read, and the whole-page read, as one string each. */
function answers(store: WorkIntelligenceStore, projects: readonly Project[]): string[] {
  const pages = internals(store).knowledgePages;
  const out = [JSON.stringify(store.listKnowledgePages())];
  for (const project of projects) {
    out.push(
      JSON.stringify(store.listKnowledgePages({ projectId: project.id })),
      JSON.stringify(pages.pendingForProject(project.id)),
      JSON.stringify(pages.digestsForProject(project.id)),
      JSON.stringify(pages.maintenanceHintForProject(project.id) ?? null),
      JSON.stringify(store.getAttention({ projectId: project.id, pageSize: 50 })),
    );
  }
  return out;
}

function wholePages(store: WorkIntelligenceStore, projects: readonly Project[]): string[] {
  return projects.flatMap((project) =>
    SLUGS.map((slug) => {
      const result = store.getKnowledgePageContext({ projectRoot: project.root, slug });
      // The token is random; everything else of the read is compared.
      return JSON.stringify(result, (key, value: unknown) => (key === "reviewToken" ? undefined : value));
    }),
  );
}

function open(path = ":memory:") {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
}

function temporary() {
  const directory = mkdtempSync(join(tmpdir(), "wi-arrival-check-"));
  directories.push(directory);
  return directory;
}

function addProject(store: WorkIntelligenceStore, base: string, name: string): Project {
  mkdirSync(join(base, name), { recursive: true });
  const root = canonicalizeProjectRoot(join(base, name));
  const project = store.addProject(name, root);
  store.updateProject(project.id, { status: "tracked" });
  return { id: project.id, root };
}

let keys = 0;
function finalize(store: WorkIntelligenceStore, project: Project, extra: Record<string, unknown> = {}) {
  keys += 1;
  const result = store.finalizeSession({
    projectRoot: project.root,
    idempotencyKey: `arrival-${keys}`,
    title: `Session ${keys}`,
    summary: "Synthetic.",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    ...extra,
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

/** One random history: saves, checks, late and new Sessions, voids, changed sources, in two or three projects. */
function history(seed: number) {
  let state = seed * 7919 + 13;
  const random = () => {
    state = (Math.imul(state, 48271) >>> 0) % 2147483647;
    return state / 2147483647;
  };
  const below = (count: number) => Math.floor(random() * count);
  const one = <T>(values: readonly T[]) => values[below(values.length)]!;
  const chance = (share: number) => random() < share;

  const base = temporary();
  const store = open();
  let now = Date.UTC(2030, 5, 1);
  vi.setSystemTime(now);
  const tick = () => vi.setSystemTime((now += 1000));
  const projects = Array.from({ length: 2 + below(2) }, (_, index) => addProject(store, base, `p${seed}-${index}`));
  const sessions = new Map(projects.map((project) => [project.id, [] as string[]]));
  // Few distinct minutes, so equal completion times happen.
  const at = (day: number) => new Date(Date.UTC(2030, 0, day, 10, below(3))).toISOString();
  const add = (project: Project, day: number, files = [one(FILES)]) => {
    tick();
    const id = finalize(store, project, { completedAt: at(day), changedFiles: files });
    sessions.get(project.id)!.push(id);
    return id;
  };
  for (const project of projects) for (let index = 0; index < 4; index += 1) add(project, 10 + below(5));

  const contextOf = (project: Project, slug: string) => {
    tick();
    const result = store.getKnowledgePageContext({ projectRoot: project.root, slug });
    if (result.outcome !== "knowledge_page_context" || !("mode" in result)) return undefined;
    return result;
  };
  const save = (project: Project, slug: string) => {
    tick();
    store.requestKnowledgePageUpdate({ projectRoot: project.root, slug });
    const context = contextOf(project, slug);
    if (!context) return;
    const cited = sessions.get(project.id)!;
    tick();
    store.saveKnowledgePage({
      projectRoot: project.root,
      slug,
      idempotencyKey: `save-${(keys += 1)}`,
      ...(chance(0.8) ? { reviewToken: context.reviewToken } : {}),
      sections: [{ heading: "A", content: `c${keys}`, sourceSessionIds: [one(cited)] }],
    });
  };
  const mark = (project: Project, slug: string) => {
    const context = contextOf(project, slug);
    if (!context) return;
    const listed = context.sessions.filter((session) => session.reasons?.includes("new"));
    tick();
    store.markKnowledgePageChecked({
      projectRoot: project.root,
      slug,
      reviewToken: context.reviewToken,
      ...(listed.length > 0 && chance(0.7) ? { throughSessionId: listed.at(-1)!.id } : {}),
    });
  };
  for (const project of projects) for (const slug of SLUGS) if (chance(0.85)) save(project, slug);

  const actions: Array<[number, (project: Project) => void]> = [
    [20, (project) => void add(project, 1 + below(9))],
    [6, (project) => void add(project, 10 + below(8))],
    [4, (project) => save(project, one(SLUGS))],
    [6, (project) => mark(project, one(SLUGS))],
    [
      3,
      (project) => {
        tick();
        store.requestKnowledgePageUpdate({ projectRoot: project.root, slug: one(SLUGS) });
      },
    ],
    [
      3,
      (project) => {
        tick();
        store.setSessionVoid({ sessionId: one(sessions.get(project.id)!), voided: true, reason: "Fixture." });
      },
    ],
    [
      2,
      (project) => {
        tick();
        store.setSessionVoid({ sessionId: one(sessions.get(project.id)!), voided: false, reason: "Fixture." });
      },
    ],
    [
      4,
      (project) => {
        tick();
        store.updateSessionMetadata({
          sessionId: one(sessions.get(project.id)!),
          changedFiles: [one(FILES)],
          changedFilesMode: "replace",
        });
      },
    ],
  ];
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);
  const step = () => {
    let pick = below(total);
    const project = one(projects);
    for (const [weight, action] of actions) {
      if (pick < weight) return action(project);
      pick -= weight;
    }
  };
  return { store, projects, step, tick };
}

describe("the arrival check of the Knowledge page list", () => {
  it(`answers as the read of every page does, over ${HISTORIES} random histories`, () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const count = (probe = instrument());
    let written = 0;
    let late = 0;
    for (let seed = 0; seed < HISTORIES; seed += 1) {
      const { store, projects, step, tick } = history(seed);
      for (let index = 0; index < 16; index += 1) step();
      tick();
      const before = positions(store);
      const checked = answers(store, projects);
      const unchecked = withoutCheck(() => answers(store, projects));
      expect(checked, `seed ${seed}`).toEqual(unchecked);
      expect(positions(store)).toBe(before);
      const listed = store.listKnowledgePages();
      if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
      for (const page of listed.items.filter((item) => item.version > 0)) {
        written += 1;
        if (page.lateSessionCount) late += 1;
      }
      if (seed % 8 === 0) {
        const whole = wholePages(store, projects);
        expect(whole).toEqual(withoutCheck(() => wholePages(store, projects)));
      }
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
    // Not vacuous: at least half of the written pages do have late arrivals, and the check ruled out others.
    console.log(`histories ${HISTORIES}, written pages read ${written}, with late arrivals ${late}`, count);
    expect(late / written).toBeGreaterThanOrEqual(0.5);
    expect(count.ruledOut).toBeGreaterThan(HISTORIES);
  }, 600_000);

  it("answers the same on the file 1.7.36 wrote, before and after more work", () => {
    const directory = temporary();
    const path = join(directory, "work.db");
    writeFileSync(
      path,
      gunzipSync(readFileSync(new URL("../fixtures/reminders/release-1.7.36.sqlite.gz", import.meta.url))),
    );
    const store = open(path);
    const projects = store
      .listProjects()
      .filter((project) => project.status === "tracked")
      .map((project) => ({ id: project.id, root: project.rootPath }));
    expect(answers(store, projects)).toEqual(withoutCheck(() => answers(store, projects)));
    const db = internals(store).db;
    // Sessions of the old release have no receipt revision; new ones and changed ones get one.
    for (const project of projects) {
      const old = db.prepare("SELECT id FROM sessions WHERE project_id = ? LIMIT 2").all(project.id) as Array<{
        id: string;
      }>;
      for (const { id } of old)
        store.updateSessionMetadata({ sessionId: id, changedFiles: ["src/a.ts"], changedFilesMode: "replace" });
    }
    expect(answers(store, projects)).toEqual(withoutCheck(() => answers(store, projects)));
  });
});

/** Two projects' worth of pages, each with two written pages, at a fixed state the edges below are set on. */
function edges() {
  vi.useFakeTimers({ toFake: ["Date"] });
  let now = Date.UTC(2030, 5, 1);
  vi.setSystemTime(now);
  const tick = () => vi.setSystemTime((now += 1000));
  const store = open();
  const db = internals(store).db;
  const project = addProject(store, temporary(), "edges");
  const POSITION = "2030-01-10T10:00:00.000Z";
  const source = finalize(store, project, { completedAt: POSITION });
  const save = (slug: string) => {
    tick();
    store.requestKnowledgePageUpdate({ projectRoot: project.root, slug });
    tick();
    const context = store.getKnowledgePageContext({ projectRoot: project.root, slug });
    if (context.outcome !== "knowledge_page_context" || !("mode" in context)) throw new Error(context.outcome);
    const saved = store.saveKnowledgePage({
      projectRoot: project.root,
      slug,
      idempotencyKey: `edge-${(keys += 1)}`,
      reviewToken: context.reviewToken,
      sections: [{ heading: "A", content: "a", sourceSessionIds: [source] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  };
  save("architecture");
  save("pitfalls");
  const arrive = (completedAt: string) => {
    tick();
    return finalize(store, project, { completedAt });
  };
  const same = () => {
    tick();
    const before = positions(store);
    const checked = answers(store, [project]);
    expect(checked).toEqual(withoutCheck(() => answers(store, [project])));
    expect(positions(store)).toBe(before);
    const listed = store.listKnowledgePages({ projectId: project.id });
    if (listed.outcome !== "knowledge_pages") return [];
    return listed.items.filter((page) => page.version > 0).map((page) => page.lateSessionCount ?? 0);
  };
  return { store, db, project, source, arrive, same, save, tick, POSITION };
}

describe("edges of the arrival check", () => {
  it("counts an arrival at the position's own time, and none a millisecond after it", () => {
    const { arrive, same, db, source } = edges();
    arrive("2030-01-10T10:00:00.001Z");
    expect(same()).toEqual([0, 0]);
    const tied = arrive("2030-01-10T10:00:00.000Z");
    // Among equal times the position covers the ids up to its own.
    const expected = tied <= source ? 1 : 0;
    expect(same()).toEqual([expected, expected]);
    db.prepare("UPDATE knowledge_pages SET covered_through_session_id = NULL").run();
    expect(same()).toEqual([1, 1]);
  });

  it("compares times that differ only in their milliseconds, and no other writing can be stored", () => {
    // The database refuses every other form, so the text order of two stored times is their order in time.
    const { arrive, same, db } = edges();
    const id = arrive("2030-01-10T09:59:59.999Z");
    expect(same()).toEqual([1, 1]);
    for (const written of ["2030-01-10T10:00:00Z", "2030-01-10T10:00:00.5Z", "2030-01-10T18:00:00.000+08:00"])
      for (const sql of [
        "UPDATE sessions SET completed_at = ? WHERE id = ?",
        "UPDATE knowledge_pages SET covered_through_completed_at = ? WHERE id <> ?",
      ])
        expect(() => db.prepare(sql).run(written, id), written).toThrow(/stored time/);
    db.prepare("UPDATE sessions SET completed_at = '2030-01-10T10:00:00.010Z' WHERE id = ?").run(id);
    expect(same()).toEqual([0, 0]);
  });

  it("leaves a Session with receipt revision 0 out of both reads", () => {
    const { arrive, same, db } = edges();
    const id = arrive("2030-01-09T10:00:00.000Z");
    db.prepare("UPDATE sessions SET receipt_revision = 0 WHERE id = ?").run(id);
    arrive("2030-01-11T10:00:00.000Z");
    expect(same()).toEqual([0, 0]);
  });

  it("answers the same with no Session after the reviewed revision", () => {
    const { same } = edges();
    expect(same()).toEqual([0, 0]);
  });

  it("answers the same beside a page never saved and a page without a position", () => {
    const { store, db, project, arrive, same, tick } = edges();
    tick();
    store.requestKnowledgePageUpdate({ projectRoot: project.root, slug: "in-progress" });
    arrive("2030-01-09T10:00:00.000Z");
    expect(same()).toEqual([1, 1]);
    db.prepare(
      `UPDATE knowledge_pages SET covered_through_completed_at = NULL, covered_through_session_id = NULL
       WHERE slug = 'pitfalls'`,
    ).run();
    expect(same()).toEqual([1, 0]);
  });

  it("answers the same for a project no longer tracked", () => {
    const { store, project, arrive, same } = edges();
    arrive("2030-01-09T10:00:00.000Z");
    store.updateProject(project.id, { status: "ignored" });
    expect(same()).toEqual([]);
  });

  it("keeps a source that needs a check on a page without arrivals", () => {
    const { store, project, source, arrive, same, tick } = edges();
    arrive("2030-01-11T10:00:00.000Z");
    tick();
    store.setSessionVoid({ sessionId: source, voided: true, reason: "Fixture." });
    expect(same()).toEqual([0, 0]);
    const listed = store.listKnowledgePages({ projectId: project.id });
    if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
    expect(listed.items.filter((page) => page.needsReview)).toHaveLength(2);
  });

  it("keeps a passed Session that matters again on a page without arrivals", () => {
    const { store, project, source, same, save, tick } = edges();
    tick();
    const passed = finalize(store, project, { completedAt: "2030-01-08T10:00:00.000Z", changedFiles: ["src/b.ts"] });
    save("architecture");
    save("pitfalls");
    expect(same()).toEqual([0, 0]);
    // The cited source now names the file of the passed Session.
    tick();
    store.updateSessionMetadata({ sessionId: source, changedFiles: ["src/b.ts"], changedFilesMode: "replace" });
    expect(passed).toBeTruthy();
    const late = same();
    expect(late.some((count) => count > 0)).toBe(true);
  });

  it("takes each project's own minimum when two projects' pages reviewed the same revision", () => {
    const { store, db, project, same, arrive, tick } = edges();
    const other = addProject(store, temporary(), "other");
    tick();
    const source = finalize(store, other, { completedAt: "2030-01-10T10:00:00.000Z" });
    for (const slug of ["architecture", "pitfalls"]) {
      tick();
      store.requestKnowledgePageUpdate({ projectRoot: other.root, slug });
      tick();
      const context = store.getKnowledgePageContext({ projectRoot: other.root, slug });
      if (context.outcome !== "knowledge_page_context" || !("mode" in context)) throw new Error(context.outcome);
      store.saveKnowledgePage({
        projectRoot: other.root,
        slug,
        idempotencyKey: `other-${slug}`,
        reviewToken: context.reviewToken,
        sections: [{ heading: "A", content: "a", sourceSessionIds: [source] }],
      });
    }
    // One project has an arrival before its pages' positions; the other only a later Session.
    arrive("2030-01-09T10:00:00.000Z");
    finalize(store, other, { completedAt: "2030-01-11T10:00:00.000Z" });
    db.prepare(
      "UPDATE knowledge_pages SET reviewed_through_revision = (SELECT receipt_revision FROM sessions WHERE id = ?)",
    ).run(source);
    for (const order of [
      [project, other],
      [other, project],
    ]) {
      expect(answers(store, order)).toEqual(withoutCheck(() => answers(store, order)));
    }
    expect(same()).toEqual([1, 1]);
  });
});

/**
 * One project of `pages` written pages, all at reviewed revision 0, and `sessions` Sessions after their positions, so
 * that no page has a late arrival: the rows of the receipt index each read of a list covers, and its statements.
 */
function workload(pages: number, sessions: number) {
  const { store, db, project, source, arrive } = edges();
  for (let index = 0; index < sessions; index += 1) arrive("2030-02-01T10:00:00.000Z");
  const row = db.prepare("SELECT * FROM knowledge_pages WHERE slug = 'architecture'").get() as Record<string, unknown>;
  const columns = Object.keys(row).filter((column) => column !== "walk_seq");
  const insert = db.prepare(
    `INSERT INTO knowledge_pages (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  for (let index = 2; index < pages; index += 1) {
    const copy = { ...row, id: `copy-${index}`, slug: `copy-${index}` };
    insert.run(...columns.map((column) => copy[column as keyof typeof copy] as string));
  }
  // Every page has reviewed exactly the Session the first save cited; all later ones are unreviewed.
  db.prepare(
    "UPDATE knowledge_pages SET reviewed_through_revision = (SELECT receipt_revision FROM sessions WHERE id = ?)",
  ).run(source);
  const inRange = db.prepare(
    "SELECT COUNT(*) AS n FROM sessions WHERE project_id = ? AND receipt_revision > ? AND receipt_revision > 0 AND receipt_revision <= ?",
  );
  const read = () => {
    const { reads } = observeReads(db, () => store.listKnowledgePages({ projectId: project.id }));
    let rows = 0;
    for (const statement of reads.filter(({ sql }) => sql.includes("idx_sessions_project_receipt"))) {
      const [projectId, first, last] = statement.values as [string, string | number, number];
      const spans =
        typeof first === "string" ? (JSON.parse(first) as Array<[number, number]>) : [[first, last] as const];
      for (const [above, upTo] of spans) rows += (inRange.get(projectId, above, upTo) as { n: number }).n;
    }
    return { rows, statements: reads.length };
  };
  return { checked: read(), unchecked: withoutCheck(read) };
}

describe("the work of the arrival check", () => {
  it("adds pages and unreviewed Sessions instead of multiplying them", () => {
    const small = workload(4, 40);
    const morePages = workload(8, 40);
    const moreSessions = workload(4, 80);
    const both = workload(8, 80);
    // Every read of every page before: pages × Sessions.
    expect([small, morePages, moreSessions, both].map((size) => size.unchecked.rows)).toEqual([
      4 * 40,
      8 * 40,
      4 * 80,
      8 * 80,
    ]);
    // One read of the project's Sessions after the smallest reviewed revision.
    expect([small, morePages, moreSessions, both].map((size) => size.checked.rows)).toEqual([40, 40, 80, 80]);
    expect([morePages.checked.statements, moreSessions.checked.statements, both.checked.statements]).toEqual([
      small.checked.statements,
      small.checked.statements,
      small.checked.statements,
    ]);
    // Without the check each page adds its own read; with it the pages add none.
    expect(small.unchecked.statements - small.checked.statements).toBe(3);
    expect(both.unchecked.statements - both.checked.statements).toBe(7);
  });
});
