import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const storageRoot = join(repositoryRoot, "packages/storage/src");

function sources(directory: string, extensions: readonly string[]): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path, extensions);
    return extensions.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
  });
}

/** A path relative to `root` with `/` separators on every platform, so file names compare as written here. */
function posixRelative(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

const storageFiles = sources(storageRoot, [".ts"]).map((path) => ({
  path: posixRelative(storageRoot, path),
  text: readFileSync(path, "utf8"),
}));

/** Every keyset spec in the storage package: its constant, the file that defines it and its class. */
function keysetSpecs(): Array<{ name: string; file: string; class: string }> {
  return storageFiles.flatMap(({ path, text }) =>
    [...text.matchAll(/(?:const|function) (\w+)(?:<[^>]*>)?(?:\([^)]*\))?: KeysetSpec<[\s\S]*?class: "(\w+)"/g)].map(
      ([, name, specClass]) => ({ name: name!, file: path, class: specClass! }),
    ),
  );
}

/** The files that read a spec: its own file when it is not exported, else every file that names it. */
function readersOf(spec: { name: string; file: string }): string[] {
  return storageFiles
    .filter(({ path, text }) => path !== "query/keyset-specs.ts" && new RegExp(`\\b${spec.name}\\b`).test(text))
    .map(({ path }) => path);
}

/**
 * The only readers of walk lists, and what each does with the order: none presents it as "recent" (a walk list is in
 * arrival order on this computer, so after an import old records sit at its newest end).
 */
const WALK_READERS: Readonly<Record<string, string>> = {
  "session-walk.ts": "Session IDs for a walk that must reach every Session (no screen; tests and sweeps)",
  "outstanding-item-service.ts": "item IDs for select-all; the Web collects them into a set",
  "session-links.ts": "a Session's links, shown in the order they were linked",
  "agent-review-service.ts": "a review request's fixed snapshot, by position, read to its end by the Agent",
  "outstanding-cleanup-service.ts": "a cleanup request's fixed snapshot, by position, read to its end by the Agent",
  "metadata-backfill-service.ts": "a backfill request's open gaps, by position in the request's saved Session list",
  "session-repository.ts":
    "a report request's saved sources, in the order the request saved them (positions never move)",
};

/** Readers that must reach every row: none may page a display list, whose rows can move across the cursor. */
const EXHAUSTIVE_READERS = [
  "session-walk.ts",
  "project-data-export.ts",
  "project-data-export-stream.ts",
  "project-data-transfer.ts",
  "agent-review-service.ts",
  "outstanding-cleanup-service.ts",
  "database-maintenance.ts",
  "metadata-backfill-service.ts",
];

/**
 * Display lists that an exhaustive reader also shows, each with why the read need not reach every row. The other reads
 * of the file still must; the exception names the spec, not the file.
 *
 * CLEANUP_LATER_SESSIONS cannot be a walk: its range is completion time (floor, requestedAt], newest first, and
 * `walk_seq` is not monotone in completion time (finalize takes the Agent's `completedAt`, imports backfill), so a walk
 * would scan every Session inserted after the floor to filter them, a page no longer bounded by its k rows; and a start
 * record rewritten in place takes a new completion time, so its key is not immutable. Its read is still bounded: each
 * page is one seek from the cursor and k + 1 rows (O(log N + k)), the cursor's key falls strictly page by page with
 * next(floor) below it, so pages <= rows in the range + rows rewritten during the read, and each rewrite is a write.
 * What display costs is that a row moved during the read may be missed or read twice; the snapshot beside it is a walk.
 */
const DISPLAY_IN_EXHAUSTIVE_READERS: Readonly<Record<string, string>> = {
  CLEANUP_LATER_SESSIONS:
    "the live Sessions after a cleanup snapshot, shown beside it as of each page; the snapshot itself is a walk",
};

