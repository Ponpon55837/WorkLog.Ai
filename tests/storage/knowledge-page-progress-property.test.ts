import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageContext, KnowledgePageSection, ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * One machine, random writes. The invariant is checked by a model written here from the rows: every Session the page's
 * position has passed and its reviewed revision covers was listed to someone (or passed by the person's own Web edit,
 * or cited before one and unchanged since it was reviewed), is unread history of the first version, or is not a
 * candidate under the stored basis. A voided source vouches for no files, and a cursor before the position moves nothing.
 */

const SLUG = "architecture";
const FILES = ["src/a.ts", "src/b.ts", "src/c.ts", "src/z.ts"];
const SEEDS = 24;
const STEPS = 45;
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface SessionRow {
  id: string;
  completed_at: string;
  voided_at: string | null;
  verification_json: string | null;
  changed_files_json: string;
  changed_files_confirmed: number | null;
  e: number;
}
interface Basis {
  lack: boolean;
  cited: string[];
  files: string[];
  linked: string[];
  h?: number;
}

const filesOf = (row: SessionRow | undefined): string[] | undefined => {
  if (!row) return undefined;
  const files = JSON.parse(row.changed_files_json || "[]") as unknown;
  if (!Array.isArray(files) || files.some((file) => typeof file !== "string")) return undefined;
  return files.length > 0 || row.changed_files_confirmed === 1 ? (files as string[]) : undefined;
};
const candidate = (row: SessionRow, basis: Basis) => {
  if (basis.cited.includes(row.id)) return false;
  const files = filesOf(row);
  return basis.lack || !files || basis.linked.includes(row.id) || files.some((file) => basis.files.includes(file));
};
/** A voided source vouches for no files. */
const citedFilesOf = (row: SessionRow | undefined) => (row?.voided_at === null ? filesOf(row) : undefined);
const visible = (row: SessionRow) =>
  row.voided_at === null && (JSON.parse(row.verification_json ?? "{}") as { status?: string }).status !== "in_progress";

