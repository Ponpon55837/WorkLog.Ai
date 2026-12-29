import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { CURSOR_MAX_LENGTH, RECORD_ID_MAX_LENGTH } from "../../packages/core/src/index.js";
import { finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { omissionWorld } from "../helpers/omission-world.js";

// What a write stores, a read takes back: for all v, writable(v) implies readable(v). Values come from the bounds of the
// write schema, are written, and are then copied out of one answer into the next request.

type Answer = Record<string, any>;
type World = ReturnType<typeof omissionWorld>;

const CONTRACT_INDEX_URI = "work-intelligence://agent/tool-contracts";
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect(world: World) {
  buildProjections(world.store);
  const client = new Client({ name: "write-then-read", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWorkIntelligenceMcpServer(world.store, "9.9.9-test", LATEST_SCHEMA_VERSION);
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const read = async (operation: string, args: object): Promise<Answer> => {
    const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: args } });
    return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as Answer;
  };
  return { client, read };
}

function newWorld() {
  const world = omissionWorld();
  cleanups.push(() => world.close());
  return { world, project: world.addProject("apiary") };
}

/** Whether the write schema takes this path. */
function writable(path: string): boolean {
  const { changedFiles, changedFileChanges } = finalizeSessionInputSchema.shape;
  const rename = [{ path: "new.ts", status: "renamed", previousPath: path }];
  return changedFiles.safeParse([path]).success && changedFileChanges.safeParse(rename).success;
}

const PATH_BOUND = finalizeSessionInputSchema.shape.changedFiles.element.maxLength!;
const FILLERS = ["x", '"', "\u0001", "漢", "e\u0301", "\ud800", "😀"];

function longest(head: string, filler: string): string {
  return head + filler.repeat(Math.floor((PATH_BOUND - head.length) / filler.length));
}

/** Every character of ASCII alone, first, last and inside; the odd shapes; and each filler up to the bound. */
function pathValues(): string[] {
  const characters = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));
  return [
    ...characters.flatMap((each) => [each, `${each}a`, `b${each}`, `c${each}d`, `${each}/e`, `./ f${each}/g`]),
    ...["~tmp/a.ts", "~/a.ts", "x:notes/a.ts", "C:", "src/tab\tname.ts", "...", "a..b", "a/..b", "./ lead.ts", "./ /."],
    ...["", "~", "x:", "./", "./ "].flatMap((head) => FILLERS.map((filler) => longest(head, filler))),
  ];
}

