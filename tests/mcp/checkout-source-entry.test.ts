import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import {
  carry,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";
import { git } from "../helpers/monorepo.js";

const FACT = "The orchard ladder holds one picker";
let c: EntryComputer;
/** A linked worktree of the project's folder, with a commit of its own. */
let worktree: string;

const head = (folder: string): string => git(folder, "rev-parse", "HEAD");
const commit = (folder: string, name: string): void => {
  writeFileSync(join(folder, name), name);
  git(folder, "add", ".");
  git(folder, "commit", "-q", "-m", name);
};
const receipt = (projectRoot: string, key: string, more: object = {}): Promise<Answered> =>
  c.agent("work_finalize_session", {
    projectRoot,
    idempotencyKey: key,
    title: `Work ${key}`,
    summary: `Synthetic work ${key}.`,
    changedFiles: [],
    verification: { status: "passed" },
    ...workSummary({ nextSteps: [`Check ${key}.`] }),
    ...more,
  });
/** Where a record was made, as an Agent in `projectRoot` reads it. */
const source = async (at: EntryComputer, sessionId: string) => {
  const { session } = await at.agent("work_get_session", { sessionId });
  return { checkout: session.checkout, gitBranch: session.gitBranch, commitSha: session.commitSha };
};

beforeEach(async () => {
  c = await entryComputer();
  git(c.root, "init", "-q", "-b", "main");
  commit(c.root, "first");
  worktree = join(c.root, "..", "picker");
  git(c.root, "worktree", "add", "-q", "-b", "picker", worktree);
  commit(worktree, "second");
  await c.person("PATCH", `/projects/${await c.projectId()}/git-source`, { followWorktrees: true });
});

describe("two Agents on one project, in its folder and in a linked worktree (#706)", () => {
  it.each(["main", "linked"])("the one that starts second reads what the one in %s wrote, and where", async (first) => {
    const [writer, reader] = first === "main" ? [c.root, worktree] : [worktree, c.root];
    const second = first === "main" ? "linked" : "main";
    await c.agent("work_record_knowledge", {
      projectRoot: writer,
      idempotencyKey: "limit",
      kind: "gotcha",
      title: FACT,
      body: `${FACT}.`,
    });
    const written = await receipt(writer, "one");
    expect(written).toMatchObject({ outcome: "finalized", position: first });
    tick();
    buildProjections(c.store);

    const opened = await c.agent("work_get_context", { projectRoot: reader, task: FACT });
    expect(opened.tracked).toBe(true);
    expect(JSON.stringify(opened)).toContain(FACT);
    expect(JSON.stringify(opened)).toContain("Check one.");
    const answered = await receipt(reader, "two");
    expect(answered).toMatchObject({ outcome: "finalized", position: second });

    const [inMain, inWorktree] = first === "main" ? [written, answered] : [answered, written];
    // The folder has another worktree beside it, so its HEAD is not taken for the work's.
    expect(inMain).toMatchObject({ gitOmitted: "multiple_worktrees", session: { checkout: "unknown" } });
    expect(inMain.session.commitSha).toBeUndefined();
    expect(inWorktree.session).toMatchObject({ checkout: "linked", commitSha: head(worktree) });
    expect(await source(c, inMain.session.id)).toEqual({ checkout: "unknown" });
    expect(await source(c, inWorktree.session.id)).toEqual({
      checkout: "linked:picker",
      gitBranch: "picker",
      commitSha: head(worktree),
    });
  });

  it("a request sent again from the other folder keeps the record's own source", async () => {
    const { session } = await receipt(worktree, "one");
    const again = await receipt(c.root, "one");
    expect(again).toMatchObject({ duplicate: true, position: "main", session: { id: session.id, checkout: "linked" } });
    expect(await source(c, session.id)).toMatchObject({ checkout: "linked:picker", commitSha: head(worktree) });
  });

  it("a record from another computer's file has no checkout of this one", async () => {
    const { session } = await receipt(worktree, "one");
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    expect(await source(other, session.id)).toEqual({
      checkout: "unknown",
      gitBranch: "picker",
      commitSha: head(worktree),
    });
  });

  it("a folder without Git is told as none, not as main", async () => {
    c = await entryComputer();
    const answer = await receipt(c.root, "one");
    expect(answer.position).toBe("none");
    expect(await source(c, answer.session.id)).toEqual({ checkout: "unknown" });
  });

  it("a record not indexed yet is told as pending from either folder, not as nothing found", async () => {
    await receipt(worktree, "one");
    const found = async (projectRoot: string) => {
      const { hits, completeness } = await c.agent("work_search", { projectRoot, q: "Synthetic" });
      return [hits.length, completeness?.state];
    };
    for (const folder of [c.root, worktree]) expect(await found(folder)).toEqual([0, "pending"]);
    buildProjections(c.store);
    for (const folder of [c.root, worktree]) expect(await found(folder)).toEqual([1, undefined]);
  });
});
