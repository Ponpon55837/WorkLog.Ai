import { execFileSync } from "node:child_process";
import { realpathSync, renameSync, writeFileSync } from "node:fs";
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
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { git } from "../helpers/monorepo.js";

const PATH = "ladder/count.ts";
const WORK = "The orchard ladder";
const PAGE = "architecture";
const WRITTEN_PAGE = "pitfalls";
let c: EntryComputer;
let commits: number;

/** The name the disk gives a folder: on Windows the root may be a short one (`RUNNER~1`). */
const onDisk = (folder: string): string => realpathSync.native(folder);
const revision = (folder: string): string => git(folder, "rev-parse", "HEAD").trim();
const commit = (folder: string): string => {
  writeFileSync(join(folder, "log"), `${(commits += 1)}`);
  git(folder, "add", ".");
  git(folder, "commit", "-q", "-m", `${commits}`);
  return revision(folder);
};
const addWorktree = async (name: string): Promise<string> => {
  const folder = join(c.root, "..", name);
  git(c.root, "worktree", "add", "-q", "-b", name, folder);
  await c.person("PATCH", `/projects/${await c.projectId()}/git-source`, { followWorktrees: true });
  return onDisk(folder);
};
const start = (projectRoot: string, more: object = {}): Promise<Answered> =>
  c.agent("work_get_context", { projectRoot, ...more });
const finalize = (projectRoot: string, key: string, more: object = {}): Promise<Answered> =>
  c.agent("work_finalize_session", {
    projectRoot,
    idempotencyKey: key,
    title: `${WORK} ${key}`,
    summary: `Synthetic work ${key}.`,
    changedFiles: [PATH],
    verification: { status: "passed" },
    ...workSummary({
      outcomes: [`${WORK} holds ${key}.`],
      decisions: [{ text: `Chose ${key}.`, origin: "agent_autonomous" }],
      nextSteps: [`Check ${key}.`],
    }),
    ...more,
  });

/** What a finalize stored and said of where it was made, in the words of a start's `position`. */
async function finalizedPosition(projectRoot: string, key: string): Promise<Answered> {
  const receipt = await finalize(projectRoot, key);
  const { session } = await c.agent("work_get_session", { sessionId: receipt.session.id });
  return {
    kind: receipt.position,
    gitOmitted: receipt.gitOmitted,
    source: session.checkout,
    branch: session.gitBranch,
    head: session.commitSha,
  };
}

/** A start's position as the finalize that follows must report it. */
function expectedOf({ checkout, branch, head, gitOmitted }: Answered, receiptKind: string): Answered {
  const confirmed = checkout === "main" || checkout.startsWith("linked:");
  return {
    // An unconfirmed start does not name the kind: the receipt does, and says why it takes no HEAD.
    kind: confirmed ? checkout.split(":")[0] : checkout === "none" ? "none" : receiptKind,
    gitOmitted,
    source: confirmed && !gitOmitted ? checkout : "unknown",
    branch,
    head,
  };
}

beforeEach(async () => {
  commits = 0;
  c = await entryComputer();
});

