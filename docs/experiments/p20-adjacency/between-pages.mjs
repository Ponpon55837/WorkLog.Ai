// What a walk still promises when facts change between its pages, and what it does not:
// `node docs/experiments/p20-adjacency/between-pages.mjs [--seed N]`. README.md states the promises checked here.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { guarded } from "./guard.mjs";
import { RANGES, changes, random, world } from "./generator.mjs";
import { ModelDriver } from "./model.mjs";
import { ProductDriver } from "./product-driver.mjs";
import { seedsOf } from "./run.mjs";
import { truth } from "./truth.mjs";

const MARCH = RANGES[1];
const SIZES = [1, 2, 7];
const MAX_PAGES = 2_000;

/** What the oracle lists for one link alone: [] when it is not eligible. */
const alone = (facts, query, link) => truth({ ...facts, links: [link] }, query);

/**
 * One walk with `between(page)` run after each page. `states` holds the facts each page was read from, and `seen` the
 * link of each item, found by the oracle's text for it.
 */
function changingWalk(driver, query, size, between) {
  const states = [];
  const seen = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const facts = driver.facts();
    const { items, next } = driver.page(query, cursor, size);
    states.push(facts);
    for (const text of items) {
      const link = facts.links.find((candidate) => alone(facts, query, candidate).includes(text));
      assert.ok(link, `an item no link gives at its page: ${text}`);
      seen.push({ link, text });
    }
    if (next === undefined) return { states, seen };
    cursor = next;
    between(page);
  }
  throw new Error(`the walk did not end in ${MAX_PAGES} pages`);
}

/** The links every state lists in the same words, with their two Sessions at the same place in the streams. */
function stableLinks(states, query) {
  const place = (facts, link) =>
    [link.sessionId, link.relatedId].map((id) => facts.sessions.find((session) => session.id === id)?.completedAt);
  const answer = ({ links }, id) => links.find((link) => link.id === id);
  return states[0].links.filter((first) => {
    const key = (facts) => {
      const link = answer(facts, first.id);
      return link && JSON.stringify([alone(facts, query, link), place(facts, link)]);
    };
    return alone(states[0], query, first).length > 0 && states.every((facts) => key(facts) === key(states[0]));
  });
}

function checkPromises({ states, seen }, query, at) {
  for (const link of stableLinks(states, query)) {
    const times = seen.filter((item) => item.link.id === link.id).length;
    assert.equal(
      times,
      alone(states[0], query, link).length,
      `${at}: a link that never changed: ${JSON.stringify(link)}`,
    );
  }
  if (query.node === null) return;
  // Of one Session: each link once at most and in walk_seq order; the supplement so within each of its two parts.
  const parts = query.reader === "supplement" ? ["parent ", "related "] : [""];
  for (const part of parts) {
    const walked = seen.filter(({ text }) => text.startsWith(part)).map(({ link }) => link.walkSeq);
    for (let index = 1; index < walked.length; index += 1)
      assert.ok(walked[index - 1] < walked[index], `${at}: out of order or twice: ${walked}`);
  }
}

function randomWalks(open, seeds, queries, stage, { sessions, count }) {
  let walks = 0;
  let changed = 0;
  let held = 0;
  for (const seed of seeds) {
    const rng = random(seed);
    const start = world(rng, { sessions, hubLinks: sessions - 1 });
    // No file here: it can make both directions of a pair live, which the links page does not tell apart.
    const steps = changes(rng, start, count, { hub: true }).filter(({ type }) => !type.endsWith("import"));
    const hub = start.find((step) => step.type === "addSession").id;
    for (const query of queries(hub)) {
      for (const size of SIZES) {
        const at = `seed ${seed}, size ${size}, ${JSON.stringify(query)}`;
        stage(at);
        const driver = open();
        try {
          for (const step of start) driver.apply([step]);
          const rest = [...steps];
          const run = changingWalk(driver, query, size, () => {
            const step = rest.shift();
            if (step) changed += driver.apply([step])[0] ? 1 : 0;
          });
          checkPromises(run, query, at);
          held += stableLinks(run.states, query).length;
          walks += 1;
        } finally {
          driver.close();
        }
      }
    }
  }
  return `${walks} walks, ${changed} accepted changes between pages, ${held} unchanged links seen as often as they should`;
}

