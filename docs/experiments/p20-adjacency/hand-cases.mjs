// Small cases with answers written by hand from the readers' rules. Each is asked of the oracle, the reference model
// and the product: `node docs/experiments/p20-adjacency/hand-cases.mjs`.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PAGE_SIZES, walk } from "./check.mjs";
import { guarded } from "./guard.mjs";
import { ModelDriver } from "./model.mjs";
import { ProductDriver } from "./product-driver.mjs";
import { applyStep } from "./run.mjs";
import { truth } from "./truth.mjs";

const MARCH = { from: "2026-03-01", to: "2026-03-31" };
const day = (number, time = "12:00:00.000") => `2026-03-${String(number).padStart(2, "0")}T${time}Z`;
const project = (id) => ({ type: "addProject", id });
const session = (id, completed, more = {}) => ({
  type: "addSession",
  id,
  projectId: "p",
  completedAt: typeof completed === "number" ? day(completed) : completed,
  ...more,
});
const link = (from, relation, to) => ({ type: "link", from, to, relation });
const unlink = (from, to) => ({ type: "unlink", from, to });
const voided = (id, value = true) => ({ type: "void", id, voided: value });
const file = (links) => ({ type: "import", sessions: [], links });
const pause = (id) => ({ type: "project", id, status: "paused" });

const links = (node, ...items) => [{ reader: "links", node }, items];
const supplement = (node, ...items) => [{ reader: "supplement", node }, items];
const path = (node, ...items) => [{ reader: "path", node }, items];
const graph = (node, ...items) => [{ reader: "graph", node }, items];
const timeline = (node, ...items) => [{ reader: "timeline", node, range: MARCH }, items];
const inProject = (projectId, [query, items]) => [{ ...query, projectId }, items];
const within = (from, to, [query, items]) => [{ ...query, range: { from, to } }, items];

