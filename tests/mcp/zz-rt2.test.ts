import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { gitSpawn } from "../helpers/git-spawn.js";
import { git } from "../helpers/monorepo.js";
vi.mock("node:child_process", async (o) => (await import("../helpers/git-spawn.js")).withGitSpawn(await o()));
type Any = any;
const undo: Array<() => unknown> = [];
afterEach(async () => { gitSpawn.reset(); for (const f of undo.splice(0).reverse()) await f(); });

/** Orchard at `top`, following worktrees; `wt` is its linked worktree. */
async function world() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "rt2-")));
  undo.push(() => rmSync(base, { recursive: true, force: true }));
  const top = join(base, "orchard"), wt = join(base, "picker");
  mkdirSync(top); git(top, "init", "-q", "-b", "main");
  writeFileSync(join(top, "a.txt"), "a\n"); git(top, "add", "."); git(top, "commit", "-q", "-m", "first");
  git(top, "worktree", "add", "-q", "-b", "picker", wt);
  const open = (n: string): Any => { const s = new WorkIntelligenceStore(join(base, `${n}.sqlite`), { backup: { directory: join(base, `b-${n}`) } }); undo.push(() => s.close()); return s; };
  const store = open("w"), user = open("w");
  const add = (name: string, root: string, s = store) => { const { id } = s.addProject(name, root); s.updateProject(id, { status: "tracked" }); return id as string; };
  const p = add("Orchard", top); await store.setProjectFollowWorktrees(p, true);
  const connect = async (s: Any) => {
    const client = new Client({ name: "rt2", version: "1" }), [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createWorkIntelligenceMcpServer(s, "9.9.9", LATEST_SCHEMA_VERSION).connect(b), client.connect(a)]);
    undo.push(() => client.close());
    const call = async (name: string, operation: string, args: object): Promise<Any> => JSON.parse(((await client.callTool({ name, arguments: { operation, arguments: args } })) as Any).content[0].text);
    return {
      call, read: (root: string) => call("work_read", "work_get_project_status", { projectRoot: root }),
      fin: (root: string, key: string, more: Any = {}) => call("work_write_idempotent", "work_finalize_session", { projectRoot: root, idempotencyKey: key, title: key, summary: key, workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] }, changedFiles: [], verification: { status: "passed" }, ...more }),
      done: (sessionId: string) => call("work_write_overwrite", "work_update_session_metadata", { sessionId, verification: { status: "passed" }, completedAtNow: true }),
    };
  };
  const row = (key: string, s = store) => s.db.prepare("SELECT * FROM sessions WHERE idempotency_key = ?").get(key);
  const base_ = (id: string, s = store) => s.db.prepare("SELECT details_json FROM work_events WHERE session_id = ?").all(id).map((e: Any) => JSON.parse(e.details_json ?? "{}")).find((d: Any) => d.field === "segmentBase");
  const exported = (s = store) => JSON.stringify(s.exportProjectData({ type: "project", projectId: p }));
  return { base, top, wt, open, store, user, add, p, connect, ...(await connect(store)), row, segment: base_, exported };
}
const START = { verification: { status: "in_progress" } };

it("F1 a record completed on the Web keeps no identity and does not reset the next start", async () => {
  const w = await world(); await w.fin(w.wt, "s", START);
  const { id } = w.row("s"), { local } = w.segment(id);
  w.store.updateSessionVerification(id, { status: "passed" }, "web");
  await w.read(w.wt);
  await w.call("work_write_overwrite", "work_update_session_metadata", { sessionId: id, completedAtNow: true });
  expect.soft(w.exported().includes(local)).toBe(false);
  await w.fin(w.wt, "next", START);
  expect.soft(w.row("next").started_at).not.toBeNull();
});
it("F1 an imported record completed by its id keeps no identity", async () => {
  const w = await world(); await w.fin(w.wt, "s", START);
  const { id } = w.row("s"), { local } = w.segment(id), other = w.open("second");
  other.importProjectData({ bundle: JSON.parse(w.exported()) }); other.updateProject(w.p, { status: "tracked" });
  await (await w.connect(other)).done(id);
  expect(JSON.parse(w.row("s", other).verification_json).status).toBe("passed");
  expect(w.exported(other).includes(local)).toBe(false);
});
it("F2 no answer carries the identity", async () => {
  const w = await world(); writeFileSync(join(w.wt, "a.txt"), "dirty\n");
  await w.fin(w.wt, "s", { ...START, baselineChangedFiles: ["a.txt"] });
  const { id } = w.row("s"), { local } = w.segment(id);
  expect(JSON.stringify(await w.call("work_read", "work_get_session", { sessionId: id })).includes(local)).toBe(false);
});
it("F3 the start of a worktree rebuilt at the same path is its own HEAD", async () => {
  const w = await world(); git(w.wt, "commit", "-q", "--allow-empty", "-m", "old");
  await w.read(w.wt);
  git(w.top, "worktree", "remove", "--force", w.wt); git(w.top, "worktree", "add", "-q", "-b", "second", w.wt, "main");
  const head = git(w.wt, "rev-parse", "HEAD");
  await w.fin(w.wt, "s", START);
  expect.soft(w.segment(w.row("s").id).headCommit).toBe(head);
  writeFileSync(join(w.wt, "new.ts"), "n\n"); git(w.wt, "add", "."); git(w.wt, "commit", "-q", "-m", "work");
  await w.fin(w.wt, "s", { changedFiles: ["new.ts"] });
  expect.soft(JSON.parse(w.row("s").changed_file_changes_json)).toHaveLength(1);
});
it("F3 a remembered read with no commit falls back to the HEAD seen at the start", async () => {
  const w = await world(); git(w.wt, "switch", "-q", "--orphan", "unborn");
  await w.read(w.wt);
  writeFileSync(join(w.wt, "seed.ts"), "x\n"); git(w.wt, "add", "."); git(w.wt, "commit", "-q", "-m", "seed");
  await w.fin(w.wt, "s", START);
  const { id } = w.row("s"); expect.soft(w.segment(id)).toBeDefined();
  await w.done(id);
  expect.soft(w.row("s").commit_sha).toBe(git(w.wt, "rev-parse", "HEAD"));
});
for (const [name, give] of Object.entries<(w: Any) => void>({
  registered: (w) => void w.add("Own", w.wt, w.user),
  ignored: (w) => w.user.updateProject(w.user.addProject("Own", w.wt).id, { status: "ignored" }),
})) for (const tool of ["finalize", "metadata", "backfill"])
  it(`F4 the worktree is ${name} while ${tool} reads Git: nothing is written`, async () => {
    const w = await world(); await w.fin(w.wt, "s", START);
    const { id } = w.row("s"); git(w.wt, "commit", "-q", "--allow-empty", "-m", "late");
    let fired = false; gitSpawn.after = (c: Any) => { if (c.sync && !fired) { fired = true; give(w); } };
    if (tool === "finalize") await w.fin(w.wt, "s"); else if (tool === "metadata") await w.done(id);
    else await w.call("work_write_overwrite", "work_apply_metadata_backfill", { updates: [{ sessionId: id, verification: { status: "passed" }, completedAtNow: true }] });
    expect(fired).toBe(true);
    expect.soft(JSON.parse(w.row("s").verification_json).status).toBe("in_progress");
    expect.soft(w.row("s").commit_sha).not.toBe(git(w.wt, "rev-parse", "HEAD"));
  });
