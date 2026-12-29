import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pathExact, pathKey } from "../../packages/core/src/path-key.js";
import { normalizePath } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { fileKeyTruth } from "../helpers/file-key-truth.js";

const ROUNDS = 60_000;
const ATOMS = ["/", "/", "\\", "//", "./", ".", "a", "B", " ", "#L1", ":12", ".ts"];
/** Both compositions, and letters whose lower case is longer, is none, or depends on what follows. */
const LETTERS = ["\u00e9", "\u00c9", "e\u0301", "E\u0301", "J\u030c", "\u0130", "i\u0307", "\u00df", "SS"];
LETTERS.push("\u03a3", "\u03c3", "\u03c2", "\uac00", "\u1100\u1161", "\ud800", "\u6587");
const PROJECTS = [
  { name: "Caf\u00e9 App", rootPath: "/srv/\u0130\u00c9tude//Caf\u00e9/" },
  { name: "ma\u0301s/\u03a3", rootPath: "C:\\Work\\e\u0301" },
];
function* texts(): Generator<string> {
  let seed = 20_270_101;
  const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const pool = [...ATOMS, ...LETTERS];
  for (let round = 0; round < ROUNDS; round += 1) {
    yield Array.from({ length: 1 + next(9) }, () => pool[next(pool.length)]).join("");
  }
}

describe("the key of a path", () => {
  it("is the same from the text and from the key the path index holds, and what cutting whole segments gives", () => {
    let compared = 0;
    for (const { name, rootPath } of PROJECTS) {
      const key = (path: string) => normalizePath(path, [{ name, rootPath }]);
      for (const under of ["", `${rootPath}/`, `${name}/`]) {
        for (const text of texts()) {
          const raw = under + text;
          const truth = fileKeyTruth(raw, { name, root: rootPath });
          if (key(raw) !== truth) expect({ raw, key: key(raw) }).toEqual({ raw, key: truth });
          // Trimming does not commute with cutting a first `./` or a last `/`: a path that begins or ends in a blank
          // once those are cut has another key when it is read again. No tool writes such a path.
          const exact = pathExact(raw) ?? "";
          if (exact !== exact.trim()) continue;
          if (key(pathKey(exact)) !== truth) expect({ raw, key: key(pathKey(exact)) }).toEqual({ raw, key: truth });
          compared += 1;
        }
      }
    }
    expect(compared).toBeGreaterThan(4 * ROUNDS);
  });

  it("is one for the relative, the absolute and the name's spelling in either composition and case", () => {
    let compared = 0;
    for (const { name, rootPath } of PROJECTS) {
      const contexts = [{ name, rootPath }];
      for (const text of texts()) {
        const file = pathExact(text.trim());
        const key = normalizePath(text, contexts);
        // An absolute path has no relative spelling, and a text left with nothing names no file.
        if (!file || file.startsWith("/") || key === "" || file !== file.trim()) continue;
        for (const prefix of [`${rootPath}/`, `${rootPath}//`, `${name}/`, `./${name}\\`]) {
          for (const form of ["NFC", "NFD"] as const) {
            const spelled = prefix.normalize(form) + file;
            for (const raw of [spelled, spelled.toLowerCase()]) {
              const other = normalizePath(raw, contexts);
              if (other !== key) expect({ raw, key: other }).toEqual({ raw, key });
            }
          }
        }
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(ROUNDS / 2);
  });

  it("cuts by whole segments, and leaves the name of the project alone as a folder", () => {
    const contexts = [{ name: "app", rootPath: "/work/app" }];
    expect(normalizePath("/work/app", contexts)).toBe("");
    expect(normalizePath("app", contexts)).toBe("app");
    expect(normalizePath("app/", contexts)).toBe("app");
    expect(normalizePath("/work/apples/a.ts", contexts)).toBe("/work/apples/a.ts");
    expect(normalizePath("apples/a.ts", contexts)).toBe("apples/a.ts");
    expect(normalizePath("/a.ts", [{ name: "", rootPath: "/" }])).toBe("/a.ts");
  });

  it("has no dot segment, also one that cutting the line suffix bares", () => {
    expect(normalizePath("a/.:12")).toBe("a");
    expect(normalizePath("./a/./b.ts:3")).toBe("a/b.ts");
    expect(normalizePath(".:12")).toBe("");
  });

  it("finds one file under a spelling with a dot segment, whichever side wrote it", () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-dot-segment-"));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    try {
      store.updateProject(store.addProject("Apiary", root).id, { status: "tracked" });
      ["src/auth/login.ts", "src/./hive/comb.ts"].forEach((path, index) => {
        store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `dot-${index}`,
          title: path,
          summary: "Routine maintenance.",
          workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
          changedFiles: [path],
          verification: { status: "passed" },
        });
      });
      const spellings = ["src/./auth/login.ts", "src/hive/comb.ts"];
      expect(store.getFileHistory({ projectRoot: root, paths: spellings })).toMatchObject({
        completeness: { state: "complete" },
        files: spellings.map(() => ({ totals: { sessions: 1 } })),
      });
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
