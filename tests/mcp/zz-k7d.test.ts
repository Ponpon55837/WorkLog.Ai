import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
async function world(nested = false) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "rt2-")));
  undo.push(() => rmSync(base, { recursive: true, force: true }));
  const top = join(base, "orchard"), wt = nested ? join(top, ".claude", "worktrees", "picker") : join(base, "picker");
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


const out = (k: string, v: unknown) => appendFileSync("/tmp/probe.out", `${k} ${JSON.stringify(v)}\n`);
const REFUSE: Record<string, (w: Any) => unknown> = {
  unfollowed: (w) => w.store.setProjectFollowWorktrees(w.p, false),
  registered: (w) => w.add("Own", w.wt),
};
for (const [name, refuse] of Object.entries(REFUSE)) for (const nested of [false, true])
  it(`P1 ${name} nested=${nested}`, async () => {
    const w = await world(nested); await w.fin(w.wt, "s", START);
    const { id } = w.row("s"); git(w.wt, "commit", "-q", "--allow-empty", "-m", "late");
    writeFileSync(join(w.wt, "b.ts"), "b\n");
    await refuse(w);
    const r = await w.call("work_write_overwrite", "work_update_session_metadata", { sessionId: id, verification: { status: "passed" }, completedAtNow: true, changedFiles: [join(w.wt, "b.ts")] }).catch((e: Any) => String(e));
    const row = w.row("s");
    out(`abs ${name} nested=${nested}`, { r: JSON.stringify(r).slice(0, 260), files: row.changed_files_json, status: JSON.parse(row.verification_json).status });
  });
for (const [name, refuse] of Object.entries(REFUSE)) it(`P3 ${name}`, async () => {
  const w = await world(); await w.fin(w.wt, "s", START);
  const { id } = w.row("s"); await refuse(w);
  const r = await w.done(id);
  out(`omitted ${name}`, { gitOmitted: r.gitOmitted, outcome: r.outcome, commit: w.row("s").commit_sha });
  const w2 = await world(); await w2.fin(w2.wt, "s", START); await refuse(w2);
  git(w2.wt, "commit", "-q", "--allow-empty", "-m", "late"); const p = await w2.call("work_write_overwrite", "work_update_session_metadata", { sessionId: w2.row("s").id, verification: { status: "passed" }, completedAtNow: true, git: { commitSha: git(w2.wt, "rev-parse", "HEAD").slice(0, 10), branch: "picker" } });
  out(`prefix ${name}`, { r: JSON.stringify(p).slice(0, 300), status: JSON.parse(w2.row("s").verification_json).status });
});
it("P5 rebuilt, read again, committed, finalized without a start", async () => {
  const w = await world(); git(w.wt, "commit", "-q", "--allow-empty", "-m", "old"); await w.read(w.wt);
  git(w.top, "worktree", "remove", "--force", w.wt); git(w.top, "worktree", "add", "-q", "-b", "second", w.wt, "main");
  await w.read(w.wt);
  const work = () => { writeFileSync(join(w.wt, "new.ts"), "n\n"); git(w.wt, "add", "."); git(w.wt, "commit", "-q", "-m", "work"); };
  const fresh = await w.connect(w.store); await fresh.read(w.wt); work();
  await w.fin(w.wt, "same", { changedFiles: ["new.ts"] });
  await fresh.fin(w.wt, "fresh", { changedFiles: ["new.ts"] });
  out("rebuilt+reread", { same: w.row("same").changed_file_changes_json, sameStart: w.row("same").started_at, fresh: w.row("fresh").changed_file_changes_json });
});
it("P7 completed on the Web, put back in progress, completed by the Agent", async () => {
  const w = await world(); await w.fin(w.wt, "s", START);
  const { id } = w.row("s");
  w.store.updateSessionVerification(id, { status: "passed" }, "web"); w.store.updateSessionVerification(id, { status: "in_progress" }, "web");
  const r = await w.done(id);
  out("reopened", { gitOmitted: r.gitOmitted, commit: w.row("s").commit_sha });
});
it("P6 a record an older version completed on the Web", async () => {
  const w = await world(); writeFileSync(join(w.wt, "a.txt"), "dirty\n"); await w.fin(w.wt, "s", { ...START, baselineChangedFiles: ["a.txt"] });
  const { id } = w.row("s"), { local } = w.segment(id);
  const d = (w.store as Any).db; d.prepare("UPDATE work_events SET origin='unverified' WHERE session_id=?").run(id);
  d.prepare("DELETE FROM work_events WHERE session_id=? AND json_extract(details_json,'$.field')='segmentBase'").run(id);
  d.prepare("UPDATE sessions SET verification_json='{\"status\":\"passed\"}' WHERE id=?").run(id);
  w.store.updateSessionVerification(id, { status: "failed" }, "web");
  out("legacy completed", { exported: w.exported().includes(local) });
});
it("P9 the project stops following in the middle, then sessionFolder and paused", async () => {
  const w = await world(); await w.fin(w.wt, "s", START); const { id } = w.row("s");
  w.store.updateProject(w.p, { status: "paused" });
  out("paused", { folder: w.store.sessionFolder(id) ?? null });
});