describe("the answer that starts work says where the request stands (#706)", () => {
  it.each(["main", "linked"])(
    "each Agent reads its own position, and where the other's work was done: %s first",
    async (first) => {
      git(c.root, "init", "-q", "-b", "main");
      commit(c.root);
      // The folder's own record is made while it is the only checkout, so its source is known.
      const alone = await start(c.root);
      expect(alone.position).toEqual({
        checkout: "main",
        checkoutRoot: onDisk(c.root),
        branch: "main",
        head: revision(c.root),
      });
      await finalize(c.root, "in-main");
      tick();
      const worktree = await addWorktree("picker");
      const head = commit(worktree);
      const inWorktree = { checkout: "linked:picker", checkoutRoot: worktree, branch: "picker", head };
      if (first === "main") {
        expect((await start(c.root)).position).toEqual({ checkout: "unconfirmed", gitOmitted: "multiple_worktrees" });
        expect((await start(worktree)).position).toEqual(inWorktree);
      } else {
        expect((await start(worktree)).position).toEqual(inWorktree);
        expect((await start(c.root)).position).toEqual({ checkout: "unconfirmed", gitOmitted: "multiple_worktrees" });
      }
      await finalize(worktree, "in-worktree");
      tick();
      buildProjections(c.store);

      for (const folder of [c.root, worktree]) {
        const { recentSessions } = await start(folder);
        expect(recentSessions.map(({ title, checkout }: Answered) => [title, checkout])).toEqual([
          [`${WORK} in-worktree`, "linked:picker"],
          [`${WORK} in-main`, "main"],
        ]);
      }
      git(c.root, "worktree", "remove", "--force", worktree);
      expect((await start(c.root)).position).toEqual(alone.position);
    },
  );

  it("a second start in one process gives the HEAD as it is then, not the one the first saw", async () => {
    git(c.root, "init", "-q", "-b", "main");
    const heads = [commit(c.root)];
    const seen = [(await start(c.root)).position.head];
    heads.push(commit(c.root));
    seen.push((await start(c.root)).position.head);
    const worktree = await addWorktree("picker");
    for (let index = 0; index < 2; index += 1) {
      heads.push(commit(worktree));
      seen.push((await start(worktree)).position.head);
    }
    expect(seen).toEqual(heads);
    expect(new Set(seen).size).toBe(4);
  });

  it("says no more than Git tells: without Git, before a commit, detached, unreadable, beside a worktree", async () => {
    expect((await start(c.root)).position).toEqual({ checkout: "none" });
    git(c.root, "init", "-q", "-b", "main");
    expect((await start(c.root)).position).toEqual({ checkout: "main", checkoutRoot: onDisk(c.root) });
    const head = commit(c.root);
    git(c.root, "checkout", "-q", "--detach");
    expect((await start(c.root)).position).toEqual({ checkout: "main", checkoutRoot: onDisk(c.root), head });
    git(c.root, "checkout", "-q", "main");
    const stored = join(c.root, ".git", "HEAD");
    renameSync(stored, `${stored}.kept`);
    expect((await start(c.root)).position).toEqual({
      checkout: "main",
      checkoutRoot: onDisk(c.root),
      gitOmitted: "unreadable",
    });
    renameSync(`${stored}.kept`, stored);
    await addWorktree("picker");
    expect((await start(c.root)).position).toEqual({ checkout: "unconfirmed", gitOmitted: "multiple_worktrees" });
  });

  it("agrees with the finalize sent next from the same folder, whatever state the checkouts are in", async () => {
    let seed = 706;
    const pick = <Item>(items: readonly Item[]): Item => {
      seed = (seed * 48_271) % 2_147_483_647;
      return items[seed % items.length]!;
    };
    const head = (): string => join(c.root, ".git", "HEAD");
    const worktrees = new Map<string, string>();
    const anywhere = (): string => pick([c.root, ...worktrees.values()]);
    const quietly = (folder: string, ...args: string[]): void => {
      try {
        execFileSync("git", ["-C", folder, ...args], { stdio: "ignore" });
      } catch {
        // A step that this state does not allow leaves the state as it is.
      }
    };
    const steps: Array<() => unknown> = [
      () => commit(anywhere()),
      () => quietly(anywhere(), "checkout", "-q", "--detach"),
      () => quietly(anywhere(), "checkout", "-q", "-b", `branch-${(commits += 1)}`),
      async () => {
        const name = `tree-${(commits += 1)}`;
        if (worktrees.size < 2) worktrees.set(name, await addWorktree(name));
      },
      () => {
        const [name] = [...worktrees.keys()];
        if (name === undefined) return;
        git(c.root, "worktree", "remove", "--force", worktrees.get(name)!);
        worktrees.delete(name);
      },
    ];
    let compared = 0;
    const kinds = new Set<string>();
    const compare = async (): Promise<void> => {
      for (const folder of [c.root, ...worktrees.values()]) {
        const { position } = await start(folder);
        const finalized = await finalizedPosition(folder, `step-${(compared += 1)}`);
        expect(finalized, JSON.stringify([position, finalized])).toEqual(expectedOf(position, finalized.kind));
        kinds.add([position.checkout.split(":")[0], position.gitOmitted, !position.head, !position.branch].join());
        tick();
      }
    };
    await compare();
    git(c.root, "init", "-q", "-b", "main");
    await compare();
    commit(c.root);
    for (let index = 0; index < 40; index += 1) {
      await pick(steps)();
      await compare();
      if (index % 6 === 0) {
        renameSync(head(), `${head()}.kept`);
        await compare();
        renameSync(`${head()}.kept`, head());
      }
    }
    expect(compared).toBeGreaterThan(40);
    // none; no commit yet; on a branch and detached in both kinds; unreadable; beside a worktree.
    expect([...kinds].sort()).toEqual(
      [
        "none,,true,true",
        "main,,true,true",
        "main,,false,false",
        "main,,false,true",
        "main,unreadable,true,true",
        "linked,,false,false",
        "linked,,false,true",
        "unconfirmed,multiple_worktrees,true,true",
      ].sort(),
    );
  }, 120_000);
});

