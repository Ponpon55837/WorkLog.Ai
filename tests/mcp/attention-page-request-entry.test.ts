import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

interface Place {
  id: string;
  root: string;
}

let c: EntryComputer;
let asking: Place;
let busy: Place;
let asked: string;

const request = async (place: Place, slug: string): Promise<string> => {
  const update = { projectRoot: place.root, slug, title: `Page ${slug}`, question: "A fictional question?" };
  return (await c.person("POST", "/knowledge-pages/update-requests", update)).page.id;
};
/** An Agent answers the request for a page from the project's one Session, so nothing about the page waits. */
const save = async (place: Place, slug: string, source: string): Promise<void> => {
  const page = { projectRoot: place.root, slug };
  const { reviewToken } = await c.agent("work_get_knowledge_page_context", page);
  const sections = [{ heading: "Rule", content: "A fictional rule.", sourceSessionIds: [source] }];
  const saved = await c.agent("work_save_knowledge_page", { ...page, idempotencyKey: slug, reviewToken, sections });
  expect(saved.outcome).toBe("knowledge_page_saved");
};
const finish = async (place: Place, source: string, from: number, through: number): Promise<void> => {
  for (let index = from; index <= through; index += 1) {
    await request(place, `done-${index}`);
    tick(1);
    await save(place, `done-${index}`, source);
  }
  tick(1);
};
/** One answer of the Dashboard's list of pages that wait: of a project, or of all. */
const waiting = (projectId?: string, more = "", at = c): Promise<Answered> =>
  at.person("GET", `/attention?kind=knowledge_page${projectId ? `&projectId=${projectId}` : ""}${more}`);
const pagesOf = (answer: Answered): string[] => answer.items.map((item: Answered) => item.sourceId);
const choose = async (action: "hide" | "snooze" | "restore"): Promise<void> => {
  const { items } = await waiting(asking.id, action === "restore" ? "&view=suppressed" : "");
  const { kind, sourceId, sourceRevision, preference } = items[0];
  const source = { projectId: asking.id, kind, sourceId, sourceRevision };
  await c.person("PATCH", "/attention/preferences", { ...source, expectedRevision: preference.revision, action });
};

beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
  asking = { id: await c.projectId(), root: c.root };
  const root = join(dirname(c.root), "busy");
  mkdirSync(root);
  const { id } = await c.person("POST", "/projects", { name: "Busy", rootPath: root });
  await c.person("PATCH", `/projects/${id}`, { status: "tracked" });
  busy = { id, root };
  asked = await request(asking, "architecture");
  tick();
});

describe("a page whose update was asked for, behind newer pages (#654)", () => {
  it("stays in the list with 199, 200 and 201 newer pages, of another project and of its own", async () => {
    for (const place of [busy, asking]) {
      const source = await c.finalize(`source-${place.id}`, { projectRoot: place.root });
      let done = 0;
      for (const newer of [199, 200, 201]) {
        await finish(place, source, done + 1, newer);
        done = newer;
        expect([newer, (await waiting()).total]).toEqual([newer, 1]);
        expect([newer, pagesOf(await waiting(asking.id))]).toEqual([newer, [asked]]);
      }
    }
    for (const action of ["hide", "snooze"] as const) {
      await choose(action);
      expect(pagesOf(await waiting(asking.id))).toEqual([]);
      await choose("restore");
      expect(pagesOf(await waiting(asking.id))).toEqual([asked]);
    }
    await c.person("PATCH", `/projects/${asking.id}`, { status: "paused" });
    expect((await waiting()).total).toBe(0);
  }, 60_000);

  it("is on one page of the list, of 55 asked for in the same millisecond", async () => {
    const all = [asked];
    for (let index = 0; index < 55; index += 1) all.push(await request(asking, `asked-${index}`));
    const seen: string[] = [];
    let cursor: string | undefined;
    const totals: unknown[] = [];
    do {
      const answer = await waiting(asking.id, `&limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      totals.push(answer.total);
      seen.push(...pagesOf(answer));
      cursor = answer.completeness.nextCursor;
    } while (cursor);
    expect(totals).toEqual([56, undefined, undefined]);
    expect(seen).toHaveLength(56);
    expect(new Set(seen)).toEqual(new Set(all));
  });

  it("is listed once when its source was voided too, and leaves when an Agent answers", async () => {
    const source = await c.finalize("source");
    tick();
    await save(asking, "architecture", source);
    expect(pagesOf(await waiting(asking.id))).toEqual([]);
    await c.person("PATCH", `/sessions/${source}/void`, { voided: true, reason: "Fixture." });
    await request(asking, "architecture");
    expect(pagesOf(await waiting(asking.id))).toEqual([asked]);
  });

  it("is told by the file to another computer", async () => {
    c = await entryComputer();
    const id = await request({ id: await c.projectId(), root: c.root }, "architecture");
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    expect(pagesOf(await waiting(await other.projectId(), "", other))).toEqual([id]);
  });
});
