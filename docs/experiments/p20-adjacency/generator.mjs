// Seeded sequences. The same seed gives the same world and steps on every machine.
import { FactStore } from "./fact-store.mjs";

/** mulberry32: a 32-bit state, one multiply-xorshift per number. */
export function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const below = (count) => Math.floor(next() * count);
  return { below, pick: (list) => list[below(list.length)], chance: (share) => next() < share };
}

export const PROJECTS = ["alpha", "beta", "gamma"];
/** One covers part of the times and one all of them. */
export const RANGES = [
  { from: "2026-03-03", to: "2026-03-04" },
  { from: "2026-03-01", to: "2026-03-31" },
];
/** Few instants, so several Sessions complete in the same one; two lie on the edge of the narrow range. */
const TIMES = [
  "2026-03-02T12:00:00.000Z",
  "2026-03-02T23:59:59.999Z",
  "2026-03-03T00:00:00.000Z",
  "2026-03-04T08:00:00.000Z",
  "2026-03-05T00:00:00.000Z",
  "2026-03-06T09:30:00.000Z",
];
/** Ids whose order differs between UTF-8 bytes (SQLite) and UTF-16 units (JavaScript), and between cases. */
const PREFIXES = ["s", "S", "\u{1F600}", "\uFF5E", "é"];

const RELATIONS = ["continues", "related"];

function sessionStep(rng, id) {
  const completedAt = rng.pick(TIMES);
  const starts = TIMES.filter((time) => time <= completedAt);
  const startedAt = rng.chance(0.5) ? rng.pick(starts) : null;
  return { type: "addSession", id, projectId: rng.pick(PROJECTS), completedAt, startedAt };
}

/**
 * A world as steps, so the shrinker can leave out any of it. Most Sessions make 0 to 2 links (0 to 5 with those made to
 * them); with `hubLinks`, Session 0 gets that many.
 */
export function world(rng, { sessions, hubLinks = 0 }) {
  const steps = PROJECTS.map((id) => ({ type: "addProject", id }));
  const ids = Array.from({ length: sessions }, (_, index) => `${PREFIXES[index % PREFIXES.length]}-${index}`);
  for (const id of ids) steps.push(sessionStep(rng, id));
  const link = (from, to) => steps.push({ type: "link", from, to, relation: rng.pick(RELATIONS) });
  for (const id of ids) for (let made = rng.below(3); made > 0; made -= 1) link(id, rng.pick(ids));
  for (let index = 1; index <= hubLinks; index += 1) {
    if (rng.chance(0.5)) link(ids[0], ids[index]);
    else link(ids[index], ids[0]);
  }
  return steps;
}

/** `count` steps after `start`. Subjects come from a shadow of the facts, so most steps are accepted. */
export function changes(rng, start, count, { hub = false } = {}) {
  const shadow = new FactStore();
  for (const step of start) shadow.apply(step);
  const steps = [];
  let added = 0;
  const live = () => {
    const linked = shadow.links.filter((link) => link.removedAt === null);
    // Mostly a Session with links: a change of any other reaches no answer.
    if (linked.length > 0 && rng.chance(0.7)) return rng.pick([rng.pick(linked).sessionId, rng.pick(linked).relatedId]);
    return rng.pick(shadow.sessions).id;
  };
  const made = () => rng.pick(shadow.links);
  const importStep = () => {
    const sessions = [];
    const links = [];
    for (let index = 0; index < 2; index += 1) {
      added += 1;
      const { id, projectId, completedAt, startedAt } = sessionStep(rng, `${rng.pick(PREFIXES)}-new-${added}`);
      sessions.push({ id, projectId, completedAt, startedAt });
      links.push({ from: id, to: live(), relation: rng.pick(RELATIONS) });
    }
    // Both directions of one pair can be live only through a file.
    const existing = made();
    if (existing) links.push({ from: existing.relatedId, to: existing.sessionId, relation: rng.pick(RELATIONS) });
    const other = made();
    if (other && !links.some((link) => link.from === other.sessionId && link.to === other.relatedId))
      links.push({
        from: other.sessionId,
        to: other.relatedId,
        relation: rng.pick(RELATIONS),
        removed: other.removedAt === null,
        update: true,
      });
    sessions.push({ id: live(), update: true, completedAt: rng.pick(TIMES), voided: rng.chance(0.3) });
    return { type: "import", sessions, links };
  };
  const kinds = [
    [
      5,
      () => ({ type: "link", from: hub ? shadow.sessions[0].id : live(), to: live(), relation: rng.pick(RELATIONS) }),
    ],
    [3, () => (made() ? { type: "unlink", from: made().sessionId, to: made().relatedId } : undefined)],
    // A pair linked before: the link takes its old row back, sometimes with another relation or the other way round.
    [
      3,
      () => {
        const link = made();
        if (!link) return undefined;
        const [from, to] = rng.chance(0.7) ? [link.sessionId, link.relatedId] : [link.relatedId, link.sessionId];
        return { type: "link", from, to, relation: rng.pick(RELATIONS) };
      },
    ],
    [4, () => ({ type: "void", id: live(), voided: true })],
    [
      4,
      () => {
        const voided = shadow.sessions.filter((session) => session.voidedAt !== null);
        return voided.length > 0 ? { type: "void", id: rng.pick(voided).id, voided: false } : undefined;
      },
    ],
    [4, () => ({ type: "complete", id: live(), completedAt: rng.pick(TIMES) })],
    [3, () => ({ type: "start", id: live(), startedAt: rng.pick(TIMES) })],
    [2, () => ({ type: "move", id: live(), projectId: rng.pick(PROJECTS) })],
    [
      3,
      () => {
        const project = rng.pick(shadow.projects);
        return { type: "project", id: project.id, status: project.status === "tracked" ? "paused" : "tracked" };
      },
    ],
    [2, importStep],
    [1, () => ({ type: "reimport" })],
    [
      2,
      () => {
        const voided = shadow.sessions.filter((session) => session.voidedAt !== null);
        return voided.length > 0 ? { type: "deleteSession", id: rng.pick(voided).id } : undefined;
      },
    ],
    [1, () => ({ type: "retitle", id: live(), projectId: rng.pick(PROJECTS), title: `Title ${steps.length}` })],
  ];
  const bag = kinds.flatMap(([weight, make]) => Array.from({ length: weight }, () => make));
  while (steps.length < count) {
    const step = rng.pick(bag)();
    if (step === undefined) continue;
    shadow.apply(step);
    steps.push(step);
  }
  return steps;
}
