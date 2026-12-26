import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LAST_PHASE, phaseEnded } from "../../packages/storage/bench/lib/work-gates.mjs";
import { WINDOW_REGISTRY, type WindowEntry } from "../../packages/storage/src/query/window-registry.js";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const START = "<!-- window-registry:start -->";
const END = "<!-- window-registry:end -->";

// A budget is a window too: PATH_SEARCH_BUDGET went unchecked while its registry entry named another file (review F2, M2).
const WINDOW_NAME = /_LIMITS?$|_WINDOW$|_SCAN|_BUDGET$/;
const CONSTANT_DECLARATION = /^(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\b/gm;

function storageSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return storageSources(path);
    return entry.name.endsWith(".ts") && entry.name !== "window-registry.ts" ? [path] : [];
  });
}

function declaredLimit(source: string, constant: string): number | undefined {
  const match = new RegExp(`const ${constant}\\s*=\\s*([0-9_]+)`).exec(source);
  return match?.[1] === undefined ? undefined : Number(match[1].replaceAll("_", ""));
}

/** { w | phaseEnded(w.removedIn) }: the windows a phase was to remove and did not. */
function outlivedWindows(entries: readonly WindowEntry[], currentPhase?: number): string[] {
  return entries
    .filter(({ removedIn }) => removedIn !== "kept" && phaseEnded(removedIn, currentPhase) !== undefined)
    .map(({ id }) => id);
}

function renderRow(entry: WindowEntry): string {
  const signal = { completeness: "completeness", "legacy-flag": "舊旗標", exact: "精確", none: "無" }[entry.signal];
  const removed = entry.removedIn === "kept" ? "保留" : `階段 ${entry.removedIn}`;
  const marker = entry.markerIn === 1 ? "，階段 1 加標記" : "";
  const file = entry.file.replace("packages/storage/src/", "");
  const limits = [entry.limit, ...(entry.also?.map((extra) => extra.limit) ?? [])]
    .map((limit) => limit.toLocaleString("en-US"))
    .join(" / ");
  return `| \`${entry.id}\` | \`${file}\` \`${entry.constant}\` | ${limits} | ${signal} | ${entry.resumable ? "是" : "否"} | ${removed}${marker} |`;
}

function normalize(table: string): string {
  return table
    .split("\n")
    .map((line) =>
      line
        .split("|")
        .map((cell) => cell.trim().replace(/^(:?)-+(:?)$/, "$1---$2"))
        .join("|"),
    )
    .join("\n");
}

function renderTable(): string {
  return [
    "| 視窗 | 位置 | 上限 | 現行停止訊號 | 可續讀 | 移除階段 |",
    "| --- | --- | ---: | --- | --- | --- |",
    ...WINDOW_REGISTRY.map(renderRow),
  ].join("\n");
}

