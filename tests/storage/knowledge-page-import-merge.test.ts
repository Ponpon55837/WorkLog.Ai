import { Buffer } from "node:buffer";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgePageRecord,
  KnowledgePageSection,
  ProjectDataExport,
  ProjectDataImportInput,
  ProjectDataImportPreview,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { readProjectDataImportBytes } from "../../packages/storage/src/project-data-import-stream.js";
import { plannerColumns, type ValidatedProjectDataImport } from "../../packages/storage/src/project-data-transfer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type ImportRequest = ProjectDataImportInput | ValidatedProjectDataImport;

const SLUG = "architecture";
const MINUTE = 60_000;
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];
let spillCounter = 0;

const reads = [
  [
    "a parsed bundle",
    (bundle: ProjectDataExport, _root: string): ImportRequest => ({ bundle, strategy: "newer-wins" }),
  ],
  [
    "a streamed file",
    (bundle: ProjectDataExport, root: string): ImportRequest => {
      spillCounter += 1;
      return readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, strategy: "newer-wins" })), {
        envelope: "request",
        spillPath: join(root, `import-${spillCounter}.spill`),
      });
    },
  ],
] as const;

interface Machines {
  root: string;
  projectRoot: string;
  projectId: string;
  pageId: string;
  machineA: WorkIntelligenceStore;
  machineB: WorkIntelligenceStore;
  exportA: ProjectDataExport;
  exportB: ProjectDataExport;
  requestedAt: string | undefined;
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function newStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

function exportOf(store: WorkIntelligenceStore, projectId: string): ProjectDataExport {
  return JSON.parse(JSON.stringify(store.exportProjectData({ projectIds: [projectId] }))) as ProjectDataExport;
}

function finalize(store: WorkIntelligenceStore, projectRoot: string, key: string): string {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: `${key} summary.`,
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session for ${key}.`);
  return result.session.id;
}

function savePage(
  store: WorkIntelligenceStore,
  projectRoot: string,
  key: string,
  content: string,
  sourceSessionIds: string[],
): void {
  const context = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
  if (context.outcome !== "knowledge_page_context") throw new Error(`Expected a page context, got ${context.outcome}.`);
  const saved = store.saveKnowledgePage({
    projectRoot,
    slug: SLUG,
    idempotencyKey: key,
    reviewToken: context.reviewToken,
    sections: [{ heading: "Hive notes", content, sourceSessionIds }],
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a saved page, got ${saved.outcome}.`);
}

function createMachines(withLaterRequest: boolean): Machines {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 0, 1));
  const tick = (minutes = 1) => vi.setSystemTime(Date.now() + minutes * MINUTE);
  const root = makeTemporaryDirectory("wi-page-merge-");
  tempDirs.push(root);
  mkdirSync(join(root, "hive"));
  const projectRoot = canonicalizeProjectRoot(join(root, "hive"));

  const machineA = newStore();
  const project = machineA.addProject("Hive", projectRoot);
  machineA.updateProject(project.id, { status: "tracked" });
  const common = finalize(machineA, projectRoot, "common-session");
  tick();
  machineA.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  tick();
  savePage(machineA, projectRoot, "common-v1", "common body", [common]);

  const machineB = newStore();
  machineB.importProjectData({ bundle: exportOf(machineA, project.id) });
  machineB.updateProject(project.id, { status: "tracked" });

  tick();
  const onlyOnA = finalize(machineA, projectRoot, "session-only-on-a");
  tick();
  savePage(machineA, projectRoot, "a-v2", "A body", [common, onlyOnA]);
  tick();
  const onlyOnB = finalize(machineB, projectRoot, "session-only-on-b");
  tick();
  savePage(machineB, projectRoot, "b-v2", "B body", [onlyOnB]);
  tick();
  let requestedAt: string | undefined;
  if (withLaterRequest) {
    machineA.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    requestedAt = new Date(Date.now()).toISOString();
  }

  const listed = machineA.listKnowledgePages({ projectRoot });
  if (listed.outcome !== "knowledge_pages" || !listed.items[0]) throw new Error("Expected the page on machine A.");
  return {
    root,
    projectRoot,
    projectId: project.id,
    pageId: listed.items[0].id,
    machineA,
    machineB,
    exportA: exportOf(machineA, project.id),
    exportB: exportOf(machineB, project.id),
    requestedAt,
  };
}

