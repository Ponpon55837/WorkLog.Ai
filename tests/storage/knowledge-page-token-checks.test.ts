import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageContext, ProjectDataExport } from "../../packages/core/src/index.js";
import { markKnowledgePageCheckedInputSchema, saveKnowledgePageInputSchema } from "../../packages/schema/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SLUG = "architecture";
const SECTION = { heading: "Hive", content: "Excluders go first." };
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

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

const databaseOf = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

function setup() {
  const root = makeTemporaryDirectory("wi-page-token-");
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  const store = newStore();
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  let counter = 0;
  const finalize = () => {
    vi.advanceTimersByTime(60_000);
    counter += 1;
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${counter}`,
      title: `Session ${counter}`,
      summary: `Summary ${counter}.`,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    vi.advanceTimersByTime(1);
    return result.session.id;
  };
  return { ...page(store, projectRoot), store, projectRoot, projectId, finalize };
}

/** The page calls of one store, on one project's page. */
function page(store: WorkIntelligenceStore, projectRoot: string) {
  const read = (slug = SLUG) => {
    const result = store.getKnowledgePageContext({ projectRoot, slug });
    if (result.outcome !== "knowledge_page_context") throw new Error("Expected a page context.");
    return result as KnowledgePageContext;
  };
  const token = () => read().reviewToken;
  const newIds = () => read().sessions.flatMap((session) => (session.reasons?.includes("new") ? [session.id] : []));
  const save = (key: string, source: string, reviewToken: string) =>
    store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key,
      reviewToken,
      sections: [{ ...SECTION, sourceSessionIds: [source] }],
    });
  const addSection = (key: string, source: string, reviewToken: string, heading = "Smoke", through?: string) =>
    store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key,
      reviewToken,
      upsertSections: [{ heading, content: "Smoke lightly.", sourceSessionIds: [source] }],
      ...(through ? { checkedThroughSessionId: through } : {}),
    });
  const mark = (reviewToken: string, throughSessionId?: string) =>
    store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      reviewToken,
      ...(throughSessionId ? { throughSessionId } : {}),
    });
  const write = (source: string) => {
    store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    const saved = save("first", source, token());
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected a saved page.");
    return saved.page.id;
  };
  const stored = () =>
    databaseOf(store)
      .prepare(
        `SELECT version, covered_through_completed_at AS at, covered_through_session_id AS id,
                checked_through_session_id AS label, reviewed_through_revision AS revision
         FROM knowledge_pages WHERE slug = ?`,
      )
      .get(SLUG);
  return { read, token, newIds, save, addSection, mark, write, stored };
}

const decode = (token: string) =>
  JSON.parse(Buffer.from(token.slice("kpr3.".length), "base64url").toString("utf8")) as Record<string, unknown>;
const encode = (payload: Record<string, unknown>) =>
  `kpr3.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;

describe("what a Knowledge page's reviewToken vouches for", () => {
  it("does not let a check pass the last Session the read returned", () => {
    const { finalize, write, token, newIds, mark, stored } = setup();
    write(finalize());
    const later = Array.from({ length: 61 }, () => finalize());
    const read = token();
    const listed = newIds();
    expect(listed.length).toBeLessThan(61);
    const before = stored();

    expect(mark(read, later.at(-1))).toMatchObject({ outcome: "invalid_cursor", fix: expect.any(String) });
    expect(stored()).toEqual(before);
    expect(mark(read, listed.at(-1))).toMatchObject({ outcome: "knowledge_page_checked" });
    expect(stored()).toMatchObject({ id: listed.at(-1) });
  });

  it("does not let a section update say it checked past the last Session the read returned (#698)", () => {
    const { finalize, write, token, newIds, addSection, stored } = setup();
    const source = finalize();
    write(source);
    const later = Array.from({ length: 61 }, () => finalize());
    const read = token();
    const listed = newIds();
    const before = stored();
    const update = (through: string) => addSection(`through-${through}`, source, read, "Smoke", through);

    expect(update(later.at(-1)!)).toMatchObject({ outcome: "invalid_cursor", code: "past_read" });
    expect(stored()).toEqual(before);
    expect(update(listed.at(-1)!)).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(stored()).toMatchObject({ version: 2, id: listed.at(-1) });
  });

  it("refuses a check or a save made from another question", () => {
    const { store, projectRoot, finalize, write, token, save, mark, stored } = setup();
    const source = finalize();
    write(source);
    const later = finalize();
    const read = token();
    store.requestKnowledgePageUpdate(
      { projectRoot, slug: SLUG, title: "Hive", question: "Where do the frames go?" },
      "web",
    );
    const before = stored();

    const refusal = { outcome: "invalid_review_token", reason: expect.stringContaining("question changed") };
    expect(mark(read, later)).toMatchObject(refusal);
    expect(save("second", source, read)).toMatchObject(refusal);
    expect(stored()).toEqual(before);
  });

  it("refuses a check after the content was replaced at the same version number", () => {
    const { store, finalize, write, token, mark, stored } = setup();
    write(finalize());
    const later = finalize();
    const read = token();
    // What an import does when it takes the other copy of the page: another version row under the same number.
    databaseOf(store).exec("UPDATE knowledge_page_versions SET id = 'another-copy'");
    const before = stored();

    expect(mark(read, later)).toMatchObject({
      outcome: "invalid_review_token",
      reason: expect.stringContaining("content changed"),
    });
    expect(stored()).toEqual(before);
  });

  it("has the Agent read again after its own section update, which returns no token", () => {
    const { finalize, write, token, addSection, mark, stored } = setup();
    const source = finalize();
    write(source);
    const later = finalize();
    const read = token();

    const updated = addSection("smoke", source, read);
    if (updated.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${updated.outcome}`);
    expect(mark(read, later)).toMatchObject({ outcome: "invalid_review_token" });
    expect(updated).not.toHaveProperty("reviewToken");
    expect(mark(token(), later)).toMatchObject({ outcome: "knowledge_page_checked" });
    expect(stored()).toMatchObject({ id: later });
  });

  it("accepts an older position without an id and no other position without one", () => {
    const { store, finalize, write, token, addSection, mark, stored } = setup();
    const source = finalize();
    const pageId = write(source);
    vi.advanceTimersByTime(60_000);
    store.updateKnowledgePage({ pageId, sections: [{ ...SECTION, sourceSessionIds: [source] }] });
    const afterEdit = token();
    expect(decode(afterEdit)).not.toHaveProperty("id");
    const later = finalize();
    expect(mark(token(), later)).toMatchObject({ outcome: "knowledge_page_checked" });
    const current = token();
    const payload = decode(current);
    const { id: _id, ...withoutId } = payload;
    const before = stored();

    const forged = [
      { ...withoutId },
      { ...withoutId, at: "2031-01-01T00:00:00.000Z" },
      { ...payload, id: `${String(payload.id)}-forged` },
    ];
    for (const [index, value] of forged.entries()) {
      expect(addSection(`forged-${index}`, source, encode(value))).toMatchObject({ outcome: "invalid_review_token" });
    }
    expect(stored()).toEqual(before);
    expect(addSection("older", source, afterEdit)).toMatchObject({ outcome: "knowledge_page_saved" });
  });

  it.each([
    ["the longest id carried as it is", 48],
    ["an id longer than the input check takes back", 536],
  ])("issues only tokens its input check accepts: %s", (_name, length) => {
    const source = setup();
    const { projectRoot, projectId } = source;
    const sessionId = source.finalize();
    const pageId = source.write(sessionId);
    const bundle = JSON.stringify(source.store.exportProjectData({ projectIds: [projectId] }));
    const versionId = (
      databaseOf(source.store).prepare("SELECT id FROM knowledge_page_versions").get() as {
        id: string;
      }
    ).id;
    const long = (prefix: string) => prefix.padEnd(length, "x");
    const renamed = bundle
      .replaceAll(sessionId, long("session-"))
      .replaceAll(pageId, long("page-"))
      .replaceAll(versionId, long("version-"));

    const target = newStore();
    target.importProjectData({ bundle: JSON.parse(renamed) as ProjectDataExport });
    target.updateProject(projectId, { status: "tracked" });
    const here = page(target, projectRoot);
    const issued = (reviewToken: string) => {
      const input = { projectRoot, slug: SLUG, reviewToken };
      expect(markKnowledgePageCheckedInputSchema.safeParse(input).error).toBeUndefined();
      const save = { ...input, idempotencyKey: "k", sections: [{ ...SECTION, sourceSessionIds: [sessionId] }] };
      expect(saveKnowledgePageInputSchema.safeParse(save).error).toBeUndefined();
      return reviewToken;
    };

    // Each token is taken back by the service too: a digest still resolves to its Session, page and version.
    const updated = here.addSection("smoke", long("session-"), issued(here.token()));
    if (updated.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${updated.outcome}`);
    expect(here.mark(issued(here.token()))).toMatchObject({ outcome: "knowledge_page_checked" });
    target.requestKnowledgePageUpdate({ projectRoot, slug: "pitfalls" });
    issued(here.read("pitfalls").reviewToken);
    expect(here.save("whole", long("session-"), issued(here.token()))).toMatchObject({
      outcome: "knowledge_page_saved",
    });
  });
});
