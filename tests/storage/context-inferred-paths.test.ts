import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_APPLIES_TO_ENTRIES,
  MAX_APPLIES_TO_ENTRY_LENGTH,
  MAX_APPLIES_TO_GLOB_STARS,
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  windowCut,
  type ContextResult,
} from "../../packages/core/src/index.js";
import { WINDOW_REGISTRY } from "../../packages/storage/src/query/window-registry.js";
import { CHANGED_FILES_NORMAL } from "../../packages/storage/src/search-repository.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

interface ServiceInternals {
  inferTaskPaths: boolean;
  searchIndex: { knowledgeForWeightedPaths: (...args: unknown[]) => unknown };
}

const stores: WorkIntelligenceStore[] = [];
/**
 * A fixed project root: the root is part of the measured context, so a temporary directory (whose length differs by
 * platform, and is long on Windows) changed what fit in the budget. Nothing here reads the directory.
 */
const FIXTURE_ROOT = resolve("/wi-fixture/lantern-works");
const filler = "The fictional lantern ledger keeps its verified wick spacing window and its source notes. ";
const BURNER_TITLE = `Burner tolerance rule ${"for the valve and dial assembly ".repeat(10)}`.trim();
const TASK = "rework swarm frame splitting";
const LONG_FILLER = "x ".repeat(60);

function setup() {
  const root = FIXTURE_ROOT;
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Fictional Lantern Works", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 2, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);
  const record = (key: string, title: string, body: string, appliesTo: string[]) => {
    tick();
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: key,
      kind: "pattern",
      title,
      body,
      appliesTo,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    return result.knowledge;
  };
  const finalize = (
    key: string,
    title: string,
    changedFiles: string[],
    heavy = false,
    nextSteps = heavy ? [filler.repeat(3)] : [],
  ) => {
    tick();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title,
      summary: heavy ? filler.repeat(6) : `${title} touched lantern files.`,
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: heavy ? [filler.repeat(3)] : [],
        verification: [],
        nextSteps,
      },
      changedFiles,
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result.session;
  };
  const service = (store as unknown as { contextRecallService: ServiceInternals }).contextRecallService;
  return { store, root, record, finalize, service };
}

/** The budget holds for the longest served form: the REST JSON (MCP's Agent form only drops complete completeness). */
function servedLength(context: ContextResult): number {
  return JSON.stringify(context).length;
}

function contextOf(
  store: WorkIntelligenceStore,
  root: string,
  focus: { task?: string; paths?: string[] },
): ContextResult {
  const context = store.getContext(root, focus);
  if (context.outcome !== "context") throw new Error("Expected context.");
  return context;
}

function lanternFixture(
  heavy = false,
  heavyCount = 5,
  extra: { burnerTitle?: string; matchedRecentTitle?: string; fillerBody?: string } = {},
) {
  const fixture = setup();
  if (heavy) {
    // The budget trims this unrelated Session out of the recent list, so its steps are what fills the pending column.
    const backlog = Array.from({ length: Math.min(5, 2 + heavyCount) }, () => filler.repeat(3));
    fixture.finalize("backlog", "Ledger", [], false, backlog);
  }
  const scoped = fixture.record("scoped", extra.burnerTitle ?? BURNER_TITLE, "Keep the burner within tolerance.", [
    "src/burner/**",
  ]);
  const first = fixture.finalize("s1", "Rework swarm frame splitting", ["src/burner/valve.ts"], heavy);
  fixture.finalize("s2", "Swarm frame splitting follow up", ["src/burner/valve.ts", "src/burner/dial.ts"], heavy);
  for (let index = 0; heavy && index < heavyCount; index += 1) {
    fixture.finalize(`h${index}`, `Swarm frame splitting heavy ${index}`, ["src/burner/valve.ts"], true);
  }
  // Recorded after the Sessions (so no later change flags it) and before the fillers, so it is the oldest of the 12 newest records: the first one budget trimming takes out.
  const matchedRecent = extra.matchedRecentTitle
    ? fixture.record("matched-recent", extra.matchedRecentTitle, "Seat the valve evenly.", ["src/burner/valve.ts"])
    : undefined;
  // The 12 newest Knowledge records fill recentKnowledge, so the scoped record is reachable only by its path.
  for (let index = 0; index < (matchedRecent ? 11 : 12); index += 1) {
    fixture.record(
      `filler-${index}`,
      `Candle storage note ${index}`,
      extra.fillerBody ?? "Store candles away from the window.",
      [],
    );
  }
  return { ...fixture, scoped, first, matchedRecent };
}