function cloneMachine(source: ProjectDataExport, projectId: string): WorkIntelligenceStore {
  const clone = newStore();
  clone.importProjectData({ bundle: source });
  clone.updateProject(projectId, { status: "tracked" });
  return clone;
}

function total(counts: Record<string, number | undefined>): number {
  return Object.values(counts).reduce<number>((sum, count) => sum + (count ?? 0), 0);
}

function pageOf(store: WorkIntelligenceStore, projectRoot: string): KnowledgePageRecord {
  const listed = store.listKnowledgePages({ projectRoot });
  if (listed.outcome !== "knowledge_pages" || !listed.items[0]) throw new Error("Expected a listed page.");
  return listed.items[0];
}

function historyOf(store: WorkIntelligenceStore, pageId: string) {
  const result = store.listKnowledgePageVersions(pageId, { limit: 100 });
  if (result.outcome !== "knowledge_page_version_list") throw new Error("Expected page versions.");
  const versions = result.versions.map((summary) => {
    const read = store.getKnowledgePageVersion({ pageId, versionId: summary.id });
    if (read.outcome !== "knowledge_page_version") throw new Error("Expected a page version.");
    return read.version;
  });
  return versions.sort((left, right) => left.version - right.version);
}

function publicSections(sections: readonly KnowledgePageSection[]) {
  return sections.map(({ heading, content, sourceSessionIds }) => ({ heading, content, sourceSessionIds }));
}

function stateOf(store: WorkIntelligenceStore, machines: Machines) {
  const page = pageOf(store, machines.projectRoot);
  const history = historyOf(store, machines.pageId);
  return {
    version: page.version,
    sections: publicSections(page.sections),
    updateRequestedAt: page.updateRequestedAt,
    history: history.map((entry) => ({
      version: entry.version,
      createdAt: entry.createdAt,
      sections: publicSections(entry.sections),
    })),
  };
}

function expectConsistent(store: WorkIntelligenceStore, machines: Machines): void {
  const page = pageOf(store, machines.projectRoot);
  const history = historyOf(store, machines.pageId);
  const top = history.at(-1);
  expect(page.version).toBe(top?.version);
  expect(publicSections(page.sections)).toEqual(publicSections(top?.sections ?? []));
  expect(top?.sections.map((section) => section.content)).toEqual(["B body"]);
}

const cases = [
  ["B into A", true, "B", "A"],
  ["A into B", true, "A", "B"],
  ["B into A without A's later update request", false, "B", "A"],
  ["A into B without A's later update request", false, "A", "B"],
] as const;