describe("window registry", () => {
  it("lists each window once, by a unique id", () => {
    const ids = WINDOW_REGISTRY.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("matches the limit declared in source", () => {
    for (const entry of WINDOW_REGISTRY) {
      const source = readFileSync(join(repositoryRoot, entry.file), "utf8");
      if (entry.expression !== undefined) {
        expect(source, entry.id).toContain(entry.expression);
      } else {
        expect(declaredLimit(source, entry.constant), entry.id).toBe(entry.limit);
      }
      for (const extra of entry.also ?? []) {
        if (extra.expression !== undefined) expect(source, `${entry.id} ${extra.constant}`).toContain(extra.expression);
        else expect(declaredLimit(source, extra.constant), `${entry.id} ${extra.constant}`).toBe(extra.limit);
      }
    }
  });

  it("gives every silent window a marker in Phase 1, a removal by Phase 2, or a reason to keep it", () => {
    for (const entry of WINDOW_REGISTRY.filter((candidate) => candidate.signal === "none")) {
      const covered =
        entry.markerIn === 1 || entry.removedIn === "kept" || (entry.removedIn !== 3 && entry.removedIn <= 2);
      expect(covered, entry.id).toBe(true);
    }
  });

  it("lowers the number of silent windows as batch C1 turns lists into cursors", () => {
    // None left: search.weightedReferences reports its cut through the context's completeness.
    const MAX_SILENT_WINDOWS = 0;
    const silent = WINDOW_REGISTRY.filter((entry) => entry.signal === "none").map((entry) => entry.id);
    expect(silent.length, silent.join(", ")).toBeLessThanOrEqual(MAX_SILENT_WINDOWS);
  });

  it("says why every exact window still returns every row", () => {
    for (const entry of WINDOW_REGISTRY.filter((candidate) => candidate.signal === "exact")) {
      expect(entry.boundedBy?.trim().length ?? 0, entry.id).toBeGreaterThan(10);
    }
  });

  it("keeps no window past the phase that was to remove it", () => {
    expect(outlivedWindows(WINDOW_REGISTRY)).toEqual([]);
  });

  it("finds a window once its phase has ended, and never one that is kept", () => {
    const [sample] = WINDOW_REGISTRY as [WindowEntry, ...WindowEntry[]];
    const entries = ([1, 2, 3, "kept"] as const).map((removedIn) => ({ ...sample, removedIn }));
    const phasesFound = (phase: number) =>
      entries.filter((entry) => outlivedWindows([entry], phase).length > 0).map(({ removedIn }) => removedIn);
    expect(phasesFound(1)).toEqual([]);
    expect(phasesFound(2)).toEqual([1]);
    expect(phasesFound(3)).toEqual([1, 2]);
    expect(phasesFound(LAST_PHASE)).toEqual([1, 2, 3]);
    expect(outlivedWindows([], LAST_PHASE)).toEqual([]);
  });

  it("removes the appliesTo load bound with the appliesTo scan in Phase 3 (knowledge_applies stops reading the lists)", () => {
    const byId = new Map(WINDOW_REGISTRY.map((entry) => [entry.id, entry.removedIn]));
    expect(byId.get("knowledge.appliesTo.scan")).toBe(3);
    expect(byId.get("knowledge.appliesToRowBytes")).toBe(3);
  });

  it("explains every window that is kept", () => {
    for (const entry of WINDOW_REGISTRY.filter((candidate) => candidate.removedIn === "kept")) {
      expect(entry.reason?.trim().length ?? 0, entry.id).toBeGreaterThan(10);
    }
  });

  it("maps every window in the query-contract allowlist to a registry id or a declared display cap", () => {
    const allowlist = JSON.parse(
      readFileSync(join(repositoryRoot, "tests", "storage", "fixtures", "query-contract-allowlist.json"), "utf8"),
    ) as Record<
      string,
      { windows?: { constants: string[]; reason: string; registry?: string[]; displayCaps?: string[] } }
    >;
    const byId = new Map(WINDOW_REGISTRY.map((entry) => [entry.id, entry]));
    const problems: string[] = [];
    const claimed = new Set<string>();
    for (const [file, entry] of Object.entries(allowlist)) {
      if (entry.windows === undefined) continue;
      const { constants, registry = [], displayCaps = [] } = entry.windows;
      if (registry.length + displayCaps.length !== constants.length) {
        problems.push(
          `${file}: ${constants.length} windows but ${registry.length} registry ids and ${displayCaps.length} display caps`,
        );
      }
      for (const cap of displayCaps) {
        if (!constants.includes(cap)) problems.push(`${file}: display cap ${cap} is not a window of the file`);
      }
      for (const id of registry) {
        claimed.add(id);
        if (byId.get(id)?.file !== file)
          problems.push(`${file}: registry id ${id} is missing or lives in another file`);
      }
    }
    for (const entry of WINDOW_REGISTRY) {
      const scanned = allowlist[entry.file]?.windows;
      const isLiteralOrConstant =
        entry.expression?.includes("LIMIT") === true || scanned?.constants.includes(entry.constant);
      if (isLiteralOrConstant && !claimed.has(entry.id))
        problems.push(`${entry.id}: scanned by the ratchet but not claimed by the allowlist`);
    }
    expect(problems).toEqual([]);
  });

  it("knows every module constant that looks like a read window", () => {
    const notWindows = JSON.parse(
      readFileSync(join(repositoryRoot, "tests", "storage", "fixtures", "not-read-window-constants.json"), "utf8"),
    ) as { categories: string[]; files: Record<string, Record<string, string>> };
    const allowlist = JSON.parse(
      readFileSync(join(repositoryRoot, "tests", "storage", "fixtures", "query-contract-allowlist.json"), "utf8"),
    ) as Record<string, { windows?: { displayCaps?: string[] } }>;
    const registered = new Set(
      WINDOW_REGISTRY.flatMap((entry) => [
        `${entry.file}|${entry.constant}`,
        ...(entry.also ?? []).map((extra) => `${entry.file}|${extra.constant}`),
      ]),
    );
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const path of storageSources(join(repositoryRoot, "packages", "storage", "src")).sort()) {
      const file = relative(repositoryRoot, path).split("\\").join("/");
      const text = readFileSync(path, "utf8");
      for (const match of text.matchAll(CONSTANT_DECLARATION)) {
        const name = match[1] as string;
        if (!WINDOW_NAME.test(name)) continue;
        seen.add(`${file}|${name}`);
        const known =
          registered.has(`${file}|${name}`) ||
          allowlist[file]?.windows?.displayCaps?.includes(name) === true ||
          notWindows.files[file]?.[name] !== undefined;
        if (!known)
          problems.push(`${file}: ${name} is neither in the window registry nor in not-read-window-constants.json`);
      }
    }
    for (const [file, names] of Object.entries(notWindows.files)) {
      for (const [name, category] of Object.entries(names)) {
        if (!notWindows.categories.includes(category))
          problems.push(`${file}: ${name} has the category "${category}", which is not one of the allowed categories`);
        if (!seen.has(`${file}|${name}`))
          problems.push(`${file}: ${name} is listed as not a read window but no longer exists`);
        if (registered.has(`${file}|${name}`))
          problems.push(`${file}: ${name} is in the registry, remove it from the not-a-window list`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("renders the table in docs/architecture.md", () => {
    const doc = readFileSync(join(repositoryRoot, "docs", "architecture.md"), "utf8");
    const start = doc.indexOf(START);
    const end = doc.indexOf(END);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(normalize(doc.slice(start + START.length, end).trim())).toBe(normalize(renderTable()));
  });
});
