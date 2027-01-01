// Random write histories on a real database: what the product stores, its export holds, and both import paths take it
// back with the same content. A history that starts from older data over a limit gets every such value listed instead.
// RT_HISTORIES and RT_FILES run more than the minute this takes by default (RT_SHARD/RT_SHARDS split them).
import { Buffer } from "node:buffer";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { finalizeSessionInputSchema, updateSessionMetadataInputSchema } from "../../packages/schema/src/index.js";
import {
  ProjectDataTransferError,
  readProjectDataImportFile,
  StoredValueTooLargeError,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { type Fixture, fixture } from "../helpers/repro-fixture.js";
import {
  contentOf,
  fillRow,
  finalizeInput,
  maskedExport,
  nested,
  oracle,
  R,
  textOf,
  V,
} from "../helpers/write-bounds.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SHARD = Number(process.env.RT_SHARD ?? 0);
const SHARDS = Number(process.env.RT_SHARDS ?? 1);
const HISTORIES = Number(process.env.RT_HISTORIES ?? 25);
const FILES = Number(process.env.RT_FILES ?? 24);

function random(seed: number) {
  let s = (seed * 2_654_435_761) >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4_294_967_296;
  };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  return { next, int, pick: <T>(list: readonly T[]) => list[int(0, list.length - 1)] as T };
}
type Random = ReturnType<typeof random>;

const UNITS = ["w", "\u6f22", "\u0001", "\u{1f600}", "e\u0301", '"\\', "token=abcdefgh ", "cookie:a=\n", "line\n"];

const BLOCK = "<private>a</private>";

interface Tally {
  refused: number;
  written: number;
  exported: number;
  listed: number;
  limits: Record<string, number>;
  /** How often each kind of write was stored. */
  stored: Record<string, number>;
}

/** One write of a random kind; the limits the product refused it for, or undefined when it stored. */
function write(
  f: Fixture,
  root: string,
  sessionId: string,
  r: Random,
  step: number,
  stored: Record<string, number>,
): StoredValueTooLargeError | "schema" | undefined {
  const unit = r.pick(UNITS);
  const { voided } = f.db
    .prepare("SELECT voided_at IS NOT NULL AS voided FROM sessions WHERE id = ?")
    .get(sessionId) as {
    voided: number;
  };
  const picked = r.pick([
    "append",
    "append",
    "replace",
    "files",
    "provenance",
    "changes",
    "title",
    "title",
    "hide",
    "hide",
    "void",
    "work",
    "finalize",
    "finalize",
  ]);
  // A voided Session takes no edit until it is restored.
  const kind = voided ? "void" : picked;
  try {
    if (kind === "append" || kind === "replace")
      f.store.updateSessionSummary({
        sessionId,
        idempotencyKey: `s${step}`,
        mode: kind,
        summary: `x${textOf(unit, r.int(1, 19_000))}x`,
      });
    else if (kind === "title")
      f.store.updateSessionTitle({
        sessionId,
        idempotencyKey: `t${step}`,
        title: `T${step}${textOf(unit, r.int(1, 290))}`,
      } as never);
    else if (kind === "hide") {
      const baseVersion = (f.store.getSessionById(sessionId) as unknown as { writeRevision: string }).writeRevision;
      f.store.updateSessionSummary({
        sessionId,
        idempotencyKey: `h${step}`,
        mode: "replace",
        summary: `${BLOCK} h${step}`,
        privateSelection: { baseVersion, blocks: [{ field: "summary", start: 0, end: BLOCK.length }] },
      } as never);
    } else if (kind === "void") {
      try {
        f.store.setSessionVoid({ sessionId, voided: !voided, reason: textOf(unit, 1_000) });
      } catch (error) {
        throw new Error("A void or a restore was refused.", { cause: error });
      }
    } else if (kind === "work")
      f.store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: `w${step}`,
          workSummary: {
            outcomes: [`o${textOf(unit, r.int(1, 3_900))}o`],
            scope: [],
            decisions: [],
            verification: [],
            nextSteps: [],
          },
        } as never,
        "web",
      );
    else if (kind === "finalize") {
      const depth = r.pick([1, 50, 99, 100, 101, 105, 5_000]);
      const size = r.pick([10, 1_000, 1_000, 700_000]);
      const input = finalizeInput(root, `f${step}`, {
        events: [{ type: "note", summary: "Event.", details: { ...nested(depth), text: textOf(unit, size) } }],
      });
      // Half of the calls skip the request schema: storage refuses by itself what a caller of the store sends.
      f.store.finalizeSession(
        (r.next() < 0.5 || depth === 5_000 ? finalizeSessionInputSchema.parse(input) : input) as never,
      );
    } else {
      const wide = unit === "\u0001" ? "u" : unit.replace(/[\n\\]/g, "q");
      const name = (i: number) => `d${step}/${i}/${textOf(wide, r.int(1, 900)).trim() || "n"}z`;
      const count = r.pick([1, 5, 200]);
      const metadata =
        kind === "files"
          ? { changedFiles: Array.from({ length: count }, (_, i) => name(i)) }
          : kind === "changes"
            ? { changedFileChanges: Array.from({ length: count }, (_, i) => ({ path: name(i), status: "modified" })) }
            : {
                changedFiles: ["src/a.ts"],
                changedFilesProvenance: [
                  {
                    path: "src/a.ts",
                    sources: ["agent"],
                    references: Array.from({ length: 20 }, (_, i) => `${step}-${i} ${textOf(unit, 950)}z`),
                  },
                ],
              };
      f.store.updateSessionMetadata(
        updateSessionMetadataInputSchema.parse({ sessionId, changedFilesMode: "merge", ...metadata }) as never,
      );
    }
    stored[kind] = (stored[kind] ?? 0) + 1;
    return undefined;
  } catch (error) {
    if (error instanceof StoredValueTooLargeError) return error;
    if ((error as Error).name === "ZodError" && /nest deeper/.test(String((error as Error).message))) return "schema";
    throw error;
  }
}