describe("keyset callers", () => {
  const specs = keysetSpecs();

  it("finds every spec with a class", () => {
    expect(specs.map((spec) => spec.name).sort()).toEqual(
      [
        "BACKFILL_CONTEXT_BY_POSITION",
        "BACKFILL_PREVIEW_BY_COMPLETED",
        "BACKFILL_REQUESTS_BY_REQUESTED",
        "CANDIDATES_BY_CREATED",
        "CANDIDATES_BY_DECIDED",
        "CLEANUP_CONTEXT_ITEMS",
        "CLEANUP_LATER_SESSIONS",
        "CLEANUP_REQUESTS_BY_REQUESTED",
        "FILE_HISTORY_SESSIONS",
        "GRAPH_WALK",
        "KNOWLEDGE_AUDIT_BY_OCCURRED",
        "KNOWLEDGE_BY_UPDATED",
        "KNOWLEDGE_BY_WALK",
        "KNOWLEDGE_FEEDBACK_BY_OCCURRED",
        "OUTSTANDING_BY_WALK",
        "PAGE_VERSIONS_BY_VERSION",
        "PRESENTATION_HISTORY_BY_REVISION",
        "REPORT_REQUEST_SOURCES",
        "REVIEWED_KNOWLEDGE",
        "REVIEW_CONTEXT_ITEMS",
        "SESSIONS_BY_COMPLETED",
        "SESSIONS_BY_WALK",
        "SESSION_LINKS_BY_WALK",
        "SYNTHESIS_REQUESTS_BY_REQUESTED",
        "TIMELINE_STREAM",
      ].sort(),
    );
  });

  it("keeps walk lists to the readers that use them as walks", () => {
    for (const spec of specs.filter((candidate) => candidate.class === "walk")) {
      for (const reader of readersOf(spec))
        expect(WALK_READERS, `${spec.name} read by ${reader}`).toHaveProperty([reader]);
    }
  });

  it("keeps display lists out of every reader that must reach every row", () => {
    for (const spec of specs.filter(
      (candidate) => candidate.class === "display" && !(candidate.name in DISPLAY_IN_EXHAUSTIVE_READERS),
    )) {
      const readers = readersOf(spec);
      expect(
        readers.filter((reader) => EXHAUSTIVE_READERS.includes(reader)),
        spec.name,
      ).toEqual([]);
    }
  });

  // A name in these lists that matches no file, or an excuse nothing needs, leaves its check green over nothing.
  it("names files that exist, and excuses only what still needs it", () => {
    const files = new Set(storageFiles.map(({ path }) => path));
    expect([...Object.keys(WALK_READERS), ...EXHAUSTIVE_READERS].filter((file) => !files.has(file))).toEqual([]);
    const walks = specs.filter((candidate) => candidate.class === "walk");
    expect(walks.length).toBeGreaterThan(0);
    const walkReaders = new Set(walks.flatMap(readersOf));
    expect(Object.keys(WALK_READERS).filter((file) => !walkReaders.has(file))).toEqual([]);
    const needed = specs
      .filter((candidate) => candidate.class === "display")
      .filter((candidate) => readersOf(candidate).some((reader) => EXHAUSTIVE_READERS.includes(reader)))
      .map((candidate) => candidate.name);
    expect(Object.keys(DISPLAY_IN_EXHAUSTIVE_READERS).filter((name) => !needed.includes(name))).toEqual([]);
  });

  it("shows no walk list on a screen", () => {
    const serverFiles = sources(join(repositoryRoot, "apps/server/src"), [".ts"]);
    const webFiles = sources(join(repositoryRoot, "apps/web/src"), [".ts", ".vue"]);
    const named = (files: string[], pattern: RegExp) =>
      files
        .filter((path) => pattern.test(readFileSync(path, "utf8")))
        .map((path) => posixRelative(repositoryRoot, path));
    // The Session and Knowledge walks have no route.
    expect(named(serverFiles, /walkSessionIds|KNOWLEDGE_BY_WALK/)).toEqual([]);
    // The outstanding-item walk reaches the Web only as a set of IDs for select-all.
    expect(named(webFiles, /listOutstandingItemIds\(/)).toEqual([
      "apps/web/src/api/outstanding-items.ts",
      "apps/web/src/stores/outstanding-items.ts",
    ]);
    const store = readFileSync(join(repositoryRoot, "apps/web/src/stores/outstanding-items.ts"), "utf8");
    expect(store).toMatch(/for \(const id of result\.itemIds\) ids\.add\(id\);/);
  });

  it("writes no stamped table with INSERT OR REPLACE, which would give an existing row a new walk_seq", () => {
    const stamped = [
      "sessions",
      "knowledge",
      "knowledge_candidates",
      "agent_review_request_items",
      "knowledge_audit",
      "knowledge_feedback",
      "knowledge_page_versions",
      "outstanding_items",
      "session_links",
      "evidence",
      "outstanding_cleanup_requests",
      "report_synthesis_requests",
      "metadata_backfill_requests",
    ];
    const offenders = storageFiles.flatMap(({ path, text }) =>
      stamped
        .filter((table) => new RegExp(`INSERT\\s+OR\\s+REPLACE\\s+INTO\\s+${table}\\b`, "i").test(text))
        .map((table) => `${path}: ${table}`),
    );
    expect(offenders).toEqual([]);
  });
});
