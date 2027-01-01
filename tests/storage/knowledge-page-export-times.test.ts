import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageSection, ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { readProjectDataImportBytes } from "../../packages/storage/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * A file carries each section's baseline no later than any source its computer names there (#659), so whoever takes the
 * file names those sources too. Taking such a file back changes nothing.
 */

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const section = (heading: string, sourceSessionIds: string[], content = heading): KnowledgePageSection => ({
  heading,
  content,
  sourceSessionIds,
});

type Path = "bundle" | "stream";
type Scope = "project" | "all";

function world() {
  vi.useFakeTimers({ toFake: ["Date"] });
  let now = Date.UTC(2030, 0, 1, 8);
  vi.setSystemTime(now);
  const tick = () => vi.setSystemTime((now += 1000));
  const directory = makeTemporaryDirectory("wi-export-times-");
  directories.push(directory);
  const projectRoot = join(directory, "apiary");
  mkdirSync(projectRoot);
  let keys = 0;
  const key = () => `k-${(keys += 1)}`;
  const computer = () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    return store;
  };
  const one = computer();
  one.updateProject(one.addProject("Apiary", projectRoot).id, { status: "tracked" });
  const projectId = one.listProjects()[0]!.id;
  const finalize = () => {
    tick();
    const result = one.finalizeSession({
      projectRoot,
      idempotencyKey: key(),
      title: "Fictional",
      summary: "Fictional.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const s = finalize();
  const x = finalize();
  const file = (from: WorkIntelligenceStore, scope: Scope = "project") => {
    tick();
    return from.exportProjectData(scope === "all" ? everyProject(from) : { projectIds: [projectId] });
  };
  const take = (
    to: WorkIntelligenceStore,
    bundle: ReturnType<typeof file>,
    strategy: ProjectDataImportStrategy = "newer-wins",
    path: Path = "bundle",
  ) => {
    tick();
    let result;
    if (path === "bundle") {
      result = to.importProjectData({ bundle: structuredClone(bundle), strategy });
    } else {
      const spillPath = join(directory, `${key()}.spill`);
      const validated = readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, strategy })), {
        envelope: "request",
        spillPath,
      });
      result = to.importProjectData(validated);
    }
    to.updateProject(projectId, { status: "tracked" });
    return result;
  };
  const send = (from: WorkIntelligenceStore, to: WorkIntelligenceStore) => take(to, file(from));
  const save = (
    on: WorkIntelligenceStore,
    query: { headings?: string[] },
    body: { sections?: KnowledgePageSection[]; upsertSections?: KnowledgePageSection[] },
  ) => {
    tick();
    const read = on.getKnowledgePageContext({ projectRoot, slug: SLUG, ...query });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    tick();
    const saved = on.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key(),
      reviewToken: read.reviewToken!,
      ...body,
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  };
  const page = (on: WorkIntelligenceStore) => {
    const result = on.listKnowledgePages({ projectRoot });
    if (result.outcome !== "knowledge_pages") throw new Error(result.outcome);
    return result.items[0]!;
  };
  const flags = (on: WorkIntelligenceStore) => (page(on).reviewSections ?? []).map(({ heading }) => heading);
  const correct = (on: WorkIntelligenceStore, sessionId: string) => {
    tick();
    on.updateSessionSummary({ sessionId, idempotencyKey: key(), summary: key() });
  };
  const state = (on: WorkIntelligenceStore) => {
    const { version, newSessionCount, checkedThrough, sourcedThrough } = page(on);
    return { version, newSessionCount, checkedThrough, sourcedThrough };
  };
  const exported = (on: WorkIntelligenceStore) =>
    JSON.parse(String(file(on).tables.knowledge_pages[0]!.sections_json)) as Array<{ sourcedThrough?: string | null }>;

  /** Computer 2 corrects `s`; computer 1 then writes A from the old `s`, and computer 2 takes the page. */
  const unreadOnTwo = (rewrite = false) => {
    const two = computer();
    send(one, two);
    correct(two, s);
    one.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    save(one, {}, { sections: [section("A", [s]), section("B", [x])] });
    send(one, two);
    if (rewrite) save(two, { headings: ["B"] }, { upsertSections: [section("A", [s], "A, not read")] });
    return two;
  };
  return { one, s, x, computer, file, take, send, save, page, flags, state, correct, exported, unreadOnTwo };
}

