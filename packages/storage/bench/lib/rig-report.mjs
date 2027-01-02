const MIB = 1024 * 1024;
const COLUMNS = ["count", "median", "p95", "p99", "max"];

const ms = (value) => (value === undefined ? "–" : value.toFixed(value < 10 ? 2 : 1));
const mib = (bytes) => (bytes / MIB).toFixed(1);
const row = (cells) => `| ${cells.join(" | ")} |`;
const table = (head, rows) => [
  row(head),
  row(head.map((_, index) => (index === 0 ? "---" : "---:"))),
  ...rows.map(row),
];
const samples = (described) => COLUMNS.map((name) => (name === "count" ? described.count : ms(described[name])));
const section = (title, lines) => ["", `## ${title}`, "", ...lines];

function questionRows({ part, questions }) {
  return questions.map(({ name, found, expected, times }) => [
    `${part}: ${name}`,
    found === expected ? found : `${found}, expected ${expected}`,
    ...samples(times),
  ]);
}

function loadRows(load) {
  return Object.entries(load).flatMap(([kind, summary]) =>
    ["wait", "queue", "processing"].map((name) => [`${kind}: ${name}`, ...samples(summary[name])]),
  );
}

function countRows(load) {
  const names = ["planned", "unsent", "unknown", "succeeded", "failed", "unknownDone", "retried", "delayed"];
  return Object.entries(load).map(([kind, summary]) => [
    kind,
    ...names.map((name) => summary[name]),
    summary.balanced ? "yes" : "NO",
  ]);
}

const PARTS = {
  environment: ({ environment }) =>
    section(
      "Environment",
      table(
        ["what", "value"],
        Object.entries(environment).map(([name, value]) => [name, value]),
      ),
    ),
  stages: ({ stages }) =>
    section(
      "Stages",
      table(
        ["stage", "seconds"],
        stages.map(({ name, ms: took }) => [name, (took / 1000).toFixed(1)]),
      ),
    ),
  peaks: ({ peaks }) =>
    section(
      "Peaks, one sample a second",
      table(
        ["what", "MiB", "at (s)", "stage"],
        Object.entries(peaks).map(([name, { bytes, atMs, stage }]) => [
          name,
          mib(bytes),
          (atMs / 1000).toFixed(0),
          stage,
        ]),
      ),
    ),
  rows: ({ rows }) => section("Rows", table(["table", "rows"], Object.entries(rows))),
  first: ({ first }) =>
    section(
      "First operation of a new process (ms)",
      table(
        ["part", ...COLUMNS],
        Object.entries(first).map(([name, described]) => [name, ...samples(described)]),
      ),
    ),
  answered: ({ answered }) =>
    section("Questions (ms)", table(["question", "found", ...COLUMNS], answered.flatMap(questionRows))),
  load: ({ load }) => [
    ...section("Load on a fixed schedule (ms)", table(["operation", ...COLUMNS], loadRows(load))),
    "",
    ...table(
      [
        "operation",
        "planned",
        "unsent",
        "unknown",
        "succeeded",
        "failed",
        "unknown, done",
        "retried",
        "delayed",
        "balanced",
      ],
      countRows(load),
    ),
  ],
  found: ({ found }) =>
    section(
      "Saved until found by another process (ms: the commit from the send, the rest from the commit)",
      table(
        ["part", ...COLUMNS],
        Object.entries(found).map(([name, described]) => [name, ...samples(described)]),
      ),
    ),
};

/**
 * One page about a run; a part the run did not reach is left out.
 * @param {Record<string, any>} report
 */
export function summaryOf(report) {
  const { tier, sessions, stopped, problems } = report;
  const verdict = stopped
    ? `STOPPED at tier ${stopped.tier}, stage "${stopped.stage}": ${mib(stopped.free)} MiB of ${stopped.resource} free, ${mib(stopped.needed)} MiB needed.`
    : `Ran to the end. Problems: ${problems.length}.`;
  const parts = Object.entries(PARTS).flatMap(([name, lines]) => (report[name] ? lines(report) : []));
  return [
    `# Scale rig, tier ${tier} (${sessions} Sessions)`,
    "",
    verdict,
    ...problems.map((text) => `- ${text}`),
    ...parts,
    "",
  ].join("\n");
}
