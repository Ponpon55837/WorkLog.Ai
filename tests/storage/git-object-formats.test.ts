import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeReference } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

const FORMATS = [
  { objectFormat: "sha1", length: 40 },
  { objectFormat: "sha256", length: 64 },
] as const;

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** A one-commit repository of the given object format, as a tracked project. */
function trackedRepository(objectFormat: string): { store: WorkIntelligenceStore; root: string; head: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-object-format-")));
  tempDirs.push(root);
  git(root, "init", "-q", "-b", "main", `--object-format=${objectFormat}`);
  git(root, "config", "commit.gpgsign", "false");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "hive.ts"), "export const hive = 1;\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "initial");
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, head: git(root, "rev-parse", "HEAD") };
}

function finalize(store: WorkIntelligenceStore, root: string, key: string, commitSha?: string): string {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: "Routine maintenance.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
    ...(commitSha ? { git: { commitSha, branch: "main" } } : {}),
  });
  if (result.outcome !== "finalized") throw new Error(`Expected ${key} to finalize, got ${result.outcome}`);
  return result.session.commitSha ?? "";
}

function record(store: WorkIntelligenceStore, root: string, title: string, reference: string): void {
  const result = store.recordKnowledge(
    {
      projectRoot: root,
      kind: "decision",
      title,
      body: "Frames are numbered from the entrance.",
      references: [reference],
      idempotencyKey: title,
    },
    "agent",
  );
  expect(result.outcome).toBe("knowledge_recorded");
}

function listedByCommit(store: WorkIntelligenceStore, commitSha: string): number {
  const result = store.listSessionsForAgent({ commitSha });
  if (result.outcome !== "sessions") throw new Error(`Expected sessions, got ${result.outcome}`);
  return result.items.length;
}

function recalledTitles(store: WorkIntelligenceStore, input: { q?: string; paths?: string[] }): string[] {
  const result = store.recall(input);
  if (result.outcome !== "recall") throw new Error(`Expected recall, got ${result.outcome}`);
  return result.hits.map((hit) => hit.title).sort();
}

/** What a Knowledge search that no record contains word for word finds by the paths and words it shares. */
function relaxedTitles(store: WorkIntelligenceStore, q: string): string[] {
  const result = store.searchKnowledgeForAgent({ q });
  if (result.outcome !== "knowledge") throw new Error(`Expected knowledge, got ${result.outcome}`);
  return (result.relaxedMatches ?? []).map((match) => match.title).sort();
}

/** Every read of a commit id in a repository of one format, with the ids themselves left out of the answers. */
function readsOf(objectFormat: string, length: number) {
  const { store, root, head } = trackedRepository(objectFormat);
  expect(head).toHaveLength(length);
  const short = head.slice(0, 10);
  const stored = [
    finalize(store, root, "full", head),
    finalize(store, root, "short", short.toUpperCase()),
    finalize(store, root, "captured"),
  ];
  record(store, root, "Full id", `src/hive.ts@${head}`);
  record(store, root, "Short id", `src/hive.ts@${short}`);
  record(store, root, "Id then punctuation", `src/hive.ts@${head}.`);
  return {
    stored: stored.map((commit) => commit === head),
    listed: [head, short, head.toUpperCase()].map((commit) => listedByCommit(store, commit)),
    searched: [head, short].map((q) => recalledTitles(store, { q })),
    byPath: recalledTitles(store, { paths: ["src/hive.ts"] }),
    byReferenceQuery: relaxedTitles(store, `src/hive.ts@${"f".repeat(length)}`),
  };
}

describe("commit ids of SHA-1 and SHA-256 repositories", () => {
  it("are saved, captured, searched and cut from file@commit alike", () => {
    const [sha1, sha256] = FORMATS.map(({ objectFormat, length }) => readsOf(objectFormat, length));
    expect(sha256).toEqual(sha1);
    expect(sha256!.stored).toEqual([true, true, true]);
    expect(sha256!.listed).toEqual([3, 3, 3]);
    const all = ["Full id", "Id then punctuation", "Short id"];
    expect(sha256!.searched).toEqual([["Full id", "Id then punctuation"], all]);
    expect(sha256!.byPath).toEqual(all);
    expect(sha256!.byReferenceQuery).toEqual(all);
  });
});

describe("a commit id in a Knowledge reference", () => {
  const hex = (length: number) => "0123456789abcdef".repeat(5).slice(0, length);

  it.each([
    [6, false],
    [7, true],
    [40, true],
    [41, true],
    [63, true],
    [64, true],
    [65, false],
  ])("of %i characters is cut off the path: %s", (length, cut) => {
    for (const commit of [hex(length), hex(length).toUpperCase()]) {
      expect(normalizeReference(`src/hive.ts@${commit}`)).toEqual(
        cut
          ? [
              { kind: "path", value: "src/hive.ts" },
              { kind: "commit", value: hex(length) },
            ]
          : [{ kind: "path", value: `src/hive.ts@${hex(length)}` }],
      );
    }
  });

  it.each([".", ",", ";", ":", ")", "。", "，"])("is cut off the path before %s", (mark) => {
    expect(normalizeReference(`src/hive.ts@${hex(64)}${mark}`)[0]).toEqual({ kind: "path", value: "src/hive.ts" });
  });
});