it("P10 exits", async () => {
  const w = await world(); writeFileSync(join(w.wt, "a.txt"), "dirty\n");
  await w.fin(w.wt, "s", { ...START, baselineChangedFiles: ["a.txt"], changedFiles: ["b.ts"] });
  const { id } = w.row("s"), { local } = w.segment(id), today = new Date().toISOString().slice(0, 10), R = { projectRoot: w.wt };
  const calls: Array<[string, Any]> = [
    ["work_get_session", { sessionId: id }], ["work_get_session", { sessionId: id, select: ["events"] }], ["work_get_context", R], ["work_recall", { ...R, q: "Git 起點" }],
    ["work_search", { ...R, q: local }], ["work_search", { ...R, q: "Git 起點" }], ["work_get_file_history", { ...R, file: "b.ts" }], ["work_get_project_status", R],
    ["work_get_report", { period: "day", date: today }], ["work_list_sessions", R], ["work_list_outstanding_items", R], ["work_preview_metadata_backfill", R],
  ];
  for (const [n, a] of calls) { const r = await w.call("work_read", n, a).catch((e: Any) => "ERR " + e); out("exit " + n, { leaks: JSON.stringify(r).includes(local), size: JSON.stringify(r).length, head: JSON.stringify(r).slice(0, 60) }); }
  const s = w.store as Any;
  const direct: Record<string, () => unknown> = { detail: () => s.getSessionDetail(id), listSessions: () => s.listSessions({}), report: () => s.getReport?.({ period: "day", date: today }), export: () => s.exportProjectData({ type: "project", projectId: w.p }) };
  for (const [n, f] of Object.entries(direct)) { let r; try { r = f(); } catch (e) { r = "ERR " + e; } out("store " + n, { leaks: (JSON.stringify(r) ?? "").includes(local), size: (JSON.stringify(r) ?? "").length }); }
  const d = s.db, hit: string[] = [];
  for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) try { if (JSON.stringify(d.prepare(`SELECT * FROM "${name}"`).all()).includes(local)) hit.push(name); } catch { /* shadow */ }
  out("tables", hit);
});
for (const to of ["worktree", "elsewhere"]) it(`P11 root moved to ${to} while metadata reads Git`, async () => {
  const w = await world(); await w.fin(w.wt, "s", START); const { id } = w.row("s");
  git(w.wt, "commit", "-q", "--allow-empty", "-m", "late");
  const target = to === "worktree" ? w.wt : join(w.base, "new"); if (to !== "worktree") mkdirSync(target);
  let fired = false; gitSpawn.after = (c: Any) => { if (c.sync && !fired) { fired = true; w.user.updateProjectLocation(w.p, target, true); } };
  const r = await w.done(id);
  out(`moved ${to}`, { fired, outcome: r.outcome, status: JSON.parse(w.row("s").verification_json).status });
});
it("P12 worktree removed", async () => {
  const w = await world(true); await w.fin(w.wt, "s", START); const { id } = w.row("s");
  const abs = join(w.wt, "b.ts"); git(w.top, "worktree", "remove", "--force", w.wt);
  await w.call("work_write_overwrite", "work_update_session_metadata", { sessionId: id, verification: { status: "passed" }, completedAtNow: true, changedFiles: [abs] });
  out("removed", { files: w.row("s").changed_files_json });
});