const CASES = [
  {
    name: "a voided neighbour is on the links page only (C is the control every reader lists)",
    steps: [
      project("p"),
      session("A", 1),
      session("B", 2),
      session("C", 3),
      link("A", "related", "B"),
      link("A", "related", "C"),
      voided("B"),
    ],
    expect: [
      links("A", "related B voided", "related C"),
      supplement("A", "related C"),
      path("A", "A>C"),
      graph("A", "A>C"),
      timeline("A", "A>C related"),
      // The voided Session's own page still lists its links; the other readers do not start from it.
      links("B", "related A"),
      supplement("B"),
      path("B"),
      graph("B"),
      timeline("B"),
    ],
  },
  {
    name: "one pair with two relations: B continues A and A is related to B (only a file can bring it)",
    steps: [
      project("p"),
      session("A", 1),
      session("B", 2),
      link("B", "continues", "A"),
      file([{ from: "A", to: "B", relation: "related" }]),
    ],
    expect: [
      links("A", "continued_by B", "related B"),
      links("B", "continues A", "related A"),
      supplement("A", "related B"),
      supplement("B", "parent A", "related A"),
      path("A", "B>A", "A>B"),
      graph("B", "B>A", "A>B"),
      timeline("A", "B>A continues", "A>B related"),
      timeline("B"),
    ],
  },
  {
    name: "links in both directions with one relation are two links",
    steps: [
      project("p"),
      session("A", 1),
      session("B", 2),
      link("A", "related", "B"),
      file([{ from: "B", to: "A", relation: "related" }]),
    ],
    expect: [
      links("A", "related B", "related B"),
      supplement("B", "related A", "related A"),
      path("A", "A>B", "B>A"),
      graph("A", "A>B", "B>A"),
      timeline("A", "A>B related", "B>A related"),
    ],
  },
  {
    name: "linking the other way round replaces the link",
    steps: [project("p"), session("A", 1), session("B", 2), link("A", "related", "B"), link("B", "continues", "A")],
    expect: [links("A", "continued_by B"), links("B", "continues A"), supplement("A"), supplement("B", "parent A")],
  },
  {
    name: "a Session cannot be linked to itself",
    steps: [project("p"), session("A", 1), link("A", "related", "A")],
    refused: ["link"],
    expect: [links("A"), supplement("A"), path("A"), graph("A"), timeline("A")],
  },
  {
    name: "a neighbour in a paused project is nowhere",
    steps: [
      project("p"),
      project("q"),
      session("A", 1),
      session("B", 2, { projectId: "q" }),
      session("C", 3),
      link("A", "continues", "B"),
      link("A", "continues", "C"),
      pause("q"),
    ],
    expect: [
      links("A", "continues C"),
      supplement("A", "parent C"),
      path("A", "A>C"),
      graph("A", "A>C"),
      timeline("A", "A>C continues"),
      // Its own project is not tracked, so no reader starts from B.
      links("B"),
      supplement("B"),
      path("B"),
      graph("B"),
      timeline("B"),
    ],
  },
  {
    name: "a link across projects: in every unscoped answer, in no scoped path, graph or timeline",
    steps: [
      project("p"),
      project("q"),
      session("A", 1),
      session("B", 2, { projectId: "q" }),
      link("A", "related", "B"),
    ],
    expect: [
      links("A", "related B"),
      supplement("A", "related B"),
      path("A", "A>B"),
      graph("A", "A>B"),
      timeline("A", "A>B related"),
      inProject("p", path("A")),
      inProject("p", graph("A")),
      inProject("p", timeline("A")),
      inProject("q", path("A")),
      inProject("q", graph("B")),
    ],
  },
  {
    name: "Sessions completed in one instant: the later arrival is the newer one",
    steps: [
      project("p"),
      session("Z", 5),
      session("M", 5),
      session("A", 5),
      link("Z", "related", "A"),
      link("M", "continues", "Z"),
    ],
    // Arrival is Z, M, A: the opposite of the order of the ids.
    expect: [timeline("Z", "Z>A related", "M>Z continues"), timeline("M"), timeline("A")],
  },
  {
    name: "links are in arrival order across relations, except that a supplement puts parents first",
    steps: [
      project("p"),
      session("A", 1),
      session("B", 2),
      session("C", 3),
      session("D", 4),
      link("A", "related", "B"),
      link("C", "continues", "A"),
      link("A", "continues", "D"),
    ],
    expect: [
      links("A", "related B", "continued_by C", "continues D"),
      supplement("A", "parent D", "related B"),
      path("A", "A>B", "C>A", "A>D"),
      graph("A", "A>B", "C>A", "A>D"),
      timeline("A", "A>B related", "C>A continues", "A>D continues"),
    ],
  },
  {
    name: "a link made again has its old place, whatever its relation is now",
    steps: [
      project("p"),
      session("A", 1),
      session("B", 2),
      session("C", 3),
      link("A", "related", "B"),
      link("A", "related", "C"),
      unlink("B", "A"),
      link("A", "continues", "B"),
    ],
    expect: [links("A", "continues B", "related C"), supplement("A", "parent B", "related C")],
  },
  {
    name: "the range takes a completion from its start and a start before its end",
    steps: [
      project("p"),
      session("A", 10),
      session("B", day(11, "00:00:00.000")),
      session("C", 12, { startedAt: day(10, "23:59:59.999") }),
      session("D", 12, { startedAt: day(11, "00:00:00.000") }),
      session("E", 9),
      link("A", "related", "B"),
      link("A", "related", "C"),
      link("A", "related", "D"),
      link("E", "related", "A"),
    ],
    expect: [
      within("2026-03-10", "2026-03-10", timeline("A", "A>C related")),
      within("2026-03-10", "2026-03-11", timeline("A", "A>B related", "A>C related", "A>D related")),
      within("2026-03-10", "2026-03-11", timeline("E")),
      within("2026-03-09", "2026-03-10", timeline("E", "E>A related")),
    ],
  },
  {
    name: "restoring, moving and deleting",
    steps: [
      project("p"),
      project("q"),
      session("A", 1),
      session("B", 2),
      session("C", 3),
      session("D", 4),
      link("A", "related", "B"),
      link("A", "related", "C"),
      link("A", "related", "D"),
      voided("B"),
      voided("B", false),
      { type: "move", id: "C", projectId: "q" },
      voided("D"),
      { type: "deleteSession", id: "D" },
    ],
    expect: [
      links("A", "related B", "related C"),
      inProject("p", path("A", "A>B")),
      inProject("p", graph("A", "A>B")),
      inProject("p", timeline("A", "A>B related")),
      links("D"),
    ],
  },
  {
    name: "a file read twice adds nothing, and does not bring back a deleted Session or its link",
    steps: [
      project("p"),
      session("A", 1),
      {
        type: "import",
        sessions: [
          { id: "B", projectId: "p", completedAt: day(2) },
          { id: "C", projectId: "p", completedAt: day(3) },
        ],
        links: [
          { from: "A", to: "B", relation: "related" },
          { from: "C", to: "A", relation: "continues" },
        ],
      },
      { type: "reimport" },
      voided("B"),
      { type: "deleteSession", id: "B" },
      { type: "reimport" },
    ],
    expect: [
      links("A", "continued_by C"),
      links("B"),
      supplement("C", "parent A"),
      path("A", "C>A"),
      graph("A", "C>A"),
      timeline("A", "C>A continues"),
    ],
  },
];