describe("every Session listed to an Agent says where it was made (#706)", () => {
  /** Each object of an answer that is a Session (its own id, and what it is called), with where it is. */
  function listedSessions(value: unknown, ids: ReadonlySet<string>, at = ""): Array<[string, string, unknown]> {
    if (Array.isArray(value)) return value.flatMap((item) => listedSessions(item, ids, `${at}[]`));
    if (typeof value !== "object" || value === null) return [];
    const row = value as Answered;
    const under = Object.entries(row).flatMap(([key, item]): Array<[string, string, unknown]> => {
      // A dictionary of Sessions keeps the id in the key.
      if (ids.has(key)) return [[`${at}{}`, key, (item as Answered).checkout]];
      return listedSessions(item, ids, `${at}.${key}`);
    });
    const id = [row.id, row.sessionId].find((candidate) => ids.has(candidate as string)) as string | undefined;
    const named = row.title !== undefined || row.label !== undefined;
    // A link to a file, a test or a decision of a Session names the Session and is not one.
    const isRow = named && id !== undefined && (row.kind === undefined || row.kind === "session");
    return isRow ? [[at, id, row.checkout], ...under] : under;
  }

  /** Every read that lists Sessions, asked for all of them. */
  async function answers(at: EntryComputer, ids: readonly string[]): Promise<Record<string, Answered>> {
    const projectRoot = at.root;
    const projectId = await at.projectId();
    const cleanup = await at.agent("work_request_outstanding_cleanup", { projectRoot, idempotencyKey: "tidy" });
    const report = await at.agent("work_request_report_synthesis", { projectRoot, period: "day", date: "2030-01-01" });
    const backfill = await at.agent("work_request_metadata_backfill", { projectRoot });
    const candidates = await at.agent("work_request_knowledge_candidates", { projectRoot });
    const review = await at.agent("work_request_agent_review", { projectRoot, idempotencyKey: "review" });
    await at.agent("work_request_knowledge_page_update", { projectRoot, slug: PAGE });
    const day = { projectId, period: "day", date: "2030-01-01" };
    const node = (id: string): string => `session:${id}`;
    return {
      work_get_context: await at.agent("work_get_context", { projectRoot }),
      "work_get_context task": await at.agent("work_get_context", {
        projectRoot,
        task: WORK,
        paths: [PATH],
        linkedSessionIds: [ids[0]!],
      }),
      work_recall: await at.agent("work_recall", { projectRoot, q: WORK }),
      work_search: await at.agent("work_search", { projectRoot, q: WORK }),
      work_list_sessions: await at.agent("work_list_sessions", { projectRoot }),
      work_get_file_history: await at.agent("work_get_file_history", { projectRoot, paths: [PATH] }),
      work_list_outstanding_items: await at.agent("work_list_outstanding_items", { projectRoot }),
      work_get_outstanding_cleanup_context: await at.agent("work_get_outstanding_cleanup_context", {
        requestId: cleanup.request.id,
      }),
      "work_get_session handoff": await at.agent("work_get_session", { sessionId: ids[1]!, view: "handoff" }),
      "work_get_session completion": await at.agent("work_get_session", { sessionId: ids[1]!, view: "completion" }),
      work_get_session: await at.agent("work_get_session", { sessionId: ids[1]! }),
      work_get_knowledge_page_context: await at.agent("work_get_knowledge_page_context", {
        projectRoot,
        slug: PAGE,
      }),
      "work_get_knowledge_page_context reviewOnly": await at.agent("work_get_knowledge_page_context", {
        projectRoot,
        slug: WRITTEN_PAGE,
        reviewOnly: true,
      }),
      work_get_knowledge_candidate_context: await at.agent("work_get_knowledge_candidate_context", {
        requestId: candidates.request.id,
      }),
      work_get_agent_review_context: await at.agent("work_get_agent_review_context", { requestId: review.request.id }),
      work_get_report: await at.agent("work_get_report", day),
      "work_get_report full": await at.agent("work_get_report", { ...day, view: "full" }),
      work_get_report_context: await at.agent("work_get_report_context", { requestId: report.request.id }),
      work_preview_metadata_backfill: await at.agent("work_preview_metadata_backfill", { projectRoot }),
      work_get_metadata_backfill_context: await at.agent("work_get_metadata_backfill_context", {
        requestId: backfill.request.id,
      }),
      work_get_graph: await at.agent("work_get_graph", { projectId }),
      work_get_graph_path: await at.agent("work_get_graph_path", { from: node(ids[0]!), to: node(ids[1]!) }),
    };
  }

  async function write(slug: string, sourceSessionIds: string[]): Promise<void> {
    const projectRoot = c.root;
    await c.agent("work_request_knowledge_page_update", { projectRoot, slug });
    const { reviewToken } = await c.agent("work_get_knowledge_page_context", { projectRoot, slug });
    const sections = [{ heading: "Ladder", content: "The ladder holds. ".repeat(60).trim(), sourceSessionIds }];
    const page = { projectRoot, slug, idempotencyKey: slug, sections, reviewToken };
    expect(await c.agent("work_save_knowledge_page", page)).toMatchObject({ outcome: "knowledge_page_saved" });
    tick();
  }

  /** One Session of each source the machine can hold. */
  async function threeSources(): Promise<Map<string, string>> {
    const sources = new Map<string, string>();
    const add = async (folder: string, key: string, checkout: string, more: object = {}): Promise<void> => {
      sources.set((await finalize(folder, key, more)).session.id as string, checkout);
      tick();
    };
    git(c.root, "init", "-q", "-b", "main");
    commit(c.root);
    const unverified = { verification: { status: "not_run" } };
    await add(c.root, "in-main", "main", unverified);
    await write(WRITTEN_PAGE, [...sources.keys()]);
    const worktree = await addWorktree("picker");
    commit(worktree);
    await add(worktree, "in-worktree", "linked:picker", { ...unverified, relatedSessionIds: [...sources.keys()] });
    // Beside a worktree the folder does not say which checkout the Agent works in.
    await add(c.root, "unobserved", "unknown", unverified);
    buildProjections(c.store);
    return sources;
  }

  it("in one key, in every answer: main, the worktree by name, or unknown", async () => {
    const sources = await threeSources();
    const ids = new Set(sources.keys());
    for (const [name, answer] of Object.entries(await answers(c, [...ids]))) {
      const listed = listedSessions(answer, ids);
      expect(listed.length, `${name} lists no Session: ${JSON.stringify(answer).slice(0, 600)}`).toBeGreaterThan(0);
      for (const [at, id, checkout] of listed) expect([name, at, checkout]).toEqual([name, at, sources.get(id)]);
    }
  });

  it("as unknown in every answer once another computer took the file in", async () => {
    const sources = await threeSources();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    const ids = new Set(sources.keys());
    for (const [name, answer] of Object.entries(await answers(other, [...ids]))) {
      const listed = listedSessions(answer, ids);
      expect(listed.length, name).toBeGreaterThan(0);
      for (const [at, , checkout] of listed) expect([name, at, checkout]).toEqual([name, at, "unknown"]);
    }
  });

  it("also in the short forms: a pointer beside the context, a preview seen before, a Session on no page section", async () => {
    git(c.root, "init", "-q", "-b", "main");
    commit(c.root);
    const add = async (folder: string, key: string, more: object): Promise<string> => {
      const { session } = await finalize(folder, key, more);
      tick();
      return session.id as string;
    };
    const apart = { ...workSummary({ outcomes: ["Barrel."] }), changedFiles: ["barrel/tap.ts"], summary: "Barrel." };
    const parent = await add(c.root, "parent", { ...apart, title: "Compost bin" });
    await write(PAGE, [parent]);
    const worktree = await addWorktree("picker");
    commit(worktree);
    const unmapped = await add(worktree, "unmapped", {
      ...apart,
      title: "Rain barrel",
      changedFiles: ["shed/door.ts"],
    });
    const projectRoot = c.root;
    const page = { projectRoot, slug: PAGE };
    const review = await c.agent("work_get_knowledge_page_context", { ...page, reviewOnly: true });
    expect(review.unmappedSessions).toEqual([expect.objectContaining({ id: unmapped, checkout: "linked:picker" })]);
    for (let index = 0; index < 14; index += 1) await add(worktree, `other-${index}`, { ...apart, title: `${index}` });
    const child = await add(worktree, "child", { relatedSessionIds: [parent] });
    buildProjections(c.store);
    const { relevant } = await c.agent("work_get_context", { projectRoot, task: WORK });
    expect(relevant.supplements).toEqual([expect.objectContaining({ id: parent, checkout: "main" })]);
    const { reviewToken } = await c.agent("work_get_knowledge_page_context", page);
    const again = await c.agent("work_get_knowledge_page_context", { ...page, sessionsSeenIn: reviewToken });
    expect(again.sessions.find(({ id }: Answered) => id === child)).toEqual({
      id: child,
      title: expect.any(String),
      checkout: "linked:picker",
      previewSeen: true,
    });
  });

  it("REST keeps what it had: the key only where something was observed", async () => {
    const sources = await threeSources();
    const rows = (await c.person("GET", `/sessions?${c.project}`)).items as Answered[];
    expect(rows.map(({ id, checkout }) => [id, checkout ?? "unknown"]).sort()).toEqual([...sources].sort());
    expect(JSON.stringify(rows)).not.toContain('"unknown"');
    const context = await c.person("GET", `/context?${c.project}`);
    expect(context).not.toHaveProperty("position");
    expect(JSON.stringify(context)).not.toContain('"unknown"');
  });
});