function world(seed: number) {
  let state = seed * 7919 + 13;
  const random = () => {
    state = (Math.imul(state, 48271) >>> 0) % 2147483647;
    return state / 2147483647;
  };
  const below = (count: number) => Math.floor(random() * count);
  const one = <T>(values: readonly T[]) => values[below(values.length)]!;
  const chance = (share: number) => random() < share;

  const root = makeTemporaryDirectory("wi-progress-property-");
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  const store = new WorkIntelligenceStore(join(root, "work.db"));
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  let now = Date.UTC(2030, 5, 1);
  vi.setSystemTime(now);
  const tick = () => vi.setSystemTime((now += 1000));
  let keys = 0;
  const earlier = () => new Date(Date.UTC(2030, 0, 1) + below(2000) * 60_000).toISOString();
  const someFiles = () => (chance(0.12) ? undefined : [...new Set([one(FILES), ...(chance(0.3) ? [one(FILES)] : [])])]);
  const finalize = (extra: Record<string, unknown> = {}) => {
    tick();
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${(keys += 1)}`,
      title: `Session ${keys}`,
      summary: "Synthetic.",
      changedFiles: someFiles(),
      verification: { status: "passed" },
      ...extra,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result;
  };
  const rows = () =>
    new Map(
      (
        db
          .prepare(
            `SELECT id, completed_at, voided_at, verification_json, changed_files_json, changed_files_confirmed,
               receipt_revision AS e FROM sessions`,
          )
          .all() as unknown as SessionRow[]
      ).map((row) => [row.id, row]),
    );
  const page = () =>
    db
      .prepare(
        `SELECT id, version, sections_json, covered_through_completed_at AS c, covered_through_session_id AS i,
           reviewed_through_revision AS r, review_basis_json AS w FROM knowledge_pages WHERE slug = ?`,
      )
      .get(SLUG) as {
      id: string;
      version: number;
      sections_json: string;
      c: string | null;
      i: string | null;
      r: number;
      w: string | null;
    };
  const sectionsNow = () => JSON.parse(page().sections_json) as KnowledgePageSection[];
  const citedOf = (sections: readonly KnowledgePageSection[]) =>
    [...new Set(sections.flatMap((section) => section.sourceSessionIds ?? []))].sort().join();
  const beforePosition = (row: SessionRow, at = page()) =>
    at.c !== null && (row.completed_at < at.c || (row.completed_at === at.c && (at.i === null || row.id <= at.i)));

  /** The basis as the rows say it is now, written from the definition. */
  const currentBasis = (): Basis => {
    const sections = sectionsNow();
    const byId = rows();
    const citedIds = [...new Set(sections.flatMap((section) => section.sourceSessionIds ?? []))];
    const links = db
      .prepare("SELECT session_id AS a, related_session_id AS b FROM session_links WHERE removed_at IS NULL")
      .all() as Array<{ a: string; b: string }>;
    const linked = links.flatMap(({ a, b }) => [
      ...(citedIds.includes(a) ? [b] : []),
      ...(citedIds.includes(b) ? [a] : []),
    ]);
    return {
      lack:
        sections.length === 0 ||
        sections.some((section) => !(section.sourceSessionIds ?? []).some((id) => citedFilesOf(byId.get(id))?.length)),
      cited: citedIds,
      files: citedIds.flatMap((id) => citedFilesOf(byId.get(id)) ?? []),
      linked: linked.filter((id) => !citedIds.includes(id)),
    };
  };
  const given = new Set<string>();
  const limited = new Set<string>();
  const read = (extra: { reviewOnly?: boolean } = {}) => {
    tick();
    const result = store.getKnowledgePageContext({ projectRoot, slug: SLUG, ...extra });
    if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
    const context = result as KnowledgePageContext;
    // A review-only read also names the arrivals that match no section.
    const unmapped = (context as { unmappedSessions?: Array<{ id: string }> }).unmappedSessions ?? [];
    for (const session of [...context.sessions, ...unmapped]) given.add(session.id);
    return context;
  };
  const save = (input: Record<string, unknown>) => {
    tick();
    return store.saveKnowledgePage({ projectRoot, slug: SLUG, idempotencyKey: `save-${(keys += 1)}`, ...input });
  };
  const mark = (reviewToken: string, through?: string) => {
    tick();
    store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      reviewToken,
      ...(through ? { throughSessionId: through } : {}),
    });
  };
  const newOf = (context: KnowledgePageContext) =>
    context.sessions.filter((session) => session.reasons?.includes("new")).map((session) => session.id);

  // A page written after more Sessions than its first read lists is what gives it unread history.
  const sources = [finalize({ changedFiles: ["src/a.ts"] }), finalize({ changedFiles: ["src/b.ts"] })].map(
    (result) => result.session.id,
  );
  for (let index = 0; index < 62 + below(6); index += 1) finalize({ completedAt: earlier() });
  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const first = read();
  const firstSections = [
    { heading: "A", content: "a", sourceSessionIds: [sources[0]!] },
    { heading: "B", content: "b", sourceSessionIds: [sources[1]!] },
  ];
  // A first version is stored whole, or by a section update with or without a cursor.
  const firstShown = first.sessions.map((session) => session.id);
  // What the first read could show or leave as unread history; a Session received after it is neither.
  const receivedByFirstRead = Math.max(...[...rows().values()].map((row) => row.e));
  finalize({ completedAt: new Date(Date.UTC(2030, 0, 1)).toISOString(), changedFiles: ["src/a.ts"] });
  save({
    reviewToken: first.reviewToken,
    ...(seed % 3 === 0 ? { sections: firstSections } : { upsertSections: firstSections }),
    ...(seed % 3 === 2 ? { checkedThroughSessionId: one(firstShown) } : {}),
  });
  // A section update leaves the update request, under which a read lists no late Session: a full save clears it.
  if (seed % 3 !== 0) save({ reviewToken: read().reviewToken, sections: firstSections });

  const tokens: KnowledgePageContext[] = [];
  const open: Array<{ key: string; id: string }> = [];
  const known = () => [...rows().values()];
  const cited = () => sectionsNow().flatMap((section) => section.sourceSessionIds ?? []);
  const any = () => one(known()).id;
  const citable = () =>
    known()
      .filter(visible)
      .map((row) => row.id);
  const existing = (ids: readonly string[]) => ids.filter((id) => rows().get(id)?.voided_at === null);
  const content = (keep: number) =>
    ["A", "B"].map((heading, index) => {
      const before = sectionsNow()[index]?.sourceSessionIds ?? [];
      const pool = citable();
      const ids = chance(keep) ? existing(before) : [...existing(before).slice(1), one(pool)];
      return { heading, content: `c${(keys += 1)}`, sourceSessionIds: [...new Set(ids.length ? ids : [one(pool)])] };
    });
  const setFiles = (id: string, throughImport: boolean) => {
    const files = [...new Set([one(FILES), ...(chance(0.4) ? [one(FILES)] : [])])];
    tick();
    if (!throughImport) {
      store.updateSessionMetadata({ sessionId: id, changedFiles: files, changedFilesMode: "replace" });
      return;
    }
    const bundle = JSON.parse(
      JSON.stringify(store.exportProjectData({ projectIds: [projectId] })),
    ) as ProjectDataExport;
    for (const row of bundle.tables.sessions) {
      if (row.id !== id) continue;
      row.changed_files_json = JSON.stringify(files);
      row.changed_files_confirmed = 1;
      row.updated_at = row.content_updated_at = new Date().toISOString();
    }
    // The edited file also says its page is past what it was past: an import takes that as the peer's review.
    const passed = bundle.tables.knowledge_pages.some((entry) => {
      const through = String(entry.covered_through_completed_at ?? "");
      return String(rows().get(id)?.completed_at) <= through;
    });
    importChoosing(store, { bundle, strategy: "newer-wins" });
    if (passed) given.add(id);
  };

  const progress = () => {
    const { c, i, r, w } = page();
    return { c, i, r, w };
  };
  /** Runs a write with a cursor; one before the position leaves the whole progress as it was. */
  const withCursor = (cursor: string, write: () => void) => {
    const row = rows().get(cursor)!;
    const at = page();
    const behind = beforePosition(row, at) && !(row.completed_at === at.c && row.id === at.i);
    const before = progress();
    write();
    if (behind) expect(progress()).toEqual(before);
  };

  const actions: Array<[string, number, () => void]> = [
    ["add", 8, () => void finalize()],
    ["backfill", 8, () => void finalize({ completedAt: earlier() })],
    [
      "mark",
      14,
      () => {
        const context = read(chance(0.4) ? { reviewOnly: true } : {});
        const listed = newOf(context);
        if (chance(0.3)) tokens.push(context);
        else mark(context.reviewToken, listed.length === 0 ? undefined : chance(0.8) ? listed.at(-1) : one(listed));
      },
    ],
    [
      "mark with an earlier cursor",
      5,
      () => {
        const context = read();
        const cursor = one(citable());
        withCursor(cursor, () => mark(context.reviewToken, cursor));
      },
    ],
    [
      "section update with an earlier cursor",
      4,
      () => {
        const context = read();
        const cursor = one(citable());
        const sections = sectionsNow();
        const before = existing(sections.find((section) => section.heading === "A")?.sourceSessionIds ?? []);
        withCursor(cursor, () => {
          // Only a kept source list leaves the basis the read was judged by.
          if (before.length === 0) return;
          save({
            reviewToken: context.reviewToken,
            upsertSections: [{ heading: "A", content: `e${(keys += 1)}`, sourceSessionIds: before }],
            checkedThroughSessionId: cursor,
          });
        });
      },
    ],
    [
      "earlier token",
      5,
      () => {
        const context = tokens.splice(below(tokens.length), 1)[0];
        if (context) mark(context.reviewToken, newOf(context).at(-1));
      },
    ],
    [
      "section update",
      7,
      () => {
        const context = read();
        const listed = newOf(context);
        if (chance(0.3)) setFiles(one(existing(cited()).concat(any())), false);
        const pool = citable();
        const heading = one(["A", "B"]);
        const before = existing(sectionsNow().find((section) => section.heading === heading)?.sourceSessionIds ?? []);
        const saved = save({
          reviewToken: context.reviewToken,
          upsertSections: [
            {
              heading,
              content: `u${(keys += 1)}`,
              sourceSessionIds: before.length && chance(0.85) ? before : [one(pool)],
            },
          ],
          ...(chance(0.4) && listed.length ? { checkedThroughSessionId: listed.at(-1) } : {}),
        });
        if (saved.outcome === "knowledge_page_saved" && chance(0.6)) {
          const again = read();
          mark(again.reviewToken, newOf(again).at(-1));
        }
      },
    ],
    [
      "retry after a conflict",
      6,
      () => {
        const mine = read(chance(0.3) ? { reviewOnly: true } : {});
        if (chance(0.5)) setFiles(one(existing(cited()).concat(any())), false);
        const update = (heading: string, reviewToken: string) => {
          const before = existing(sectionsNow().find((section) => section.heading === heading)?.sourceSessionIds ?? []);
          return save({
            reviewToken,
            upsertSections: [
              { heading, content: `r${(keys += 1)}`, sourceSessionIds: before.length ? before : [one(citable())] },
            ],
          });
        };
        // The other writer lists nothing; the losing writer reads again, since the conflict hands no token.
        const focused = store.getKnowledgePageContext({ projectRoot, slug: SLUG, headings: ["B"] });
        if (focused.outcome !== "knowledge_page_context") throw new Error(focused.outcome);
        update("B", focused.reviewToken!);
        const conflict = update("A", mine.reviewToken);
        if (conflict.outcome !== "version_conflict") return;
        const saved = update("A", read().reviewToken);
        if (saved.outcome === "knowledge_page_saved") {
          const again = read();
          mark(again.reviewToken, newOf(again).at(-1));
        }
      },
    ],
    ["rewrite", 3, () => void save({ reviewToken: read().reviewToken, sections: content(0.7) })],
    [
      "web edit",
      4,
      () => {
        tick();
        const before = page();
        const citedBefore = new Set(cited());
        store.updateKnowledgePage({ pageId: before.id, sections: content(0.7) });
        for (const row of known()) {
          if (visible(row) && !beforePosition(row, before) && beforePosition(row)) given.add(row.id);
          if (citedBefore.has(row.id) && row.e <= before.r) given.add(row.id);
        }
      },
    ],
    [
      "maintenance",
      4,
      () => {
        const finished = finalize({ maintainedKnowledgePages: [SLUG] });
        if (finished.knowledgePagesAcknowledged?.length) given.add(finished.session.id);
      },
    ],
    [
      "void or restore",
      5,
      () => {
        const row = one(known());
        tick();
        store.setSessionVoid({
          sessionId: row.id,
          voided: row.voided_at === null,
          ...(row.voided_at === null ? { reason: "Fixture." } : {}),
        });
      },
    ],
    [
      "void or restore a source",
      4,
      () => {
        const id = one(cited().concat(any()));
        const row = rows().get(id);
        if (!row) return;
        tick();
        store.setSessionVoid({
          sessionId: id,
          voided: row.voided_at === null,
          ...(row.voided_at === null ? { reason: "Fixture." } : {}),
        });
        // A Session no source shares anything with, recorded behind the position: it waits when a section lacks
        // evidence, a voided source vouching for nothing.
        const late = finalize({ completedAt: earlier(), changedFiles: ["src/z.ts"] }).session.id;
        const waits = currentBasis().lack && beforePosition(rows().get(late)!);
        const listed = store.listKnowledgePages({ projectRoot });
        if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
        if (waits) expect(listed.items.find((item) => item.slug === SLUG)!.newSessionCount).toBeGreaterThan(0);
        const context = read();
        mark(context.reviewToken, newOf(context).at(-1));
      },
    ],
    [
      "completion time",
      4,
      () => {
        tick();
        store.updateSessionMetadata({ sessionId: one(citable()), completedAt: earlier() });
      },
    ],
    [
      "link",
      5,
      () => {
        tick();
        const [left, right] = [chance(0.6) ? one(existing(cited()).concat(any())) : any(), any()];
        if (left !== right)
          store.linkSessions(
            { sessionId: left, relatedSessionId: right, relation: "related", linked: chance(0.8) },
            "agent",
          );
      },
    ],
    ["change files by update", 5, () => setFiles(any(), false)],
    ["change files by import", 2, () => setFiles(any(), true)],
    ["change a source", 6, () => setFiles(one(existing(cited()).concat(any())), chance(0.2))],
    [
      "start a record",
      3,
      () => {
        const key = `open-${(keys += 1)}`;
        const started = finalize({ idempotencyKey: key, verification: { status: "in_progress" } });
        open.push({ key, id: started.session.id });
        const context = read();
        const heading = one(["A", "B"]);
        const before = existing(sectionsNow().find((section) => section.heading === heading)?.sourceSessionIds ?? []);
        save({
          reviewToken: context.reviewToken,
          upsertSections: [{ heading, content: "s", sourceSessionIds: [...before, started.session.id] }],
        });
      },
    ],
    [
      "complete in place",
      4,
      () => {
        const started = open.splice(below(open.length), 1)[0];
        if (!started) return;
        finalize({
          // The key of a record deleted for good makes no other one: that work goes on under a new key.
          ...(rows().has(started.id) ? { idempotencyKey: started.key } : {}),
          changedFiles: [one(FILES)],
          ...(chance(0.4) ? { relatedSessionIds: [one(citable())] } : {}),
        });
      },
    ],
    [
      "delete a source",
      2,
      () => {
        const id = one(existing(cited()).concat(any()));
        tick();
        if (rows().get(id)?.voided_at === null)
          store.setSessionVoid({ sessionId: id, voided: true, reason: "Fixture." });
        store.deleteSession(id);
      },
    ],
  ];
  const total = actions.reduce((sum, [, weight]) => sum + weight, 0);

  const violations = (action: string, step: number) => {
    const at = page();
    if (at.w === null) return [];
    const basis = JSON.parse(at.w) as Basis;
    return known()
      .filter(
        (row) =>
          visible(row) &&
          beforePosition(row, at) &&
          row.e <= at.r &&
          !given.has(row.id) &&
          !limited.has(row.id) &&
          row.e > receivedByFirstRead &&
          candidate(row, basis),
      )
      .map((row) => `seed ${seed} step ${step} (${action}): passed ${row.id} without listing it`);
  };

  return {
    step(step: number) {
      let roll = random() * total;
      const [action, , run] = actions.find(([, weight]) => (roll -= weight) < 0)!;
      const before = page();
      const citedBefore = citedOf(sectionsNow());
      const stored = before.w === null ? undefined : (JSON.parse(before.w) as Basis);
      const judged = currentBasis();
      const unrelated = known().filter(
        (row) => visible(row) && (!candidate(row, judged) || (stored !== undefined && !candidate(row, stored))),
      );
      run();
      // The documented limit: once an Agent's write changes the citations, what was judged unrelated before is not listed
      // again. A Web edit is held to the citations it saves.
      if (action !== "web edit" && citedOf(sectionsNow()) !== citedBefore)
        for (const row of unrelated) limited.add(row.id);
      expect(violations(action, step)).toEqual([]);
      return action;
    },
    /** Reading and marking until nothing is listed leaves the page fresh. */
    converge() {
      for (let round = 0; round < 80; round += 1) {
        const context = read();
        if (!context.sessions.some(({ reasons }) => reasons?.some((r) => r === "new" || r === "late"))) break;
        mark(context.reviewToken, newOf(context).at(-1));
        expect(violations("converge", round)).toEqual([]);
      }
      const listed = store.listKnowledgePages({ projectRoot });
      if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
      const entry = listed.items.find((item) => item.slug === SLUG)!;
      expect(`seed ${seed}: ${entry.newSessionCount} left`).toBe(`seed ${seed}: 0 left`);
    },
  };
}

describe("Knowledge page progress over random writes on one machine", () => {
  const done = new Set<string>();

  it.each(Array.from({ length: SEEDS }, (_, index) => index + 1))(
    "never passes a candidate it did not list, and converges: seed %i",
    { timeout: 60_000 },
    (seed) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const machine = world(seed);
      for (let step = 0; step < STEPS; step += 1) done.add(machine.step(step));
      machine.converge();
    },
  );

  it("took every kind of step", () => {
    expect(done.size).toBe(21);
  });
});