await guarded(({ directory, stage }) => {
  let answers = 0;
  for (const [index, { name, steps, refused = [], expect }] of CASES.entries()) {
    const root = join(directory, String(index));
    mkdirSync(root);
    for (const driver of [new ModelDriver(), new ProductDriver(root)]) {
      try {
        for (const step of steps) {
          stage(`${name}: ${driver.name}: ${JSON.stringify(step)}`);
          const [accepted] = applyStep(driver, step);
          assert.equal(accepted, !refused.includes(step.type), `${driver.name}: ${name}: ${JSON.stringify(step)}`);
        }
        const facts = driver.facts();
        for (const [query, expected] of expect) {
          const at = `${name}: ${JSON.stringify(query)}`;
          const projectId = query.projectId && (driver.projectId?.(query.projectId) ?? query.projectId);
          assert.deepEqual(truth(facts, { ...query, projectId }), expected, `oracle on ${driver.name}'s facts: ${at}`);
          for (const size of PAGE_SIZES) assert.deepEqual(walk(driver, query, size), expected, `${driver.name}: ${at}`);
          answers += 1;
        }
        if (driver.name === "product") publicEntries(driver, name, expect);
      } finally {
        driver.close();
      }
    }
    console.log(`pass: ${name}`);
  }
  selfLinkRefusedByTheDatabase(directory);
  console.log(`${CASES.length} cases, ${answers} hand-written answers (model and product counted apart)`);
});

/** The path driver calls a private method; the public search must find the same neighbours, one step away. */
function publicEntries(driver, name, expect) {
  for (const [query, expected] of expect) {
    if (query.reader !== "path") continue;
    const neighbours = new Set(expected.flatMap((item) => item.split(">")).filter((id) => id !== query.node));
    for (const { id } of driver.facts().sessions) {
      if (id === query.node) continue;
      const answer = driver.store.getGraphPath({
        from: `session:${query.node}`,
        to: `session:${id}`,
        projectId: query.projectId && driver.projectId(query.projectId),
      });
      const oneStep = answer.outcome === "graph_path" && answer.found && answer.steps.length === 1;
      assert.equal(oneStep, neighbours.has(id), `getGraphPath ${query.node} to ${id}: ${name}`);
    }
  }
}

function selfLinkRefusedByTheDatabase(directory) {
  const root = join(directory, "self");
  mkdirSync(root);
  const driver = new ProductDriver(root);
  try {
    driver.apply([project("p"), session("A", 1)]);
    const insert = `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
      VALUES ('x', 'A', 'A', 'related', 'web', '2026-03-01T00:00:00.000Z')`;
    assert.throws(() => driver.db.exec(insert), /CHECK constraint failed/);
    console.log("pass: the table refuses a self link too");
  } finally {
    driver.close();
  }
}