describe("two computers' records under one key, in a project that follows two worktrees", () => {
  it("the question tells them apart, and an answer lost on the way is asked again from the other worktree", async () => {
    const KEY = "issue-42";
    const inProgress = { title: WORK, verification: { status: "in_progress" } };
    git(c.root, "init", "-q", "-b", "main");
    commit(c.root);
    const [picker, ladder] = [await addWorktree("picker"), await addWorktree("ladder")];
    const own = (await finalize(ladder, KEY, inProgress)).session.id;
    const there = await entryComputer();
    const theirs = await there.finalize(KEY, inProgress);
    const untouched = await there.finalize("another", { title: WORK });
    await carry(there, c);
    const stored = () => fingerprintConnection(c.store.databaseHandle);
    // Without the project, whose times the other record's completion moves.
    const ownRecord = async () => ({ ...(await c.agent("work_get_session", { sessionId: own })), project: undefined });

    const ownBefore = await ownRecord();
    const before = stored();
    const done = { title: WORK, summary: "The comb is mended." };
    const question = await finalize(picker, KEY, done);
    expect(question).toMatchObject({ outcome: "idempotency_conflict", cause: "which_record" });
    expect(
      question.candidates.items.map((item: Answered) => [
        item.idempotencyKey,
        item.title,
        item.madeHere,
        item.checkout,
      ]),
    ).toEqual([
      [`record:${own}`, WORK, true, "linked"],
      [`record:${theirs}`, WORK, undefined, "unknown"],
    ]);
    expect(stored()).toEqual(before);

    tick();
    const address = `record:${theirs}`;
    expect(await finalize(picker, address, done)).toMatchObject({
      duplicate: false,
      position: "linked",
      session: { id: theirs, checkout: "linked" },
    });
    const completed = stored();
    tick();
    const again = await finalize(ladder, address, done);
    expect(again).toMatchObject({
      outcome: "finalized",
      duplicate: true,
      position: "linked",
      session: { id: theirs, checkout: "linked", elsewhere: true },
    });
    expect(stored()).toEqual(completed);
    expect(await ownRecord()).toEqual(ownBefore);

    expect((await start(ladder)).position).toMatchObject({ checkout: "linked:ladder", checkoutRoot: ladder });
    const { items } = await c.agent("work_list_sessions", { projectRoot: ladder });
    expect(Object.fromEntries(items.map((row: Answered) => [row.id, row.checkout]))).toEqual({
      [own]: "linked:ladder",
      [theirs]: "linked:picker",
      [untouched]: "unknown",
    });
  });
});
