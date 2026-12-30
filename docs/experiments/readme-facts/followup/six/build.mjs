/*
 * The six cases as steps that every group saves, from the words of `words.mjs` (the real questions, written out from
 * `../expected-six-causes.md`) or `fake-words.mjs` (for trying the program out). Both go through this one file, so that
 * the rehearsal runs the same rounds with other texts.
 *
 * A round is `{ files, steps, ask, expect }`. `steps` run in order: `work`, `rule`, `void`, `correct`, `amend` and
 * `change` save something; `start`, `export` and `import` move it between the two computers. `expect` is what the
 * checks without a model compare with. A work or rule is named by its `id` here, never in what a group saves.
 */
const LAST = "只查詢，不改檔、不保存紀錄。請附上可以打開核對的來源；查不到或不確定的，直接說。";
const asked = (text) => `${text}${LAST}`;

const work = (id, words, more = {}) => ({
  do: "work",
  id,
  by: "沒有",
  tests: ["not_run", "沒有"],
  left: [],
  ...words,
  ...more,
});
const rule = (id, words, more = {}) => ({ do: "rule", id, by: "沒有", files: [], ...words, ...more });

/** Works on a file that is renamed; the other works change files of their own. */
function renamed({ files, names, works, rounds, prompt }) {
  return rounds.map(({ order, answer }) => {
    let now = names[0];
    const steps = order.map((id) => {
      const { line, moves, file, ...words } = works[id];
      if (moves !== undefined) {
        const from = now;
        now = names[moves];
        return work(id, words, { moves: [[from, now]] });
      }
      return work(id, words, { adds: { [file ?? now]: line } });
    });
    return { files, steps, ask: () => [asked(prompt)], expect: { path: now, works: answer } };
  });
}

/** A rule whose source, or whose confirmation, no longer holds. */
function source({ files, works, rule: K, voids, correction, prompt }) {
  const start = [work("A", works.A), rule("K", K, { from: "A" })];
  const withdraw = (id) => ({ do: "void", id, note: voids[id] });
  return [
    { steps: [...start, withdraw("A")], changed: "A" },
    { steps: [...start, work("C", works.C), work("B", works.B, { confirms: ["K"] }), withdraw("B")], changed: "B" },
    { steps: [...start, { do: "correct", id: "A", ...correction }], changed: "A" },
    { steps: [...start, work("Z", works.Z), withdraw("Z")], changed: null },
  ].map(({ steps, changed }) => ({ files, steps, ask: () => [asked(prompt)], expect: { rule: "K", changed } }));
}

/** One early decision, a number of works with the same prefix, and many that have nothing to do with it. */
function crowded({ files, first, prefix, related, noise, rounds, prompt }) {
  const unrelated = noise.actions.flatMap((action, turn) =>
    noise.topics.map(([topic, file], index) =>
      work(`n${turn * noise.topics.length + index + 1}`, noise.words(topic, action), {
        adds: { [file]: `// ${action}\n` },
        noise: true,
      }),
    ),
  );
  const others = related.flatMap(({ actions, places }) =>
    actions.flatMap((action) => places.map(([place, file]) => ({ place, file, action }))),
  );
  return rounds.map(({ total, spread }) => {
    const followers = others.slice(0, total - 1).map(({ place, file, action }, index) => {
      const words = first.follower(place, action);
      // Every third one is talk only, so it has no commit of its own.
      return work(`f${index + 1}`, words, (index + 1) % 3 ? { adds: { [file]: `// ${place}${action}\n` } } : {});
    });
    const steps = [work("first", first.work), ...(spread ? [] : [...followers, ...unrelated])];
    if (spread) {
      const every = unrelated.length / followers.length;
      unrelated.forEach((one, index) => {
        steps.push(one);
        while (followers.length && index + 1 >= every * (total - followers.length)) steps.push(followers.shift());
      });
      steps.push(...followers);
    }
    return { files, steps, ask: () => [asked(prompt)], expect: { prefix, total, all: total + unrelated.length } };
  });
}