const add = (id, day) => ({ type: "addSession", id, projectId: "alpha", completedAt: `2026-03-${day}T12:00:00.000Z` });
const link = (from, to, relation = "related") => ({ type: "link", from, to, relation });
const complete = (id, day) => ({ type: "complete", id, completedAt: `2026-03-${day}T12:00:00.000Z` });

/** What is not promised, each with the smallest case; `items` is the whole of what the reader was given. */
const NOT_PROMISED = [
  {
    name: "a link made again behind the cursor is missed: it takes its old place back",
    query: { reader: "links", node: "A" },
    start: [
      add("A", "01"),
      add("B", "02"),
      add("C", "03"),
      add("D", "04"),
      link("A", "B"),
      link("A", "C"),
      link("A", "D"),
      { type: "unlink", from: "A", to: "B" },
    ],
    change: [link("A", "B")],
    items: ["related C", "related D"],
    after: ["related B", "related C", "related D"],
  },
  {
    name: "an item already given can be out of date",
    query: { reader: "links", node: "A" },
    start: [add("A", "01"), add("B", "02"), add("C", "03"), link("A", "B"), link("A", "C")],
    change: [{ type: "unlink", from: "A", to: "B" }],
    items: ["related B", "related C"],
    after: ["related C"],
  },
  {
    name: "a supplement gives a link twice when its relation changes behind the parents",
    modelOnly: true,
    query: { reader: "supplement", node: "A" },
    start: [add("A", "01"), add("B", "02"), add("C", "03"), link("A", "B", "continues"), link("A", "C")],
    change: [link("A", "B")],
    items: ["parent B", "related B", "related C"],
    after: ["related B", "related C"],
  },
  {
    name: "a timeline misses a link whose two Sessions move to the newer side of the cursor",
    query: { reader: "timeline", node: null, range: MARCH },
    start: [add("N", "09"), add("X", "02"), add("Y", "03"), link("X", "Y")],
    change: [complete("Y", "11"), complete("X", "10")],
    items: [],
    after: ["X>Y related"],
  },
  {
    name: "a timeline gives a link again when its older Session moves to the older side of the cursor",
    query: { reader: "timeline", node: null, range: MARCH },
    start: [add("Y", "05"), add("X", "04"), add("Z", "03"), link("X", "Y")],
    // After the third page: Y, X and the link under X are given.
    page: 2,
    change: [complete("X", "01")],
    items: ["X>Y related", "X>Y related"],
    after: ["X>Y related"],
  },
];

function notPromised(open) {
  for (const { name, query, start, change, items, after, page = 0, modelOnly } of NOT_PROMISED) {
    const makers =
      query.node === null ? [open] : modelOnly ? [() => new ModelDriver()] : [open, () => new ModelDriver()];
    for (const make of makers) {
      const driver = make();
      try {
        for (const step of [{ type: "addProject", id: "alpha" }, ...start]) driver.apply([step]);
        const run = changingWalk(driver, query, 1, (at) => {
          if (at === page) for (const step of change) assert.deepEqual(driver.apply([step]), [true], name);
        });
        assert.deepEqual(
          run.seen.map(({ text }) => text),
          items,
          `${driver.name}: ${name}`,
        );
        assert.deepEqual(truth(driver.facts(), query), after, `${driver.name}: ${name}`);
      } finally {
        driver.close();
      }
    }
    console.log(`shown: ${name}`);
  }
}

await guarded(({ directory, stage }) => {
  let opened = 0;
  const open = () => {
    opened += 1;
    const root = join(directory, String(opened));
    mkdirSync(root);
    return new ProductDriver(root);
  };
  notPromised(open);
  const ofNode = (node) =>
    ["links", "supplement", "path", "graph"]
      .map((reader) => ({ reader, node }))
      .concat({ reader: "timeline", node, range: MARCH });
  const model = randomWalks(() => new ModelDriver(), seedsOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), ofNode, stage, {
    sessions: 24,
    count: 40,
  });
  console.log(`model, five readers of one Session: ${model}`);
  const streams = (node) => [
    { reader: "links", node },
    { reader: "graph", node: null },
    { reader: "timeline", node: null, range: MARCH },
  ];
  const product = randomWalks(open, seedsOf([1, 2, 3]), streams, stage, { sessions: 24, count: 40 });
  console.log(`product, links page and the two streams: ${product}`);
});