/** Puts the Session near a limit, as many small writes would, or past it, as an older version could. */
function seed(f: Fixture, sessionId: string, r: Random, legacy: boolean, row: boolean) {
  const set = (column: string, value: string) =>
    f.db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, sessionId);
  const over = legacy ? r.int(1, 30_000) : -r.int(0, 30_000);
  if (row) {
    fillRow(f, sessionId, legacy ? -r.int(2_000, 38_000) : 2_000 + r.int(0, 60_000));
    return;
  }
  const column = r.pick([
    "summary",
    "summary",
    "changed_files_json",
    "changed_file_changes_json",
    "changed_files_provenance_json",
  ]);
  if (column === "summary") set("summary", textOf("w ", V + over - 1) + "z");
  else {
    const n = Math.floor((V + over - 200) / 500);
    const pad = (i: number) => `p${i}/`.padEnd(400, "a");
    const items = Array.from({ length: n }, (_, i) => pad(i));
    const make = (list: string[]) =>
      column === "changed_files_json"
        ? list
        : column === "changed_file_changes_json"
          ? list.map((path) => ({ path, status: "modified" }))
          : [{ path: "src/a.ts", sources: ["agent"], references: list }];
    const base = JSON.stringify(make(items)).length;
    items.push("b".repeat(Math.max(1, V + over - base - 40)));
    set(column, JSON.stringify(make(items)));
  }
}