function withoutSupplements(context: ContextResult): unknown {
  const copy = structuredClone(context);
  delete copy.relevant?.supplements;
  copy.omitted = copy.omitted?.filter((omission) => omission.section !== "relevant.supplements");
  if (copy.omitted?.length === 0) delete copy.omitted;
  return copy;
}

/** Which left-out matches are named is filled last, into the room the pointers leave. */
function withoutNamedMatches(answer: unknown): unknown {
  const context = answer as ContextResult;
  const omitted = context.omitted?.map((omission) => {
    if (omission.section !== "relevant.sessions" && omission.section !== "relevant.knowledge") return omission;
    const { ids: _ids, entries: _entries, moreIds: _moreIds, ...counted } = omission;
    return counted;
  });
  return { ...context, ...(omitted ? { omitted: omitted as NonNullable<ContextResult["omitted"]> } : {}) };
}

function withoutRecentAndSupplements(context: ContextResult): unknown {
  const copy = structuredClone(withoutSupplements(context) as ContextResult);
  copy.recentKnowledge = [];
  copy.omitted = copy.omitted?.filter((omission) => omission.section !== "recentKnowledge");
  if (copy.omitted?.length === 0) delete copy.omitted;
  return copy;
}

function withFeatureOff<T>(service: ServiceInternals, run: () => T): T {
  service.inferTaskPaths = false;
  try {
    return run();
  } finally {
    service.inferTaskPaths = true;
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
});

