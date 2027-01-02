/*
 * Path identity on a small file of its own: case, separators, and the two names of a rename. Sessions are written by
 * the public finalize call; one stored list is then rewritten with a backslash, as a file written by another path
 * (an import, an older build) can hold it. Every stored (Session, file) pair is walked both ways, and each listed
 * spelling is asked for against the same unbudgeted truth as the scale questions. Differences are reported, not fixed.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeAnswer } from "./path-judge.mjs";
import { readPathModel } from "./path-truth.mjs";

const RECORDS = [
  { key: "upper", changedFiles: ["src/Case/File.ts"] },
  { key: "lower", changedFiles: ["src/case/file.ts"] },
  { key: "slash", changedFiles: ["src/win/dir.ts"] },
  { key: "input-backslash", changedFiles: ["src\\win\\dir.ts"] },
  { key: "stored-backslash", changedFiles: ["src/win/dir.ts"], rewrite: ["src\\win\\dir.ts"] },
  { key: "before-rename", changedFiles: ["src/old-name.ts"] },
  {
    key: "rename",
    changedFiles: ["src/new-name.ts"],
    changedFileChanges: [{ status: "renamed", path: "src/new-name.ts", previousPath: "src/old-name.ts" }],
  },
  { key: "after-rename", changedFiles: ["src/new-name.ts"] },
];

/** `[name, from, to]`: a Session by its record key, a file by its spelling. */
const QUESTIONS = [
  ["case: upper Session to the lower spelling", "upper", "src/case/file.ts"],
  ["case: the two spellings", "src/Case/File.ts", "src/case/file.ts"],
  ["case: a spelling nobody stored", "upper", "SRC/CASE/FILE.TS"],
  ["separator: slash Session to the stored backslash spelling", "slash", "src\\win\\dir.ts"],
  ["separator: the two stored spellings", "src/win/dir.ts", "src\\win\\dir.ts"],
  ["separator: a backslash spelling nobody stored", "upper", "src\\Case\\File.ts"],
  ["rename: old name to new name", "src/old-name.ts", "src/new-name.ts"],
  ["rename: the Session before to the new name", "before-rename", "src/new-name.ts"],
  ["rename: the Session after to the old name", "after-rename", "src/old-name.ts"],
  ["rename: before and after", "before-rename", "after-rename"],
];

/**
 * @param {new (databasePath: string) => any} Store the built store, or the source one in a test
 * @param {(store: any) => void} settle brings the path index up to date, as the sweep of a running process does
 */
export function identityReport(Store, settle) {
  const directory = mkdtempSync(join(tmpdir(), "path-identity-"));
  const root = join(directory, "project");
  mkdirSync(root);
  const store = new Store(join(directory, "identity.sqlite"));
  try {
    const projectId = store.addProject("Synthetic identity project", root).id;
    store.updateProject(projectId, { status: "tracked" });
    const sessionIds = new Map();
    for (const [index, { key, rewrite, ...input }] of RECORDS.entries()) {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: `Synthetic ${key}`,
        summary: "Synthetic.",
        completedAt: `2026-02-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        ...input,
      });
      if (result.outcome !== "finalized") throw new Error(`Could not record ${key}: ${result.outcome}`);
      sessionIds.set(key, result.session.id);
      if (rewrite)
        store.databaseHandle
          .prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?")
          .run(JSON.stringify(rewrite), result.session.id);
    }
    settle(store);
    const model = readPathModel(store.databaseHandle);
    const inconsistencies = [];
    let edgesChecked = 0;
    for (const session of model.sessions.values()) {
      for (const file of session.files) {
        const ends = [`session:${session.id}`, `file:${projectId}:${file}`];
        const [out, back] = [ends, [...ends].reverse()].map(([from, to]) => {
          const answer = store.getGraphPath({ projectId, from, to });
          if (answer.outcome !== "graph_path") return answer.outcome;
          return JSON.stringify(
            answer.steps.map((/** @type {import("@work-intelligence/core").GraphPathStep} */ { edge }) => ({
              id: edge.id,
              from: edge.from,
              to: edge.to,
              kind: edge.kind,
            })),
          );
        });
        edgesChecked += 1;
        const expected = JSON.stringify([
          { id: `changed-file:${session.id}:${file}`, from: ends[0], to: ends[1], kind: "changed_file" },
        ]);
        if (out !== expected || back !== expected)
          inconsistencies.push({ file, sessionToFile: out, fileToSession: back });
      }
    }
    const node = (/** @type {string} */ name) =>
      sessionIds.has(name) ? `session:${sessionIds.get(name)}` : `file:${projectId}:${name}`;
    const questions = QUESTIONS.map(([name, from, to]) => {
      const [out, back] = [
        [from, to],
        [to, from],
      ].map(([a, b]) => {
        const query = { projectId, from: node(a), to: node(b) };
        return judgeAnswer(model, query, store.getGraphPath(query));
      });
      if (out.found !== back.found || out.steps !== back.steps)
        inconsistencies.push({ question: name, forward: out.steps, backward: back.steps });
      return {
        name,
        found: out.found,
        steps: out.steps,
        truth: out.truth,
        complete: out.complete,
        wrongComplete: out.wrongComplete,
      };
    });
    return {
      storedPaths: Object.fromEntries([...sessionIds].map(([key, id]) => [key, model.sessions.get(id)?.files])),
      edgesChecked,
      inconsistencies,
      questions,
    };
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
