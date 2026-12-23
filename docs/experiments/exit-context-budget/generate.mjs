// Worlds for the model: a small domain taken whole, seeded random ones, and a shrinker.
import { MAX_SESSIONS, SECTIONS } from "./truth.mjs";

const SERVER = { restartRequired: false, monitoringAvailable: false };
const WIDE_SERVER = { restartRequired: false, updateAvailable: true, message: "m".repeat(116) };
/** A knowledge value whose JSON is `length` characters (at least 2; `{"active":{"decision":[""]}}` is 28). */
const knowledgeOf = (length) =>
  length < 28 ? {} : { active: { decision: ["k".repeat(length - 28)] } };
const PLAIN = { id: "r", projectId: "p", projectName: "Fictional" };
const WIDEST = { id: "r".repeat(64), projectId: "p".repeat(64), projectName: "\u0001".repeat(120) };

const source = (fields) => ({
  title: "Title",
  summary: "Summary.",
  outcomes: [],
  decisions: [],
  nextSteps: [],
  handoff: false,
  hasWorkSummary: true,
  ...fields,
});
const SHAPES = [
  source({ hasWorkSummary: false }),
  source({}),
  source({ summary: "" }),
  source({ summary: "\u0001".repeat(4000) }),
  source({ outcomes: ["done"], handoff: true }),
  source({ outcomes: ["a".repeat(5000)] }),
  source({ decisions: Array(40).fill("😀".repeat(20)), nextSteps: ["", "x"] }),
  source({ outcomes: ["\u0001".repeat(900)], decisions: ['"'.repeat(900)], nextSteps: ["\ud800".repeat(900)] }),
  source({ title: "\u0001".repeat(120), outcomes: ["z".repeat(3000)] }),
  source({ title: "t".repeat(118) + "😀t", outcomes: ["one"] }),
  source({ title: "\u0001".repeat(121), summary: "\u0001".repeat(2000), handoff: true }),
  source({ idUnits: 3000, outcomes: ["lost"] }),
  source({ idUnits: 64, outcomes: ["kept"] }),
  source({ idUnits: 65, outcomes: ["lost"] }),
];
const idOf = (index, units = 8) => `${index}-`.padEnd(units, "i");
const place = (sources) => sources.map(({ idUnits, ...rest }, index) => ({ id: idOf(index, idUnits), ...rest }));

/** Every n = 0..12, first shape, shape of the others, K and frame: the small domain. */
export function* exhaustive() {
  for (let n = 0; n <= MAX_SESSIONS + 2; n += 1)
    for (const first of n > 0 ? SHAPES : [undefined])
      for (const rest of n > 1 ? SHAPES : [undefined])
        for (const [knowledge, server, request] of [
          [2, SERVER, PLAIN],
          [12_000, WIDE_SERVER, WIDEST],
        ])
          yield {
            request,
            server,
            knowledge: knowledgeOf(knowledge),
            sources: place(Array.from({ length: n }, (_, index) => (index === 0 ? first : rest))),
          };
}

/** mulberry32: a 32-bit seeded generator. */
export function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const FILLS = ["x", '"', "\u0001", "é", "漢", "😀", "\ud800", "\udc00", "\n"];
export function randomWorld(random) {
  const below = (limit) => Math.floor(random() * limit);
  const pick = (values) => values[below(values.length)];
  /** Sizes spread over magnitudes, so short and long texts both occur. */
  const size = (most) => Math.floor(most ** random()) - (random() < 0.2 ? 1 : 0);
  const text = (most) => {
    const units = size(most);
    if (random() < 0.5) return pick(FILLS).repeat(units);
    return Array.from({ length: Math.min(units, 300) }, () => pick(FILLS)).join("");
  };
  const items = () => (random() < 0.45 ? [] : Array.from({ length: size(60) }, () => text(1500)));
  return {
    request: { id: "r".repeat(1 + below(64)), projectId: "p".repeat(1 + below(64)), projectName: text(200) },
    server: pick([SERVER, WIDE_SERVER]),
    knowledge: knowledgeOf(pick([2, 28 + below(11_973), 12_000])),
    sources: place(
      Array.from({ length: below(MAX_SESSIONS + 3) }, () => ({
        idUnits: random() < 0.15 ? 60 + below(2941) : 8,
        title: text(300),
        summary: text(3000),
        outcomes: items(),
        decisions: items(),
        nextSteps: items(),
        handoff: random() < 0.5,
        hasWorkSummary: random() < 0.5,
      })),
    ),
  };
}

/** Greedy: takes any simpler world that still fails, until none does. */
export function shrink(world, fails) {
  for (let steps = 0; steps < 400; steps += 1) {
    const simpler = simplerThan(world).find(fails);
    if (!simpler) return world;
    world = simpler;
  }
  return world;
}
const halves = (text) => (text.length > 1 ? [text.slice(0, text.length >> 1), text.slice(0, -1)] : text ? [""] : []);
function simplerThan(world) {
  const { sources } = world;
  const replaced = (index, changed) => ({ ...world, sources: sources.with(index, { ...sources[index], ...changed }) });
  const plain = JSON.stringify(world.knowledge) !== "{}" ? [{ ...world, knowledge: {} }] : [];
  const small = world.request.projectName ? [{ ...world, request: { ...world.request, projectName: "" } }] : [];
  return [
    ...sources.map((_, index) => ({ ...world, sources: sources.toSpliced(index, 1) })),
    ...plain,
    ...small,
    ...sources.flatMap((each, index) => [
      ...SECTIONS.flatMap((name) =>
        each[name].length === 0
          ? []
          : [
              replaced(index, { [name]: [] }),
              replaced(index, { [name]: each[name].slice(0, each[name].length >> 1) }),
              replaced(index, { [name]: each[name].slice(0, -1) }),
              ...halves(each[name][0]).map((text) => replaced(index, { [name]: each[name].with(0, text) })),
            ],
      ),
      ...halves(each.summary).map((summary) => replaced(index, { summary })),
      ...halves(each.title).map((title) => replaced(index, { title })),
    ]),
  ];
}

/** A world in one line: lengths for long texts. */
export function describe({ request, server, knowledge, sources }) {
  const brief = (text) => (text.length > 24 ? `${JSON.stringify(text.slice(0, 2))}*${text.length} units` : JSON.stringify(text));
  const list = (items) => `[${items.slice(0, 3).map(brief).join(", ")}${items.length > 3 ? `, ... ${items.length}` : ""}]`;
  return [
    `n=${sources.length} K=${JSON.stringify(knowledge).length} S=${JSON.stringify(server).length} name=${brief(request.projectName)}`,
    ...sources
      .slice(0, 3)
      .map(
        (each) =>
          `id=${brief(each.id)} title=${brief(each.title)} summary=${brief(each.summary)} ` +
          `${SECTIONS.map((name) => `${name}=${list(each[name])}`).join(" ")} workSummary=${each.hasWorkSummary}`,
      ),
    ...(sources.length > 3 ? [`... ${sources.length - 3} more`] : []),
  ].join("\n            ");
}
