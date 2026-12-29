// The path index holds the status of the one definition of a Session's verification state: of repeated keys SQLite reads
// the first, which a second reading by JSON.parse would not.
import { expect, it } from "vitest";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { STATUS_NAMES } from "../../packages/storage/src/session-path-rows.js";
import { all, run } from "../helpers/projector-toy.js";
import { at, fixture } from "../helpers/repro-fixture.js";
import { settle } from "../helpers/session-paths-world.js";

it.each<[string, (typeof STATUS_NAMES)[number], number]>([
  ['{"status":"passed","status":"failed"}', "passed", 0],
  ['{"status":"failed","status":"passed"}', "failed", 1],
  ['{"status":"passed","gaps":["One."]}', "passed", 0],
])("holds the status of %s", (stored, status, failed) => {
  const f = fixture();
  const project = f.project("one");
  const id = f.finalize(project, "k", { completedAt: at(1), files: ["a.ts"] });
  run(f.db, "UPDATE sessions SET verification_json = ? WHERE id = ?", stored, id);
  settle(f.db, SESSION_PATHS);
  expect(all(f.db, "SELECT status AS s FROM session_paths")).toEqual([{ s: STATUS_NAMES.indexOf(status) }]);
  expect(all(f.db, "SELECT failed_count AS n FROM path_stats")).toEqual([{ n: failed }]);
});