function history(seedNumber: number, tally: Tally) {
  const r = random(seedNumber + 1);
  const f = fixture();
  const { root, id } = f.project("h");
  const finalized = f.store.finalizeSession(
    finalizeSessionInputSchema.parse(finalizeInput(root, "first")) as never,
  ) as unknown as { session: { id: string } };
  const sessionId = finalized.session.id;
  const legacy = seedNumber % 5 === 4;
  const nearRow = seedNumber % 25 === 3 || seedNumber % 50 === 4;
  if (legacy || seedNumber % 5 !== 0) seed(f, sessionId, r, legacy, nearRow);
  // Copies of a block, whose marker is a fifth longer, and a title an import took.
  if (r.next() < 0.5)
    f.db
      .prepare(
        "INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at) VALUES (?, ?, 'note', 'E', ?, ?)",
      )
      .run(
        `copies-${seedNumber}`,
        sessionId,
        JSON.stringify({ log: BLOCK.repeat(r.int(60_000, 99_000)) }),
        "2026-03-01T00:00:00.000Z",
      );
  if (!nearRow && r.next() < 0.3)
    f.db
      .prepare("UPDATE sessions SET title = ? WHERE id = ?")
      .run(textOf(r.pick(["t", '"']), V - r.int(0, 60)), sessionId);
  const steps = nearRow ? 3 : r.int(2, 6);
  // A history that starts within the limits may never leave them.
  const before = legacy ? oracle(maskedExport(f, { projectIds: [id] })) : [];
  for (let step = 0; step < steps; step += 1) {
    const held = contentOf(f);
    const refused = write(f, root, sessionId, r, step, tally.stored);
    if (refused === undefined) {
      tally.written += 1;
      continue;
    }
    tally.refused += 1;
    // A refusal stores nothing, is over its limit, and grew what it is about.
    expect(contentOf(f)).toBe(held);
    if (refused === "schema") tally.limits.schema = (tally.limits.schema ?? 0) + 1;
    else {
      const { excess, held: stored } = refused;
      tally.limits[excess.limit] = (tally.limits[excess.limit] ?? 0) + 1;
      expect(excess.size).toBeGreaterThan(Math.max(excess.max, stored ?? 0));
      expect(refused.message).toContain(excess.size.toLocaleString("en-US"));
      expect(refused.message).toContain(excess.max.toLocaleString("en-US"));
    }
  }
  const bundle = maskedExport(f, { projectIds: [id] });
  const over = oracle(bundle);
  // written ⊆ exported: a history adds no limit the older data was not already over.
  for (const one of over) expect(before).toContain(one);
  const directory = makeTemporaryDirectory("rt659-");
  const target = join(directory, "export.json");
  try {
    if (over.length > 0) {
      let error: unknown;
      try {
        f.store.writeProjectDataExport({ projectIds: [id] }, target);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ProjectDataTransferError);
      const { limit, oversize } = error as ProjectDataTransferError;
      expect(limit).toBe("values");
      expect(oversize!.total).toBe(over.length);
      expect(
        oversize!.items.map((item) => `${item.table}${item.column ? `.${item.column}` : ""}:${item.limit}`).sort(),
      ).toEqual(over);
      expect(oversize!.items[0]!.sessionTitle).toBeTruthy();
      expect(existsSync(target)).toBe(false);
      expect(existsSync(`${target}.later`)).toBe(false);
      tally.listed += 1;
      // exported ⊆ imported, the other way: what the export refuses, both imports refuse.
      for (const path of IMPORT_PATHS) expect(() => importInto(path, bundle), path).toThrow();
      return;
    }
    f.store.writeProjectDataExport({ projectIds: [id] }, target);
    tally.exported += 1;
    // exported ⊆ imported, with the same content, on both paths and from the file itself.
    const text = readFileSync(target, "utf8");
    const written = JSON.parse(text) as ProjectDataExport;
    expect(written.tables).toEqual(bundle.tables);
    for (const path of IMPORT_PATHS)
      expect(importInto(path, written), path).toEqual({
        ...bundle.tables,
        // An imported project waits for the person to track it, by design.
        projects: bundle.tables.projects.map((project) => ({ ...project, status: "paused" })),
      });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function importInto(path: (typeof IMPORT_PATHS)[number], bundle: ProjectDataExport) {
  const destination = new WorkIntelligenceStore(":memory:");
  try {
    importThrough(path, destination, bundle);
    return destination.exportProjectData(everyProject(destination)).tables;
  } finally {
    destination.close();
  }
}

describe("write bounds: random data", () => {
  it(`written, exported and imported over ${HISTORIES} histories`, () => {
    const tally: Tally = { refused: 0, written: 0, exported: 0, listed: 0, limits: {}, stored: {} };
    let ran = 0;
    for (let seedNumber = 0; seedNumber < HISTORIES; seedNumber += 1) {
      if (seedNumber % SHARDS !== SHARD) continue;
      ran += 1;
      try {
        history(seedNumber, tally);
      } catch (error) {
        throw new Error(`history ${seedNumber}: ${String((error as Error).message).slice(0, 1_500)}`, { cause: error });
      }
    }
    console.log("HISTORIES", ran, JSON.stringify(tally));
  }, 600_000);

  it(`both import paths answer ${FILES} random files alike`, () => {
    const f = fixture();
    const { root, id } = f.project("q");
    f.store.finalizeSession(
      finalizeSessionInputSchema.parse(
        finalizeInput(root, "q", { events: [{ type: "note", summary: "Event.", details: { a: 1 } }] }),
      ) as never,
    );
    const base = JSON.stringify(f.store.exportProjectData({ projectIds: [id] }));
    const counts = { ran: 0, accepted: 0, refused: 0 };
    const destinations = { bundle: fixture().store, stream: fixture().store };
    const answer = (path: (typeof IMPORT_PATHS)[number], bundle: ProjectDataExport) => {
      try {
        importThrough(path, destinations[path], bundle);
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (let file = 0; file < FILES; file += 1) {
      if (file % SHARDS !== SHARD) continue;
      const r = random(90_000 + file);
      const bundle = JSON.parse(base) as ProjectDataExport;
      const session = bundle.tables.sessions[0] as unknown as Record<string, unknown>;
      const event = bundle.tables.work_events[0] as unknown as Record<string, unknown>;
      const kind = file % 50 === 7 ? "row" : r.pick(["value", "depth", "depth", "masked", "small"]);
      if (kind === "value")
        session[r.pick(["summary", "title"])] = textOf(r.pick(["w", "\u6f22", "\u{1f600}"]), V + r.int(-2, 2));
      else if (kind === "masked")
        event.details_json = JSON.stringify({ t: textOf("cookie:a=\n", Math.floor(V / 3.8) + r.int(-9_000, 30_000)) });
      else if (kind === "depth") event.details_json = JSON.stringify(nested(r.int(97, 103)));
      else if (kind === "small") event.summary = textOf(r.pick(UNITS), r.int(1, 5_000));
      else {
        session.summary = `x${"\u0001".repeat(V - 2)}x`;
        for (const column of ["changed_files_json", "changed_files_provenance_json", "changed_file_changes_json"])
          session[column] = JSON.stringify(["\u6f22".repeat(V - 4)]);
        const left =
          R - Buffer.byteLength(JSON.stringify(session)) - 1_200 + r.pick([-3, -1, 400, 1_300, 5_000, 90_000]);
        session.title = `${"\u0001".repeat(Math.floor(left / 6))}t`;
      }
      const [whole, stream] = IMPORT_PATHS.map((path) => answer(path, bundle));
      expect(stream, `file ${file} ${kind}`).toBe(whole);
      counts.ran += 1;
      counts[whole === "accepted" ? "accepted" : "refused"] += 1;
      if (whole !== "accepted") expect(whole).toMatch(/tables\.[a-z_]+\[\d+\]/);
    }
    console.log("FILES", JSON.stringify(counts));
  }, 600_000);

  it("never exports what the import refuses for having no project", () => {
    const f = fixture({ onDisk: true });
    const directory = makeTemporaryDirectory("rt659-");
    const target = join(directory, "export.json");
    const tally = { refused: 0, imported: 0 };
    // An empty database, then random rounds of projects added and deleted for good, ending empty again.
    const step = (held: Map<string, string>) => {
      if (held.size === 0) {
        expect(() => f.store.writeProjectDataExport(everyProject(f.store), target)).toThrow(
          "請至少選擇一個要匯出的專案。",
        );
        expect(() => f.store.exportProjectData(everyProject(f.store))).toThrow("請至少選擇一個要匯出的專案。");
        expect(existsSync(target)).toBe(false);
        tally.refused += 1;
        return;
      }
      f.store.writeProjectDataExport(everyProject(f.store), target);
      const written = JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport;
      expect(written.tables.projects).toHaveLength(held.size);
      for (const path of IMPORT_PATHS) expect(importInto(path, written).projects, path).toHaveLength(held.size);
      rmSync(target);
      tally.imported += 1;
    };
    try {
      const r = random(659);
      const held = new Map<string, string>();
      step(held);
      for (let round = 0; round < 12; round += 1) {
        if (held.size === 0 || r.next() < 0.4) {
          const { root, id } = f.project(`n${round}`);
          if (r.next() < 0.5)
            f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, `n${round}`)) as never);
          held.set(id, `Repro n${round}`);
        } else {
          const [id, name] = r.pick([...held]);
          f.store.deleteProject(id, name);
          held.delete(id);
        }
        step(held);
      }
      for (const [id, name] of held) f.store.deleteProject(id, name);
      held.clear();
      step(held);
      expect(tally.refused).toBeGreaterThan(1);
      expect(tally.imported).toBeGreaterThan(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("names the place of a stream row past the row limit", () => {
    const f = fixture();
    const { root, id } = f.project("e5");
    f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "e5")) as never);
    const bundle = f.store.exportProjectData({ projectIds: [id] });
    (bundle.tables.sessions[0] as unknown as Record<string, unknown>).summary = "x".repeat(R + 1);
    const directory = makeTemporaryDirectory("rt659-");
    try {
      writeFileSync(join(directory, "a.json"), JSON.stringify(bundle));
      expect(() =>
        readProjectDataImportFile(join(directory, "a.json"), { envelope: "bundle", spillPath: join(directory, "s") }),
      ).toThrow(/tables\.sessions\[0\] .*32 MiB/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("refuses a file row past the row limit is refused by both paths though masking would shrink it", () => {
    const f = fixture();
    const { root, id } = f.project("e9");
    f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "e9")) as never);
    const bundle = f.store.exportProjectData({ projectIds: [id] });
    const row = bundle.tables.sessions[0] as unknown as Record<string, unknown>;
    for (const column of ["summary", "title", "agent_client"]) row[column] = `cookie:a=${"\u0002".repeat(V - 20)}`;
    const answers = IMPORT_PATHS.map((path) => {
      try {
        importInto(path, bundle);
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(answers[0]).toMatch(/tables\.sessions\[0\] .*32 MiB/);
    expect(answers[1]).toBe(answers[0]);
  }, 60_000);
});
