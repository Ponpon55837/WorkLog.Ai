// after-move.mjs <root>: what names a storage file in a form `move-modules.mjs` leaves alone or should not have changed.
// Places come from the tree that was moved, so nothing here changes with the table. A rule that finds nothing is reported:
// the file it repairs was edited since, and a person looks.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const root = process.argv[2];
const source = join(root, "packages/storage/src");
const placeOf = new Map(
  readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .map((path) => [basename(path, ".ts"), path.replaceAll("\\", "/").slice(0, -".ts".length)]),
);
const placed = (path) => placeOf.get(basename(path)) ?? path;

/** Sorts the rows of the list that `start` opens; a row is one line, with its comment. */
const sorted = (start) => [
  new RegExp(`(${start}\\[\\n)((?:\\s*"[^"]+",.*\\n)+)`, "g"),
  (_, head, rows) =>
    head +
    rows
      .trimEnd()
      .split("\n")
      .sort((a, b) => (a.trim() < b.trim() ? -1 : 1))
      .join("\n") +
    "\n",
];

/** The build may be of a checkout with another layout, so `builtFile` takes a bare name. */
const byName = [
  /((?:importBuiltStorage|builtFile)\([\w.]+, |storageModule\(|\bload\()"[\w/-]+\/([\w-]+\.js)"/g,
  (_, call, name) => `${call}"${name}"`,
];

const RULES = {
  "docs/architecture.md": [[/^(\| `[^`]+` \| `)([\w/-]+)\.ts`/gm, (_, head, file) => `${head}${placed(file)}.ts\``]],
  "tests/storage/backup-identity.test.ts": [[/dist\("([\w/-]+)"\)/g, (_, file) => `dist("${placed(file)}")`]],
  "tests/storage/finalize-drawings.test.ts": [
    [/^( {2}")([\w/-]+)\.ts: (?=[A-Z]+":)/gm, (_, head, file) => `${head}${placed(file)}.ts: `],
  ],
  "tests/storage/page-anchors.test.ts": [
    [
      /"src", (?:"[\w-]+", )*"page-anchors\.ts"/g,
      () =>
        `"src", ${`${placed("page-anchors")}.ts`
          .split("/")
          .map((part) => `"${part}"`)
          .join(", ")}`,
    ],
  ],
  // This test compares bare names, and this one's text is a sample to index, not a path.
  "tests/storage/deletion-record.test.ts": [[/^( {6}")[\w/-]+\/([\w-]+\.ts",)$/gm, "$1$2"]],
  "tests/storage/search-columns.test.ts": [[/(packages\/storage\/src\/)[\w/-]+\/(search-text\.ts:12)/g, "$1$2"]],
  "tests/storage/query-contract-inventory.test.ts": [sorted("const SESSION_LINK_FILES = ")],
  "tests/storage/write-callers.test.ts": [sorted("const WRITES_BEGIN = ")],
  "tests/storage/row-versions.test.ts": [sorted("expect\\(writers\\)\\.toEqual\\(")],
  "packages/storage/bench/equivalence/child.mjs": [byName],
  "packages/storage/bench/read-paths.bench.mjs": [byName],
  "packages/storage/bench/upgrade-scale.bench.mjs": [byName],
};

/** Each script of this folder loads its build by itself, so the rule goes over the folder and also meets a new one. */
const BACKUPS = "tests/backup-identity";
const loadsByPath = "pathToFileURL(`${dist}/${file}`)";
for (const name of readdirSync(join(root, BACKUPS)).filter((file) => file.endsWith(".mjs"))) {
  const path = join(root, BACKUPS, name);
  const text = readFileSync(path, "utf8");
  if (!text.includes(loadsByPath)) continue;
  const last = [...text.matchAll(/^(?:import .*|\} )from "[^"]+";\n/gm)].at(-1);
  const at = last.index + last[0].length;
  const added = 'import { builtFile } from "../../packages/storage/bench/lib/built-storage.mjs";\n';
  const loads = text.slice(at).replaceAll(loadsByPath, "pathToFileURL(builtFile(dist, file))");
  writeFileSync(path, text.slice(0, at) + added + loads);
  console.log(`     ${BACKUPS}/${name}`);
}

let idle = 0;
for (const [file, rules] of Object.entries(RULES)) {
  const path = join(root, file);
  let text = readFileSync(path, "utf8");
  for (const [pattern, replacement] of rules) {
    const found = text.match(pattern)?.length ?? 0;
    text = text.replace(pattern, replacement);
    console.log(`${found ? "    " : "LOOK"} ${file}: ${found}`);
    idle += found === 0;
  }
  writeFileSync(path, text);
}

// A script that loads the build by a path of its own still names the old place.
const listed = execFileSync("git", ["-C", root, "ls-files", "packages/storage/bench", "scripts", "tests"], {
  encoding: "utf8",
});
for (const file of listed.split("\n").filter((name) => /\.(mjs|ts)$/.test(name))) {
  const text = readFileSync(join(root, file), "utf8");
  if (text.includes("built-storage.mjs")) continue;
  for (const [, path] of text.matchAll(/"([\w/-]+)\.js"/g))
    if (basename(path) !== "index" && placed(path) !== path) {
      console.log(`LOOK ${file}: loads "${path}.js", which is now ${placed(path)}`);
      idle += 1;
    }
}
process.exitCode = idle ? 1 : 0;