describe("work_get_context inferred-path Knowledge supplements", () => {
  it("surfaces appliesTo-scoped Knowledge for a task without paths through the files of similar Sessions", () => {
    const { store, root, scoped, first } = lanternFixture();
    const context = contextOf(store, root, { task: TASK });

    expect(context.relevant?.knowledge.map((item) => item.id)).not.toContain(scoped.id);
    const pointer = context.relevant?.supplements?.find((item) => item.id === scoped.id);
    expect(pointer).toMatchObject({ type: "knowledge", title: BURNER_TITLE });
    expect(pointer?.includedBecause.kind).toBe("inferred_path");
    if (pointer?.includedBecause.kind !== "inferred_path") throw new Error("Expected an inferred path.");
    expect(pointer.includedBecause.path).toBe("src/burner/valve.ts");
    expect(pointer.includedBecause.sourceSessionIds).toContain(first.id);
    expect(pointer.includedBecause.sourceSessionIds.length).toBeLessThanOrEqual(2);
  });

  it("does no inference and no extra ranking for calls with paths or without a task", () => {
    const { store, root, service } = lanternFixture();
    const spy = vi.spyOn(service.searchIndex, "knowledgeForWeightedPaths");

    const withPaths = contextOf(store, root, { task: TASK, paths: ["src/other/file.ts"] });
    const pathsOnly = contextOf(store, root, { paths: ["src/other/file.ts"] });
    const noFocus = contextOf(store, root, {});

    expect(spy).not.toHaveBeenCalled();
    for (const context of [withPaths, pathsOnly, noFocus]) {
      const kinds = (context.relevant?.supplements ?? []).map((item) => item.includedBecause.kind);
      expect(kinds).not.toContain("inferred_path");
    }
    contextOf(store, root, { task: TASK });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("returns byte-identical responses for calls with paths or without a task, with the feature on or off", () => {
    for (const heavyCount of [0, 1, 5]) {
      const { store, root, service } = lanternFixture(true, heavyCount, { matchedRecentTitle: "Valve seat rule" });
      const focuses = [{ task: TASK, paths: ["src/burner/valve.ts"] }, { paths: ["src/other/file.ts"] }, {}];
      const off = withFeatureOff(service, () => focuses.map((focus) => JSON.stringify(contextOf(store, root, focus))));
      expect(focuses.map((focus) => JSON.stringify(contextOf(store, root, focus)))).toEqual(off);
    }
  });

  it("keeps the rest of a budget-tight response identical to the response without the feature", () => {
    const { store, root, service } = lanternFixture(true);
    const on = contextOf(store, root, { task: TASK });
    const off = withFeatureOff(service, () => contextOf(store, root, { task: TASK }));

    expect(JSON.stringify(withoutNamedMatches(withoutSupplements(on)))).toBe(
      JSON.stringify(withoutNamedMatches(withoutSupplements(off))),
    );
    expect(servedLength(on)).toBeLessThanOrEqual(9_800);
    expect(on.omitted?.some((omission) => omission.section === "relevant.supplements")).toBe(true);
    expect((off.relevant?.supplements ?? []).some((item) => item.includedBecause.kind === "inferred_path")).toBe(false);
  });

  it("offers a Knowledge only when at least two similar Sessions support it", () => {
    const { store, root, record, finalize, scoped } = lanternFixture();
    const solo = record("solo", "Gear mesh rule", "Keep the gears meshed.", ["src/solo/**"]);
    finalize("solo-1", "Swarm frame splitting solo gear", ["src/solo/gear.ts"]);
    const ids = () => (contextOf(store, root, { task: TASK }).relevant?.supplements ?? []).map((item) => item.id);

    expect(ids()).toContain(scoped.id);
    expect(ids()).not.toContain(solo.id);
    finalize("solo-2", "Swarm frame splitting solo gear again", ["src/solo/gear.ts"]);
    expect(ids()).toContain(solo.id);
  });

  it("labels the pointer with the inferred file and the Sessions to read first", () => {
    const { store, root, scoped } = lanternFixture();
    const pointer = contextOf(store, root, { task: TASK }).relevant?.supplements?.find((item) => item.id === scoped.id);
    expect(pointer?.includedBecause.kind).toBe("inferred_path");
    if (pointer?.includedBecause.kind !== "inferred_path") throw new Error("Expected an inferred path.");
    expect(pointer.includedBecause.path).toBe("src/burner/valve.ts");
    expect(pointer.includedBecause.sourceSessionIds.length).toBeGreaterThan(0);
  });
});

describe("work_get_context inferred-path budget yield", () => {
  it("shortens unmatched recentKnowledge to titles before popping any, and changes nothing else", () => {
    const { store, root, scoped, service } = lanternFixture(true, 1, { fillerBody: LONG_FILLER });
    const on = contextOf(store, root, { task: TASK });
    const off = withFeatureOff(service, () => contextOf(store, root, { task: TASK }));

    expect(on.relevant?.supplements?.map((item) => item.id)).toEqual([scoped.id]);
    expect(servedLength(on)).toBeLessThanOrEqual(9_800);
    expect(JSON.stringify(withoutRecentAndSupplements(on))).toBe(JSON.stringify(withoutRecentAndSupplements(off)));
    expect(on.recentKnowledge.map((item) => item.id)).toEqual(off.recentKnowledge.map((item) => item.id));
    expect(on.omitted?.find((omission) => omission.section === "recentKnowledge")).toEqual(
      off.omitted?.find((omission) => omission.section === "recentKnowledge"),
    );
    const shortened = on.recentKnowledge.filter((item) => item.excerpt === "");
    expect(shortened.length).toBeGreaterThan(0);
    expect(shortened.every((item) => item.excerptTruncated === true)).toBe(true);
    const firstShortened = on.recentKnowledge.findIndex((item) => item.excerpt === "");
    expect(on.recentKnowledge.slice(firstShortened).every((item) => item.excerpt === "")).toBe(true);
    expect(on.recentKnowledge.slice(0, firstShortened)).toEqual(off.recentKnowledge.slice(0, firstShortened));
  });

  it("pops recentKnowledge only when every unmatched record is already title-only and the pointer still does not fit", () => {
    const { store, root, scoped, service } = lanternFixture(true, 2, {
      burnerTitle: "Burner rule",
      fillerBody: LONG_FILLER,
    });
    const on = contextOf(store, root, { task: TASK });
    const off = withFeatureOff(service, () => contextOf(store, root, { task: TASK }));

    expect(on.relevant?.supplements?.map((item) => item.id)).toContain(scoped.id);
    expect(servedLength(on)).toBeLessThanOrEqual(9_800);
    expect(on.recentKnowledge.length).toBeLessThan(off.recentKnowledge.length);
    expect(on.recentKnowledge.every((item) => item.excerpt === "" && item.excerptTruncated === true)).toBe(true);
    const before = off.omitted?.find((omission) => omission.section === "recentKnowledge");
    const after = on.omitted?.find((omission) => omission.section === "recentKnowledge");
    expect(after?.count).toBe((before?.count ?? 0) + off.recentKnowledge.length - on.recentKnowledge.length);
    expect(after?.reasons).toContain("預算限制：較低優先 Knowledge");
  });

  it("never exceeds the budget and keeps first-round content", () => {
    for (const heavyCount of [0, 1, 2, 3, 5]) {
      const { store, root, service } = lanternFixture(true, heavyCount, { matchedRecentTitle: "Valve seat rule" });
      const off = withFeatureOff(service, () => contextOf(store, root, { task: TASK }));
      const on = contextOf(store, root, { task: TASK });
      expect(servedLength(on)).toBeLessThanOrEqual(9_800);
      expect(JSON.stringify(on.relevant?.knowledge)).toBe(JSON.stringify(off.relevant?.knowledge));
      expect(JSON.stringify(on.relevant?.sessions)).toBe(JSON.stringify(off.relevant?.sessions));
    }
  });

  it("promotes a matched recentKnowledge record into one labelled pointer and never shortens or pops it", () => {
    for (const heavyCount of [0, 1]) {
      const { store, root, scoped, matchedRecent, service } = lanternFixture(true, heavyCount, {
        matchedRecentTitle: "Valve seat rule",
      });
      const off = withFeatureOff(service, () => contextOf(store, root, { task: TASK }));
      expect(off.recentKnowledge.map((item) => item.id)).toContain(matchedRecent!.id);

      const on = contextOf(store, root, { task: TASK });
      const pointers = (on.relevant?.supplements ?? []).map((item) => item.id);
      expect(pointers).toContain(matchedRecent!.id);
      expect(pointers).toContain(scoped.id);
      expect(on.recentKnowledge.map((item) => item.id)).not.toContain(matchedRecent!.id);
      expect(JSON.stringify(on.omitted)).not.toContain(matchedRecent!.id);
      expect(servedLength(on)).toBeLessThanOrEqual(9_800);
    }
  });

  it("brings back a record budget trimming took out of recentKnowledge and keeps the omission counts consistent", () => {
    const { store, root, scoped, matchedRecent, service } = lanternFixture(true, 3, {
      burnerTitle: "Burner rule",
      matchedRecentTitle: "Valve seat rule",
    });
    store.updateKnowledge({ projectRoot: root, knowledgeId: scoped.id, status: "archived" });
    const off = withFeatureOff(service, () => contextOf(store, root, { task: TASK }));
    const on = contextOf(store, root, { task: TASK });

    console.log(
      "DBG",
      servedLength(off),
      servedLength(on),
      off.recentKnowledge.length,
      on.recentKnowledge.length,
      on.pendingOutstandingItems.length,
      JSON.stringify(off.omitted?.find((i) => i.section === "recentKnowledge")),
      JSON.stringify(on.omitted?.find((i) => i.section === "relevant.supplements")),
    );
    const omission = (context: ContextResult) => context.omitted?.find((item) => item.section === "recentKnowledge");
    expect((on.relevant?.supplements ?? []).map((item) => item.id)).toContain(matchedRecent!.id);
    const kept = omission(on);
    expect(kept?.count).toBe((omission(off)?.count ?? 0) - 1);
    expect(kept?.ids ?? []).not.toContain(matchedRecent!.id);
    expect((kept?.ids?.length ?? 0) + (kept?.moreIds ?? 0)).toBe(kept?.count);
    expect(servedLength(on)).toBeLessThanOrEqual(9_800);
  });
});

describe("work_get_context inferred-path completeness", () => {
  it("turns partial (work_budget) on the record whose appliesTo comparison spends the match budget, and not before", () => {
    const { store, root, scoped, record } = lanternFixture();
    const pointerIds = (context: ContextResult) => (context.relevant?.supplements ?? []).map((item) => item.id);
    let before = contextOf(store, root, { task: TASK });
    expect(before.completeness).toEqual({ state: "complete" });
    expect(pointerIds(before)).toContain(scoped.id);
    // Newer valid Knowledge with 30 long entries each: the newest-first scan compares them before the scoped record.
    for (let heavy = 0; heavy < 400; heavy += 1) {
      record(
        `heavy-${heavy}`,
        `Synthetic heavy rule ${heavy}`,
        "Fictional.",
        Array.from(
          { length: 30 },
          (_, entry) => `docs/${String(heavy).padStart(3, "0")}-${entry}-${"a".repeat(960)}.md`,
        ),
      );
      const after = contextOf(store, root, { task: TASK });
      if (after.completeness.state === "complete") {
        expect(pointerIds(after)).toContain(scoped.id);
        before = after;
        continue;
      }
      expect(before.completeness).toEqual({ state: "complete" });
      expect(after.completeness).toMatchObject({
        state: "partial",
        reason: "work_budget",
        unresumable: { window: "knowledge.appliesTo.scan" },
      });
      expect(pointerIds(after)).not.toContain(scoped.id);
      return;
    }
    throw new Error("The match budget never ran out.");
  });

  it("cannot reach the inferred-path cut: at most 5 Sessions of at most 20 changed files are read", () => {
    const { store, root, finalize } = setup();
    const limit = WINDOW_REGISTRY.find((entry) => entry.id === "search.weightedPaths")!.limit;
    // Six similar Sessions of 20 distinct files and one of 21 (above the ordinary change size, so never weighed).
    for (let session = 0; session < 6; session += 1) {
      finalize(
        `wide-${session}`,
        `Swarm frame splitting part ${session}`,
        Array.from({ length: CHANGED_FILES_NORMAL }, (_, file) => `src/s${session}/f${file}.ts`),
      );
    }
    finalize(
      "too-wide",
      "Swarm frame splitting everything",
      Array.from({ length: CHANGED_FILES_NORMAL + 1 }, (_, file) => `src/wide/f${file}.ts`),
    );

    const context = contextOf(store, root, { task: TASK });

    expect(5 * CHANGED_FILES_NORMAL).toBe(limit);
    expect(windowCut(context.completeness, "search.weightedPaths")).toBeUndefined();
  });
});

describe("stored appliesTo above the write limits (#659 mcp-a round 4)", () => {
  function storedFixture(list: string[]) {
    const fixture = lanternFixture();
    const knowledge = fixture.record("stored", "Stored wide rule", "Fictional.", ["docs/legacy/**"]);
    // An imported list stored unchanged: the import bound is wider than the write limits.
    (fixture.store as unknown as { db: { prepare(sql: string): { run(...values: unknown[]): unknown } } }).db
      .prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?")
      .run(JSON.stringify(list), knowledge.id);
    return { ...fixture, knowledge };
  }

  function expectFound(fixture: { store: WorkIntelligenceStore; root: string }, id: string, path: string) {
    const context = contextOf(fixture.store, fixture.root, { paths: [path] });
    expect(context.completeness).toEqual({ state: "complete" });
    expect(context.relevant?.knowledge.map((item) => item.id)).toContain(id);
    const history = fixture.store.getFileHistory({ projectRoot: fixture.root, paths: [path] });
    if (history.outcome !== "file_history") throw new Error("Expected file history.");
    expect(history.completeness).toEqual({ state: "complete" });
    expect(history.knowledge.map((item) => item.id)).toContain(id);
    for (const recall of [
      fixture.store.recall({ projectRoot: fixture.root, paths: [path], limit: 8 }),
      fixture.store.recall({ paths: [path], limit: 8 }),
    ]) {
      if (recall.outcome !== "recall") throw new Error("Expected recall.");
      expect(recall.completeness).toEqual({ state: "complete" });
      expect(recall.hits.map((hit) => hit.id)).toContain(id);
      expect(recall).not.toHaveProperty("warnings");
    }
  }

  it("compares every entry an import can store: 100 entries, one of 4,096 characters, the last one matching", () => {
    const list = [
      `docs/legacy/${"l".repeat(MAX_STORED_APPLIES_TO_ENTRY_LENGTH - 15)}.md`,
      ...Array.from({ length: MAX_STORED_APPLIES_TO_ENTRIES - 2 }, (_, entry) => `docs/legacy/x${entry}.md`),
      "src/legacy/last.md",
    ];
    expect(list[0]).toHaveLength(MAX_STORED_APPLIES_TO_ENTRY_LENGTH);
    const fixture = storedFixture(list);

    expectFound(fixture, fixture.knowledge.id, "src/legacy/last.md");
    expect(contextOf(fixture.store, fixture.root, { task: TASK }).completeness).toEqual({ state: "complete" });
  });

  it("matches a stored glob above the star bound, so a complete read never hides it", () => {
    const fixture = storedFixture([`src/${"*a".repeat(MAX_APPLIES_TO_GLOB_STARS + 1)}/**`]);

    expectFound(fixture, fixture.knowledge.id, `src/${"a".repeat(2 * MAX_APPLIES_TO_GLOB_STARS + 2)}/x.ts`);
  });

  it("matches entries the write path lengthened: credential redaction and lowercasing", () => {
    const fixture = lanternFixture();
    const dotted = `docs/${"İ".repeat(600)}/x.md`;
    const credentials = `src/${Array.from({ length: 45 }, () => "AKIA" + "ABCDEFGHIJKLMNOP").join("/")}/x.ts`;
    const lowered = fixture.record("dotted", "Dotted rule", "Fictional.", [dotted]);
    const redacted = fixture.record("redacted", "Redacted rule", "Fictional.", [credentials]);
    expect(dotted.toLowerCase().length).toBeGreaterThan(MAX_APPLIES_TO_ENTRY_LENGTH);
    expect(redacted.appliesTo[0]!.length).toBeGreaterThan(MAX_APPLIES_TO_ENTRY_LENGTH);

    expectFound(fixture, lowered.id, dotted);
    expect(contextOf(fixture.store, fixture.root, { paths: ["zzz/none.txt"] }).completeness).toEqual({
      state: "complete",
    });
  });

  it("leaves the finalize hint complete when a stored list is above the write limits", () => {
    const fixture = storedFixture([
      "docs/legacy/**",
      ...Array.from({ length: MAX_APPLIES_TO_ENTRIES }, (_, entry) => `docs/legacy/x${entry}.md`),
    ]);
    for (const key of ["g0", "g1"]) {
      const result = fixture.store.finalizeSession({
        projectRoot: fixture.root,
        idempotencyKey: key,
        title: `Unrelated change ${key}`,
        summary: "Fictional.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["zzz/unrelated.ts"],
        verification: { status: "passed" },
      });
      expect(result).not.toHaveProperty("knowledgeToReviewTruncated");
    }
  });
});