describe("a file carries the check times its computer has sources against", () => {
  it.each([false, true])("is named by the next computers too (computer 2 rewrote the section: %s)", (rewrite) => {
    const { one, computer, send, flags, unreadOnTwo } = world();
    const two = unreadOnTwo(rewrite);
    const three = computer();
    expect(flags(two)).toEqual(["A"]);

    send(two, one);
    send(two, three);

    expect(flags(one)).toEqual(["A"]);
    expect(flags(three)).toEqual(["A"]);
  });

  it("lowers only a section that names a source older than it", () => {
    const { one, x, exported, correct, unreadOnTwo } = world();
    const two = unreadOnTwo();
    const [a, b] = exported(one);

    // A source corrected after the section was written is later than it, so the time needs no lowering.
    correct(two, x);
    const [lowered, kept] = exported(two);

    expect(lowered!.sourcedThrough! < (a!.sourcedThrough ?? "~")).toBe(true);
    expect(kept).toEqual(b);
  });

  it("takes the writer's file without a conflict after a relay's, under another version number", () => {
    const { one, s, x, computer, send, save, state, correct, flags } = world();
    const two = computer();
    const relay = computer();
    const projectRoot = one.listProjects()[0]!.rootPath;
    one.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    save(one, {}, { sections: [section("A", [s]), section("B", [x])] });
    send(one, two);
    send(one, relay);
    correct(relay, s);
    // Computer 2 writes a version of its own, so it numbers the writer's next one differently.
    save(two, { headings: ["B"] }, { upsertSections: [section("B", [x], "B, written on two")] });
    save(one, {}, { sections: [section("A", [s], "A again"), section("B", [x], "B again")] });
    send(one, relay);
    send(relay, two);
    const settled = state(two);

    const result = send(one, two);

    expect(result.conflicts.knowledge_pages).toBe(0);
    expect(state(two)).toEqual(settled);
    expect(flags(two)).toEqual(flags(relay));
  });

  it("still takes a new version that differs only in the time, so a check reaches the next computer", () => {
    const { one, s, x, computer, send, save, correct, flags } = world();
    const two = computer();
    const projectRoot = one.listProjects()[0]!.rootPath;
    one.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    save(one, {}, { sections: [section("A", [s]), section("B", [x])] });
    correct(one, s);
    send(one, two);
    expect(flags(two)).toEqual(["A"]);

    save(one, { headings: ["A"] }, { upsertSections: [section("A", [s])] });
    // Asking for an update here leaves this copy of the page the later updated one; the history still tells the newer.
    two.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    send(one, two);

    expect(flags(two)).toEqual([]);
  });

  it("takes the least time of every named source, in any section", () => {
    const { one, computer, send, s, x, save, correct, flags } = world();
    const two = computer();
    send(one, two);
    correct(two, x);
    correct(two, s);
    one.requestKnowledgePageUpdate({ projectRoot: one.listProjects()[0]!.rootPath, slug: SLUG });
    save(one, {}, { sections: [section("A", [s]), section("B", [s, x])] });
    send(one, two);
    const three = computer();

    send(two, three);

    expect(flags(three)).toEqual(flags(two));
    expect(flags(three)).toEqual(["A", "B"]);
  });

  describe.each(["bundle", "stream"] as const)("the %s import path", (path) => {
    it.each(["project", "all"] as const)("takes a lowered %s file back without a conflict or a write", (scope) => {
      const { one, file, take, flags, state, unreadOnTwo } = world();
      const two = unreadOnTwo();
      const bundle = file(two, scope);
      take(one, bundle, "newer-wins", path);
      const settled = state(one);
      const names = flags(one);

      const again = take(one, bundle, "newer-wins", path);

      expect(Object.values(again.conflicts).every((count) => count === 0)).toBe(true);
      expect(Object.values(again.updates).every((count) => count === 0)).toBe(true);
      expect(Object.values(again.additions).every((count) => count === 0)).toBe(true);
      expect(state(one)).toEqual(settled);
      expect(flags(one)).toEqual(names);
    });

    it.each(["newer-wins", "merge"] as const)("finds the same content in its own lowered page under %s", (strategy) => {
      const { one, file, take, state, unreadOnTwo } = world();
      const two = unreadOnTwo();
      const before = state(one);

      const result = take(one, file(two), strategy, path);

      expect(result.conflicts.knowledge_pages).toBe(0);
      expect(result.updates.knowledge_pages).toBe(0);
      expect(state(one)).toEqual(before);
    });
  });

  it("converges after a round trip, A to B to A to B", () => {
    const { one, send, state, flags, unreadOnTwo, exported } = world();
    const two = unreadOnTwo();
    send(two, one);
    send(one, two);
    const first = { one: [state(one), flags(one), exported(one)], two: [state(two), flags(two), exported(two)] };

    send(two, one);
    send(one, two);

    expect({ one: [state(one), flags(one), exported(one)], two: [state(two), flags(two), exported(two)] }).toEqual(
      first,
    );
    expect(exported(one)).toEqual(exported(two));
    expect(flags(one)).toEqual(flags(two));
  });
});
