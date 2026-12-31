// node docs/experiments/p20-record-refs/run-writes.mjs
// Rows written to record_refs by one ordinary write, under this rule and under the first round's ("a link belongs to
// its source Session"), whose driver is read from git. `rows` is what the driver wrote: it replaces all edges of every
// owner the write touched. `changed` is the least any writer must do: the two sides of the difference of the edge sets.
// Exit code: 0 measured, 2 the first round's commit is not in this clone.
import { execFileSync } from "node:child_process";
import console from "node:console";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";
import { drain } from "./check.mjs";
import { Driver } from "./reference-driver.mjs";
import { edgeKey } from "./truth.mjs";

const FIRST_ROUND = "831d6fb2af2adc19c270f779602ee082bd31c32a";
const S = (name, more = {}) => ({ op: "session", name, project: "alpha", ...more });
const link = (from, to, more = {}) => ({ op: "link", from, to, ...more });
const BASE = [
  { op: "project", project: "alpha" },
  S("a", { nextSteps: ["Close #571", "Read the notes"] }),
  S("b"),
  { op: "knowledge", name: "rule", project: "alpha", session: "a" },
];

/** [what is measured, facts before it, the measured write]. */
const WRITES = [
  ["finalize: two next steps, one with an issue", [], S("c", { day: 11, nextSteps: ["Close #8", "Read"] })],
  [
    "finalize that also continues b, applies one Knowledge, closes one item",
    [],
    S("c", { day: 11, nextSteps: ["Close #8", "Read"], continues: "b", applies: ["rule"], resolves: ["Close #571"] }),
  ],
  ["remove one link", [link("a", "b")], link("a", "b", { linked: false })],
  [
    "delete a Session: 2 items, 1 link each way, 1 Knowledge, 1 page section",
    [
      link("a", "b"),
      S("c"),
      link("c", "a"),
      { op: "page", page: "notes", project: "alpha", sections: [["Rules", ["a"]]] },
      { op: "void", session: "a" },
    ],
    { op: "deleteSession", session: "a" },
  ],
];

async function firstRoundDriver(directory) {
  const path = "docs/experiments/p20-record-refs/reference-driver.mjs";
  const source = execFileSync("git", ["show", `${FIRST_ROUND}:${path}`], {
    cwd: new URL(".", import.meta.url),
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const file = join(directory, "first-round-driver.mjs");
  writeFileSync(
    file,
    // The first round imported the second module from storage, where it was then.
    [
      ["./world.mjs", "./world.mjs"],
      [
        "../../../packages/storage/dist/outstanding-item-relevance.js",
        "../../../packages/core/dist/outstanding-item-relevance.js",
      ],
    ].reduce(
      (text, [from, to]) => text.replace(JSON.stringify(from), JSON.stringify(new URL(to, import.meta.url).href)),
      source,
    ),
  );
  return (await import(pathToFileURL(file).href)).Driver;
}

function measure(Rule, facts, write) {
  const driver = Rule.open();
  try {
    const apply = (fact) => {
      if (driver.writeFact(fact).outcome !== "done") throw new Error(`Refused: ${JSON.stringify(fact)}`);
      drain(driver);
    };
    for (const fact of [...BASE, ...facts]) apply(fact);
    driver.world.db.exec(`CREATE TEMP TABLE measured (kind TEXT);
      CREATE TEMP TRIGGER measured_insert AFTER INSERT ON record_refs BEGIN INSERT INTO measured VALUES ('i'); END;
      CREATE TEMP TRIGGER measured_delete AFTER DELETE ON record_refs BEGIN INSERT INTO measured VALUES ('d'); END;`);
    const edges = () => new Set(driver.snapshot().edges.map(edgeKey));
    const before = edges();
    apply(write);
    const after = edges();
    const count = (kind) => driver.world.db.prepare("SELECT COUNT(*) AS n FROM measured WHERE kind = ?").get(kind).n;
    return {
      rows: `+${count("i")} -${count("d")}`,
      changed: `+${[...after.difference(before)].length} -${[...before.difference(after)].length}`,
    };
  } finally {
    driver.close();
  }
}

const directory = mkdtempSync(join(tmpdir(), "p20-writes-"));
try {
  let FirstRound;
  try {
    FirstRound = await firstRoundDriver(directory);
  } catch (error) {
    console.log(`未涵蓋: ${error.message.split("\n")[0]}`);
    process.exitCode = 2;
  }
  if (FirstRound) {
    console.log("write | first round rows | first round changed | this rule rows | this rule changed");
    for (const [name, facts, write] of WRITES) {
      const [old, now] = [measure(FirstRound, facts, write), measure(Driver, facts, write)];
      console.log([name, old.rows, old.changed, now.rows, now.changed].join(" | "));
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
