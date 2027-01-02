// The path projection over random histories of the product's writers, with bad rows written by SQL between them (#659):
// whenever it is current it equals what the facts give. The other file of this pair runs another hash and time zone.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { closeStore, openStore, runHistories, settle } from "../helpers/session-paths-world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const zone = process.env.TZ;
afterEach(() => {
  process.env.TZ = zone;
});

describe("the path projection over random histories", () => {
  it("equals the facts with a 3-bit hash, which collides all the time, in Asia/Kathmandu", { timeout: 120_000 }, () => {
    process.env.TZ = "Asia/Kathmandu";
    const { checks, missing } = runHistories(3);
    expect(missing).toEqual([]);
    expect(checks).toBeGreaterThan(100);
  });
});

describe("a reader of the path projection", () => {
  it("answers one project's path without another's of the same text and hash", () => {
    const world = openStore();
    try {
      const { store, db, directory } = world;
      const finalize = (projectRoot: string, serial: number) => {
        const saved = store.finalizeSession({
          projectRoot,
          idempotencyKey: `s${serial}`,
          title: `Synthetic ${serial}`,
          summary: "Synthetic.",
          changedFiles: ["src/a.ts"],
        });
        if (saved.outcome !== "finalized") throw new Error(saved.outcome);
        return saved.session.id;
      };
      const [left, right] = ["left", "right"].map((name) => {
        const root = join(directory, name);
        mkdirSync(root);
        const { id } = store.addProject(name, root);
        store.updateProject(id, { status: "tracked" });
        return { id, root };
      });
      const own = [finalize(left!.root, 1), finalize(left!.root, 2)];
      finalize(right!.root, 3);
      settle(db, SESSION_PATHS);
      // The product's hash takes in the project, so only a collision gives two projects one.
      const planted = "UPDATE session_paths SET key_hash = (SELECT MAX(key_hash) FROM session_paths WHERE project = ?)";
      db.prepare(planted).run(db.prepare("SELECT walk_seq FROM projects WHERE id = ?").get(left!.id)!.walk_seq!);
      const idsOf = (rows: ReadonlyArray<{ id?: string }> = []) => rows.map(({ id }) => id).sort();
      for (const match of ["key", "exact"] as const) {
        const history = store.getFileHistory({ projectRoot: left!.root, paths: ["src/a.ts"], match });
        if (history.outcome !== "file_history") throw new Error(history.outcome);
        expect(idsOf(history.files[0]?.recent.items)).toEqual(own.sort());
        expect(history.files[0]?.totals.sessions).toBe(own.length);
      }
      const hotspot = store.getHotspotSessions({ projectId: left!.id, path: "src/a.ts" });
      expect(hotspot.outcome === "hotspot_sessions" && idsOf(hotspot.items)).toEqual(own.sort());
    } finally {
      closeStore(world);
    }
  });
});