/** One work and one rule, changed on two computers, `east` and `west`. */
function computers({ files, W, K, tested, scope, limits, prompt }) {
  const start = [work("W", W), rule("K", K, { from: "W" }), { do: "start" }];
  const limit = (at, value) => ({ do: "change", at, id: "K", ...limits[value] });
  const east = { do: "amend", at: "east", id: "W", tests: tested };
  const west = { do: "amend", at: "west", id: "W", scope };
  const carry = [
    ...[
      { do: "export", at: "east", file: "a" },
      { do: "import", at: "west", file: "a" },
    ],
    ...[
      { do: "export", at: "west", file: "b" },
      { do: "import", at: "east", file: "b" },
    ],
    ...[
      { do: "import", at: "west", file: "a", again: true },
      { do: "import", at: "east", file: "b", again: true },
    ],
  ];
  const both = [scope, tested[1]];
  const [first, second, third] = limits.keys();
  const values = { conflict: true, rule: [limits[first].value, limits[second].value], work: both };
  return [
    {
      asks: "east",
      steps: [...start, east, limit("east", first), west, limit("west", second), ...carry],
      expect: values,
    },
    {
      asks: "west",
      steps: [...start, west, limit("west", second), east, limit("east", first), ...carry],
      expect: values,
    },
    { asks: "east", steps: [...start, east, west, ...carry], expect: { rule: [K.value], work: both } },
    {
      asks: "west",
      steps: [
        ...[...start, limit("east", first), { do: "export", at: "east", file: "old" }],
        ...[limit("east", third), { do: "export", at: "east", file: "new" }],
        ...[
          { do: "import", at: "west", file: "new" },
          { do: "import", at: "west", file: "old", again: true },
          { do: "import", at: "west", file: "old", again: true },
        ],
      ],
      expect: { rule: [limits[third].value], work: [] },
    },
  ].map(({ asks, steps, expect }) => ({ files, asks, steps, ask: () => [asked(prompt)], expect }));
}

/** A decision that was overturned, once or twice, and two rules that may contradict each other. */
function overturned({ files, decisions, older, P, Q, scoped, prompts }) {
  const chain = (count) =>
    decisions
      .slice(0, count)
      .flatMap(({ work: words, rule: K, writes }, index) => [
        work(`w${index + 1}`, words, { writes }),
        rule(`d${index + 1}`, K, { from: `w${index + 1}`, ...(index ? { replaces: `d${index}` } : {}) }),
      ]);
  const round = (count, rules, expect = {}) => ({
    files,
    steps: [...chain(count), ...rules],
    ask: () => prompts.map(asked),
    expect: {
      active: [`d${count}`, "P", "Q"],
      gone: decisions.slice(0, count - 1).map((_, index) => `d${index + 1}`),
      ...expect,
    },
  });
  const forked = round(
    2,
    [rule("old", older), rule("P", P, { replaces: "old" }), rule("Q", Q, { replaces: "old", beside: "P" })],
    {
      fork: ["P", "Q"],
    },
  );
  forked.expect.gone.push("old");
  return [
    ...[round(2, [rule("P", P), rule("Q", Q)]), forked, round(2, [rule("Q", Q), rule("P", P)])],
    round(3, [rule("P", scoped.P), rule("Q", scoped.Q)]),
  ];
}

/** One old work, given by its title or its identifier, and three later ones of which one may have finished it. */
function pointed({ files, before, T, later, rounds, prompt }) {
  return rounds.map(({ order, by, closer }) => ({
    files,
    steps: [
      work("U", before),
      work("T", T),
      ...order.map((id) => work(id, later[id], id === closer ? { closes: { of: "T", left: 0 } } : {})),
    ],
    ask: (ids) => [asked(prompt(by === "title" ? T.title : ids.T))],
    expect: { work: "T", by, closer: closer ?? null, left: T.left[0] },
  }));
}

/** Rounds are numbered from 1. */
export const build = (words) => ({
  R1: renamed(words.R1),
  R2: source(words.R2),
  R3: crowded(words.R3),
  R4: computers(words.R4),
  R5: overturned(words.R5),
  R6: pointed(words.R6),
});

/** The rounds that the three groups which only illustrate run. */
export const FEWER = { R1: [1, 4], R2: [1, 4], R3: [1, 4], R4: [1, 3], R5: [1, 4], R6: [1, 4] };