describe("knowledge page body and maintenance state across machines", () => {
  it.each(cases)(
    "keeps the body, history and request consistent for %s, from every entry point",
    (_, later, from, into) => {
      const machines = createMachines(later);
      const source = from === "A" ? machines.exportA : machines.exportB;
      const destinationExport = into === "A" ? machines.exportA : machines.exportB;
      const outcomes = reads.map(([entry, read]) => {
        const destination = cloneMachine(destinationExport, machines.projectId);
        const preview = destination.previewProjectDataImport(read(source, machines.root));
        expect(total(preview.conflicts), `${entry} preview conflicts`).toBe(0);
        destination.importProjectData(read(source, machines.root));
        expectConsistent(destination, machines);
        const state = stateOf(destination, machines);
        expect(state.history.map((entry) => entry.sections[0]?.content)).toEqual(["common body", "A body", "B body"]);
        expect(state.updateRequestedAt, entry).toBe(
          machines.requestedAt ?? pageOf(machines.machineA, machines.projectRoot).updateRequestedAt,
        );

        const replay = destination.previewProjectDataImport(read(source, machines.root));
        expect(total(replay.additions), `${entry} replay additions`).toBe(0);
        expect(total(replay.updates), `${entry} replay updates`).toBe(0);
        expect(replay.conflictDetails, entry).toEqual([]);
        expect(total(replay.conflicts), `${entry} replay conflicts`).toBe(0);
        expect(replay.writesData, `${entry} replay writes`).toBe(false);
        const resent = destination.importProjectData(read(source, machines.root));
        expect(total(resent.additions)).toBe(0);
        expect(total(resent.updates)).toBe(0);
        expect(total(resent.conflicts)).toBe(0);
        expect(resent.changed).toBe(false);
        expect(stateOf(destination, machines)).toEqual(state);
        return state;
      });
      expect(outcomes[1]).toEqual(outcomes[0]);
    },
  );

  it("converges both machines to the same page after a two-way sync", () => {
    const machines = createMachines(true);
    const intoA = cloneMachine(machines.exportA, machines.projectId);
    const intoB = cloneMachine(machines.exportB, machines.projectId);
    intoA.importProjectData({ bundle: machines.exportB, strategy: "newer-wins" });
    intoB.importProjectData({ bundle: machines.exportA, strategy: "newer-wins" });
    expect(stateOf(intoA, machines)).toEqual(stateOf(intoB, machines));
    const settled = intoB.previewProjectDataImport({
      bundle: exportOf(intoA, machines.projectId),
      strategy: "newer-wins",
    });
    expect(total(settled.conflicts) + total(settled.additions) + total(settled.updates)).toBe(0);
  });

  it("reports a real content conflict on the same version id and keeps the local row", () => {
    const machines = createMachines(false);
    const destination = cloneMachine(machines.exportA, machines.projectId);
    const edited = structuredClone(machines.exportA);
    const version = edited.tables.knowledge_page_versions.find((entry) => entry.sections_json !== undefined);
    if (!version) throw new Error("Expected a version row.");
    version.sections_json = JSON.stringify([{ heading: "Hive notes", content: "tampered", sourceSessionIds: [] }]);
    for (const [entry, read] of reads) {
      const preview: ProjectDataImportPreview = destination.previewProjectDataImport(read(edited, machines.root));
      expect(preview.conflicts.knowledge_page_versions, entry).toBe(1);
    }
    const before = stateOf(destination, machines);
    destination.importProjectData({ bundle: edited, strategy: "newer-wins" });
    expect(stateOf(destination, machines)).toEqual(before);
  });

  it("lets the id decide between two versions of one created_at, alike in both directions", () => {
    const machines = createMachines(false);
    const secondOf = ({ tables }: ProjectDataExport) =>
      tables.knowledge_page_versions.find((entry) => entry.version === 2)!;
    const sameTime = structuredClone(machines.exportB);
    secondOf(sameTime).created_at = secondOf(machines.exportA).created_at!;
    const aWins = String(secondOf(machines.exportA).id) > String(secondOf(sameTime).id);
    for (const [entry, read] of reads) {
      for (const [base, file] of [
        [machines.exportA, sameTime],
        [sameTime, machines.exportA],
      ] as const) {
        const destination = cloneMachine(base, machines.projectId);
        expect(destination.importProjectData(read(file, machines.root)).conflictDetails, entry).toEqual([]);
        const page = pageOf(destination, machines.projectRoot);
        expect([page.version, page.sections[0]?.content], entry).toEqual([3, aWins ? "A body" : "B body"]);
        const ids = [secondOf(machines.exportA).id, secondOf(sameTime).id];
        const kept = historyOf(destination, machines.pageId).slice(1);
        expect(
          kept.map(({ id }) => id),
          entry,
        ).toEqual(aWins ? ids.reverse() : ids);
        const before = stateOf(destination, machines);
        expect(destination.importProjectData(read(file, machines.root)).changed, entry).toBe(false);
        expect(stateOf(destination, machines), entry).toEqual(before);
      }
    }
  });

  it("keeps merge mode add-only: the newer body is reported, not applied", () => {
    const machines = createMachines(true);
    const destination = cloneMachine(machines.exportA, machines.projectId);
    const preview = destination.previewProjectDataImport({ bundle: machines.exportB });
    expect(preview.conflicts.knowledge_pages).toBe(1);
    const before = stateOf(destination, machines);
    destination.importProjectData({ bundle: machines.exportB });
    expect(stateOf(destination, machines)).toEqual(before);
  });
});

describe("page version planner columns", () => {
  it("keeps created_at for the version order and the identity of a version in memory", () => {
    const columns = plannerColumns("knowledge_page_versions");
    for (const column of ["id", "page_id", "version", "created_at", "idempotency_key"]) {
      expect(columns.has(column), column).toBe(true);
    }
    expect(columns.has("sections_json")).toBe(false);
  });
});
