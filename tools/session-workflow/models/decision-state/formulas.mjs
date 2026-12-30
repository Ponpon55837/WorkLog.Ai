// How a stored answer is read. A computer in, the answer of each decision it lists out.
import { UNSAID } from "./records.mjs";
import { STATES } from "./world.mjs";

const { rule, open, done, notNeeded, unknown } = STATES;

/** What is left decides: the answer of a decision is the largest of its parts, and of no part is `done`. */
const ORDER = [done, notNeeded, unknown, open];
export const largest = (parts) => ORDER[Math.max(0, ...parts.map((part) => ORDER.indexOf(part)))];

/** An item closed by a Session is closed for as long as that Session stands. */
function itemState(computer, id, { evidence = true, replaced = () => unknown } = {}) {
  const item = computer.items.get(id);
  if (id === UNSAID || !item) return unknown;
  if (item.status === "pending") return open;
  if (evidence && item.actor && computer.sessions.get(item.actor)?.voided !== false) return unknown;
  if (item.status === "completed") return done;
  if (item.by === "later_session") return replaced(item);
  return item.by === "user" ? notNeeded : unknown;
}

/** An item replaced by a later Session went on in some of that Session's items: known when they all agree. */
const lookThrough = (computer) => (item) => {
  const states = [...computer.items]
    .filter(([, { session }]) => session === item.actor)
    .map(([id]) => itemState(computer, id, { replaced: lookThrough(computer) }));
  return states.length > 0 && states.every((state) => state === states[0]) ? states[0] : unknown;
};

const answer = (decision, state) => (decision.rule && state === done ? rule : state);

/** state(d) = the largest s(r) over what d left, where nothing left is `done`; a finished rule is `rule`. */
export const byWhatIsLeft = (options) => (decision, computer) =>
  answer(decision, largest(decision.left.map((id) => itemState(computer, id, options))));

export const byWhatIsLeftDeep = (decision, computer) =>
  byWhatIsLeft({ replaced: lookThrough(computer) })(decision, computer);

/** The first idea: owed while an item is open, unsaid with neither an item nor a word, and otherwise not owed. */
export function byOpenItem({ left }, computer) {
  const items = left.filter((id) => id !== UNSAID).map((id) => computer.items.get(id));
  if (items.some((item) => item?.status === "pending")) return open;
  return left.includes(UNSAID) ? unknown : done;
}

/** Silence taken for done. */
export const silenceIsDone = (decision, computer) => {
  const state = byWhatIsLeft()(decision, computer);
  return decision.left.includes(UNSAID) && state === unknown ? done : state;
};

/** Any item of the same Session counts, named by the decision or not. */
export function byItsSession({ session }, computer) {
  const states = [...computer.items].filter(([, item]) => item.session === session).map(([, { status }]) => status);
  return states.includes("pending") ? open : done;
}

/** `left` holds places in the list the Session has now. */
export const byPosition = (decision, computer) => {
  const { nextSteps } = computer.sessions.get(decision.session);
  const left = decision.left.map((place) => (place === UNSAID ? UNSAID : nextSteps[place]));
  return byWhatIsLeft()({ ...decision, left }, computer);
};

export const alwaysUnknown = () => unknown;
