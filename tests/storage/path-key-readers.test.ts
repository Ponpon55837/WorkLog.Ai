// One file under every spelling of it (#659): whichever way a Session, a rule and a question write it, every reader
// names the same Session and the same rule.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { fileKeyTruth } from "../helpers/file-key-truth.js";
import { openedKnowledge } from "../helpers/opened-knowledge.js";
import { closeStore, openStore, type Opened } from "../helpers/session-paths-world.js";

const COMPOSED = "Caf\u00e9 N\u00famero";
const DECOMPOSED = COMPOSED.normalize("NFD");
const FILE = "src/\u00c9tude/r\u00e9sum\u00e9.ts";

/** Every way a caller writes `FILE` relative to the root: composition, case and separators. */
const RELATIVE: Readonly<Record<string, string>> = {
  composed: FILE,
  decomposed: FILE.normalize("NFD"),
  capitals: FILE.toUpperCase(),
  "doubled slash": FILE.replace("/", "//"),
  "leading ./": `././${FILE}`,
  backslash: `.\\${FILE.replaceAll("/", "\\")}`,
};

/** The same with a line, or below the root or the project's name in either composition. */
function prefixed(name: string, root: string): Record<string, string> {
  const other = (text: string) => text.normalize(text === text.normalize("NFC") ? "NFD" : "NFC");
  return {
    line: `${FILE}:12:3`,
    absolute: `${root}/${FILE}`,
    "absolute, the other composition": `${other(root)}//${FILE}`,
    "below the name": `${name}/${FILE}`,
    "below the name, the other composition in capitals": `${other(name)}/${FILE}`.toUpperCase(),
  };
}

const opened: Opened[] = [];
// Every rule is made before the Sessions, which complete in 2031.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) }));
afterEach(() => {
  opened.splice(0).forEach(closeStore);
  vi.useRealTimers();
});

function world(name: string, folder: string) {
  const o = openStore();
  opened.push(o);
  const { store, db, directory } = o;
  const root = join(directory, folder);
  mkdirSync(root);
  store.updateProject(store.addProject(name, root).id, { status: "tracked" });
  let serial = 0;
  const session = (file: string) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${(serial += 1)}`,
      title: `Session ${serial}`,
      summary: "Synthetic.",
      changedFiles: [FILE],
      completedAt: new Date(Date.UTC(2031, 0, 1, 0, serial)).toISOString(),
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    // As an import may hold it: a write takes the root off, and refuses the root in its other composition.
    db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(JSON.stringify([file]), saved.session.id);
    return saved.session.id;
  };
  const rule = (appliesTo: string) => {
    const saved = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `r${(serial += 1)}`,
        kind: "gotcha",
        title: `Rule ${serial}`,
        body: "Synthetic.",
        appliesTo: [FILE],
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
    // As an import may hold it: a write takes no absolute path.
    db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(
      JSON.stringify([appliesTo]),
      saved.knowledge.id,
    );
    return saved.knowledge.id;
  };
  return { ...o, root, session, rule };
}

/** What each reader that is asked about a path names: its Sessions, its rules and its row of the hotspots. */
function told({ store, root }: ReturnType<typeof world>, path: string) {
  const history = store.getFileHistory({ projectRoot: root, paths: [path] });
  const context = store.getContext(root, { paths: [path] });
  const recalled = store.recall({ projectRoot: root, paths: [path], limit: 20 });
  if (history.outcome !== "file_history" || context.outcome !== "context" || recalled.outcome !== "recall")
    throw new Error("Expected answers.");
  const ids = (items: ReadonlyArray<{ id?: string }> = []) => items.map(({ id }) => id).sort();
  const hits = (type: string) => ids(recalled.hits.filter((hit) => hit.type === type));
  return {
    history: [ids(history.files[0]!.recent.items), ids(history.knowledge)],
    context: [ids(context.relevant?.sessions), ids(context.relevant?.knowledge)],
    recall: [hits("session"), hits("knowledge")],
    hotspots: context.relevant?.hotspots?.map(({ totalSessions }) => totalSessions),
  };
}

const written = (text: string) => (text === text.normalize("NFC") ? "composed" : "decomposed");

describe("a file by any spelling", () => {
  // Four projects by eleven spellings of a Session's file. The rule and the second Session take other ones each time, and
  // every world is asked by all eleven.
  const projects = [COMPOSED, DECOMPOSED].flatMap((name) => [COMPOSED, DECOMPOSED].map((folder) => ({ name, folder })));
  const cases = projects.flatMap(({ name, folder }) =>
    [...Object.keys(RELATIVE), ...Object.keys(prefixed(name, folder))].map((spelling, at) => ({
      name,
      folder,
      at,
      title: `${spelling}, with a ${written(name)} name and a ${written(folder)} root`,
    })),
  );

  it.each(cases)("$title", ({ name, folder, at }) => {
    const w = world(name, folder);
    const all = [...Object.values(RELATIVE), ...Object.values(prefixed(name, w.root))];
    const relative = Object.values(RELATIVE);
    const indexed = at < relative.length;
    const rule = w.rule(all[(at + 4) % all.length]!);
    const first = w.session(all[at]!);
    const second = w.session(relative[(at + 2) % relative.length]!);
    buildProjections(w.store);

    const sessions = [first, second].sort();
    const both = [sessions, [rule]];
    // The path index holds a file as it was stored but for case and composition: stored with a line, or below a root or
    // a name, it is an entry of its own there, and a history tries the asked spelling as written first.
    const answer = { context: both, recall: both, ...(indexed ? { history: both, hotspots: [2] } : {}) };
    expect(all.map((path) => told(w, path))).toMatchObject(all.map(() => answer));

    // The readers that go from a record to its files.
    const listed = w.store.searchKnowledge({ possiblyStale: true });
    if (listed.outcome !== "knowledge") throw new Error(listed.outcome);
    expect(listed.items.map(({ id, possiblyStale }) => [id, possiblyStale?.sessionId])).toEqual([[rule, second]]);
    expect(openedKnowledge(w.store, w.root, rule).possiblyStale).toMatchObject({
      sessionId: second,
      sessionCount: 2,
    });
    expect(w.store.getRelatedWork(first).items.map(({ id }) => id)).toEqual([second]);
    // The graph draws each stored spelling as its own node.
    const graph = w.store.getGraph({});
    if (graph.outcome !== "graph") throw new Error(graph.outcome);
    const drawn = graph.nodes.filter(({ kind }) => kind === "file").map(({ label }) => label);
    expect(new Set(drawn.map((path) => fileKeyTruth(path, { name, root: w.root })))).toEqual(
      new Set([fileKeyTruth(FILE)]),
    );
  });
});