describe("a value a write stores, copied from an answer into the next read", () => {
  it("takes every stored path, as a changed file and as the old name of a rename", { timeout: 60_000 }, async () => {
    const { world, project } = newWorld();
    const written: Array<{ sent: string; id: string; renamed: string }> = [];
    let refused = 0;
    for (const [index, sent] of pathValues().entries()) {
      const renamed = `renamed-${index}.ts`;
      const changes = [{ path: renamed, status: "renamed", previousPath: sent }];
      try {
        if (!writable(sent)) throw new Error("The schema refuses it.");
        const id = world.session(project.root, `Old ${index}`, { changedFiles: [sent] });
        world.session(project.root, `New ${index}`, { changedFiles: [renamed], changedFileChanges: changes });
        written.push({ sent, id, renamed });
      } catch {
        refused += 1;
      }
    }
    // Absolute, parent, empty and U+0000 paths are refused; most of the rest is stored.
    expect(refused).toBeGreaterThan(0);
    expect(written.length).toBeGreaterThan(700);
    const { read } = await connect(world);
    const history = (path: string, match: string) =>
      read("work_get_file_history", { projectRoot: project.root, paths: [path], match, limit: 10 });
    let named = 0;
    for (const { sent, id, renamed } of written) {
      const label = JSON.stringify(sent.slice(0, 20));
      const session = (await read("work_get_session", { sessionId: id, view: "handoff" })).session as Answer;
      const stored = session.files[0].path as string;
      const digest = (await history(renamed, "key")).files[0].recent.items[0] as Answer;
      // At the bound the old name can be too wide to give; it is then marked, not cut.
      const previous = (digest.renamedFrom.previousPaths ?? []) as string[];
      if (previous.length === 0) expect(digest.renamedFrom, label).toEqual({ omitted: true });
      else {
        named += 1;
        const { cursor } = digest.renamedFrom;
        const earlier = await read("work_get_file_history", { projectRoot: project.root, paths: previous, cursor });
        expect(earlier.outcome, label).toBe("file_history_page");
      }
      for (const path of [stored, ...previous]) {
        for (const match of ["key", "exact"]) {
          const answer = await history(path, match);
          expect(answer.error, label).toBeUndefined();
          expect(answer.files[0].totals.sessions, label).toBeGreaterThan(0);
          expect(JSON.stringify(answer).length, label).toBeLessThanOrEqual(4_000);
        }
      }
    }
    expect(named).toBeGreaterThan(700);
  });

  it("still refuses what lies outside the project or is no path", async () => {
    const { world, project } = newWorld();
    const { read } = await connect(world);
    for (const path of ["", "/etc/passwd", "../q", "a/../../q", "a\\..\\b", "\\\\server\\share", "a\0b"]) {
      const answer = await read("work_get_file_history", { projectRoot: project.root, paths: [path] });
      expect(answer.error, JSON.stringify(path)).toBe("Invalid file history query.");
    }
    // Any other name is looked up in the project's records alone: one no record holds finds nothing, and opens no file.
    const paths = ["C:\\temp\\a.ts", "~/.ssh/id_rsa"];
    const { files } = await read("work_get_file_history", { projectRoot: project.root, paths });
    expect((files as Answer[]).map((file) => file.totals.sessions)).toEqual([0, 0]);
  });

  it("does not give an old name that no read takes", async () => {
    const { world, project } = newWorld();
    // The write keeps this POSIX name as `a/../b`; Git's own rename list has no bound on a name.
    const changes = [{ path: "new.ts", status: "renamed", previousPath: "a\\..\\b" }];
    world.session(project.root, "Parent segment", { changedFiles: ["new.ts"], changedFileChanges: changes });
    const id = world.session(project.root, "Too long", { changedFiles: ["long.ts"] });
    const long = [{ path: "long.ts", status: "renamed", previousPath: "l".repeat(PATH_BOUND + 1) }];
    world.store.databaseHandle
      .prepare("UPDATE sessions SET changed_file_changes_json = ? WHERE id = ?")
      .run(JSON.stringify(long), id);
    const { read } = await connect(world);
    for (const path of ["new.ts", "long.ts"]) {
      const answer = await read("work_get_file_history", { projectRoot: project.root, paths: [path] });
      expect(answer.files[0].recent.items[0].renamedFrom, path).toEqual({ omitted: true });
    }
  });

  it("keeps a file history of the longest paths in its budget and marks a cut one", { timeout: 60_000 }, async () => {
    const { world } = newWorld();
    const project = world.addProject("\u0001".repeat(120));
    const asked = FILLERS.map((filler, set) => [0, 1, 2].map((index) => longest(`./${set}${index}`, filler)));
    for (const path of asked.flat()) {
      for (let count = 0; count < 6; count += 1) {
        const texts = { decisions: ["\u0001".repeat(300)], nextSteps: ["\u0001".repeat(300)] };
        // The widest old name each text level gives, so that the hint and its cursor count too.
        const previousPath = `old/${"o".repeat(count % 2 ? 100 : 900)}`;
        const changes = [{ path, status: "renamed", previousPath }];
        const files = { changedFiles: [path], changedFileChanges: changes };
        world.session(project.root, "\u0001".repeat(200), { ...files, ...texts });
      }
    }
    for (let count = 0; count < 5; count += 1) {
      world.knowledge(project.root, "\u0001".repeat(80), { appliesTo: ["**/*"] });
    }
    // The widest ids an import can bring and a read takes.
    const db = world.store.databaseHandle;
    db.exec("PRAGMA foreign_keys = OFF");
    const wide = "replace(hex(zeroblob(82)), '0', char(1)) || id";
    db.exec(`UPDATE knowledge SET id = ${wide}; UPDATE sessions SET id = ${wide}`);
    const { read } = await connect(world);
    for (const [set, paths] of asked.entries()) {
      const scope = { projectRoot: project.root };
      const label = JSON.stringify(FILLERS[set]);
      for (const [count, budget] of [
        [1, 4_000],
        [2, 7_000],
        [3, 10_000],
      ] as const) {
        const answer = await read("work_get_file_history", { ...scope, paths: paths.slice(0, count) });
        expect(JSON.stringify(answer).length, `${label} ${count}`).toBeLessThanOrEqual(budget);
        for (const [index, file] of (answer.files as Answer[]).entries()) {
          expect(file.pathTruncated === undefined, label).toBe(file.path === paths[index]);
          expect(file.recent.items[0].renamedFrom.cursor, label).toBeDefined();
          expect(file.recent.items.length, label).toBeGreaterThan(0);
        }
        if (count > 1) continue;
        const { nextCursor } = answer.files[0].recent.completeness as Answer;
        const page = await read("work_get_file_history", { ...scope, paths: [paths[0]], cursor: nextCursor });
        expect(page.outcome, label).toBe("file_history_page");
        expect(JSON.stringify(page).length, label).toBeLessThanOrEqual(4_000);
      }
    }
  });

  it("gives a record id only when an operation takes it", async () => {
    const { world, project } = newWorld();
    const steps = { changedFiles: ["a.ts"], nextSteps: ["Check the gate."], decisions: ["Keep the gate."] };
    const day = { completedAt: "2026-02-02T12:00:00.000Z" };
    const [longestId, tooLong] = [RECORD_ID_MAX_LENGTH, RECORD_ID_MAX_LENGTH + 50].map((length) => {
      const id = world.session(project.root, `Id of ${length}`, { ...steps, ...day });
      const wide = "w".repeat(length);
      const db = world.store.databaseHandle;
      db.exec("PRAGMA foreign_keys = OFF");
      db.prepare("UPDATE sessions SET id = ? WHERE id = ?").run(wide, id);
      db.prepare("UPDATE outstanding_items SET source_session_id = ? WHERE source_session_id = ?").run(wide, id);
      db.prepare("UPDATE session_decisions SET session_id = ? WHERE session_id = ?").run(wide, id);
      return wide;
    });
    const { read } = await connect(world);
    const files = await read("work_get_file_history", { projectRoot: project.root, paths: ["a.ts"] });
    const report = await read("work_get_report", { period: "week", date: "2026-02-02", projectRoot: project.root });
    for (const [answer, marks] of [
      [files, ["idOmitted"]],
      [report, ["idOmitted", "sessionIdOmitted", "sourceSessionIdsOmittedCount"]],
    ] as const) {
      const text = JSON.stringify(answer);
      expect(text).toContain(`"${longestId}"`);
      expect(text).not.toContain(tooLong);
      for (const mark of marks) expect(text).toContain(`"${mark}":`);
    }
    expect((await read("work_get_session", { sessionId: longestId })).session.id).toBe(longestId);
    expect((await read("work_get_session", { sessionId: tooLong })).error).toBeDefined();
  });

  it("reads the full report of the period the preview was for, whatever today is", async () => {
    const { world, project } = newWorld();
    const other = world.addProject("orchard");
    for (const root of [project.root, other.root]) {
      const changed = { changedFiles: ["src/gate.ts"] };
      world.session(root, "Then, gate \u0001", { ...changed, completedAt: "2026-02-03T12:00:00.000Z" });
      world.session(root, "Then, fence", { ...changed, completedAt: "2026-02-04T12:00:00.000Z" });
      world.session(root, "Later, gate", { ...changed, completedAt: "2026-03-20T12:00:00.000Z" });
    }
    const { read } = await connect(world);
    let cursorPages = 0;
    for (const period of [
      ...["day", "week", "month"].map((each) => ({ period: each, date: "2026-02-04" })),
      { from: "2026-02-03", to: "2026-02-03" },
    ]) {
      for (const scope of [{}, { projectRoot: project.root }, { projectId: other.id }]) {
        for (const filter of [{}, { evidenceKind: "changed-files" }, { evidenceQuery: "gate" }]) {
          const query = { ...period, ...scope, ...filter };
          const first = await read("work_get_report", { ...query, limit: 1 });
          const cursor = first.completeness?.nextCursor;
          const pages = [first, ...(cursor ? [await read("work_get_report", { ...query, limit: 1, cursor })] : [])];
          cursorPages += pages.length - 1;
          for (const { projection } of pages) {
            const { source, details, ...args } = projection.readWith;
            expect(source).toBe("work_get_session");
            const full = await read(details, args);
            expect(full, JSON.stringify(query)).toEqual(await read(details, { ...query, view: "full" }));
            expect([full.period, full.range]).toEqual([first.period, first.range]);
          }
        }
      }
    }
    expect(cursorPages).toBeGreaterThan(0);
  });

  it("names what the suggested tool of a conflict needs beside the session id", async () => {
    const { world, project } = newWorld();
    const { client, read } = await connect(world);
    const write = async (name: string, operation: string, args: object): Promise<Answer> => {
      const result = await client.callTool({ name, arguments: { operation, arguments: args } });
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as Answer;
    };
    const finalize = (args: object) => write("work_write_idempotent", "work_finalize_session", args);
    const workSummary = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
    const request = {
      projectRoot: project.root,
      idempotencyKey: "gate",
      title: "Gate",
      changedFiles: [],
      verification: { status: "not_run" },
      workSummary,
    };
    await finalize({ ...request, summary: "Hung the gate." });
    const summary = "Hung the gate again.";
    const conflict = await finalize({ ...request, summary });
    expect(conflict).toMatchObject({ outcome: "idempotency_conflict", suggestedToolNeeds: "idempotencyKey" });
    const { sessionId, suggestedTool, suggestedToolNeeds } = conflict;
    const update = (args: object) => write("work_write_overwrite", suggestedTool, { sessionId, summary, ...args });
    expect(JSON.stringify(await update({}))).toContain(suggestedToolNeeds);
    // The key of the refused request does: the keys of the two writes are apart.
    const saved = await update({ [suggestedToolNeeds]: request.idempotencyKey });
    expect(saved).toMatchObject({ outcome: "summary_updated" });
    expect((await read("work_get_session", { sessionId })).session.summary).toBe(summary);
  });

  it("has one bound for every cursor and one for every record id a read takes", async () => {
    const { world } = newWorld();
    const { client } = await connect(world);
    const text = async (uri: string) =>
      ((await client.readResource({ uri })).contents as Array<{ text: string }>)[0]!.text;
    const names = [...(await text(CONTRACT_INDEX_URI)).matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1]!);
    const bounds: Record<string, Set<number | undefined>> = { cursor: new Set(), sessionId: new Set() };
    for (const name of names) {
      const contract = await text(`${CONTRACT_INDEX_URI}/${name}`);
      const input = JSON.parse(contract.match(/Input schema[^\n]*\n```json\n([\s\S]*?)\n```/)![1]!) as {
        properties: Record<string, { maxLength?: number }>;
      };
      // This one's `cursor` is no list position: it is the reviewToken of the read before.
      const tokens = name === "work_get_knowledge_page_context";
      if (tokens) expect(input.properties.cursor!.maxLength).toBe(input.properties.sessionsSeenIn!.maxLength);
      for (const [key, found] of Object.entries(bounds)) {
        if (input.properties[key] && !(tokens && key === "cursor")) found.add(input.properties[key].maxLength);
      }
    }
    expect([...bounds.cursor!]).toEqual([CURSOR_MAX_LENGTH]);
    expect([...bounds.sessionId!]).toEqual([RECORD_ID_MAX_LENGTH]);
  });
});
