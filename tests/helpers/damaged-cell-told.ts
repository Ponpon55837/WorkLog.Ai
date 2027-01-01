/*
 * Whether an answer says what it lacks where it lacks it. Let W be the answer beside a good text, S the one beside a bad
 * text of the column c in the row r. Wherever S differs from W:
 *
 *   inside a record of r, or        that record names c: `unreadable: [name of c]`, or `unreadable: true` where it is all of c
 *   r new in a list
 *   anywhere else (a list, a sum,   the same of anything around it, or a word that more is lacking than in W: a count
 *   a record that reads r)          `unreadable…` or `…Unreadable`, a reason `…_unreadable`, an answer no longer `complete`,
 *                                   a new sentence in the text itself, or, for the length of a list, its entries' words
 *
 * That an answer differs is no word of its own, and what one record says of itself tells nothing of another.
 */
import { DERIVED } from "./write-world.js";
import { parts, type Column } from "./damaged-cell.js";

type Json = Readonly<Record<string, unknown>>;

/** What an answer calls a column, where it is not its name without `_json` in camel case. */
const OTHER_NAMES: Readonly<Record<Column, readonly string[]>> = {
  "agent_review_requests.completion_pages_json": ["knowledgePages"],
  "report_summaries.source_session_ids_json": ["sources"],
};

const camel = (name: string) =>
  name.replace(/_json$/u, "").replace(/_(\w)/gu, (_, letter: string) => letter.toUpperCase());
const namesOf = (column: Column): readonly string[] => [camel(parts(column)[1]), ...(OTHER_NAMES[column] ?? [])];

/**
 * Of the state of the whole database, or made of it; and of how an answer was found, not of what a record holds: a score
 * (each hit says what of it cannot be read) and how many nodes a path search visited.
 */
const OF_THE_STATE = /revision$|fingerprint$|^seen$|token$|digest$|^score$|^searchedNodes$|^backupFileName$/iu;
/** Words on what is lacking; a difference in one is no fault. */
const WORDS = /unreadable|^completeness$|^coverage$|^notice$/iu;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** The ID of a list entry: its own, or the one of the record it holds. */
function idOf(value: unknown): string | undefined {
  if (!isObject(value)) return undefined;
  const id = value.id ?? value.sessionId ?? (isObject(value.session) ? value.session.id : undefined);
  return typeof id === "string" ? id : undefined;
}

interface Place {
  readonly path: string;
  /** The objects of S and W around it, the outermost first. */
  readonly around: ReadonlyArray<readonly [said: Json, whole: Json]>;
  readonly said: unknown;
  readonly whole: unknown;
}

/** The smallest places where two answers differ. Records of a list stand against those of the same ID. */
function differences(whole: unknown, said: unknown, path: string, around: Place["around"]): Place[] {
  if (Array.isArray(whole) && Array.isArray(said)) {
    const isKeyed = [whole, said].every(
      (list) => list.every((item) => idOf(item) !== undefined) && new Set(list.map(idOf)).size === list.length,
    );
    if (!isKeyed && whole.length !== said.length) return [{ path, around, said, whole }];
    const found = new Map(said.map((item, index) => [isKeyed ? idOf(item)! : String(index), item as unknown]));
    const places = whole.flatMap((item: unknown, index) => {
      const key = isKeyed ? idOf(item)! : String(index);
      const same = found.get(key);
      found.delete(key);
      return same === undefined
        ? [{ path: `${path}[] (gone)`, around, said: undefined, whole: item }]
        : differences(item, same, `${path}[]`, around);
    });
    const added = [...found.values()].map((item) => ({
      path: `${path}[] (new)`,
      around: isObject(item) ? [...around, [item, {}] as const] : around,
      said: item,
      whole: undefined,
    }));
    return [...places, ...added];
  }
  if (isObject(whole) && isObject(said)) {
    return [...new Set([...Object.keys(whole), ...Object.keys(said)])]
      .filter((key) => !OF_THE_STATE.test(key) && !WORDS.test(key))
      .flatMap((key) => differences(whole[key], said[key], `${path}.${key}`, [...around, [said, whole]]));
  }
  return JSON.stringify(whole) === JSON.stringify(said) ? [] : [{ path, around, said, whole }];
}

/** A code that says why an answer has nothing. */
const REASON = /_unreadable$/u;

/** How much a word of an object says is lacking. */
function amount(value: unknown): number {
  if (typeof value === "number") return value;
  if (isObject(value)) return Object.values(value).reduce<number>((sum, each) => sum + amount(each), 0);
  return Array.isArray(value) ? value.length : Number(value !== undefined);
}

/** How much an answer says cannot be read, wherever it says so. */
export function unreadableIn(answer: unknown): number {
  if (typeof answer !== "object" || answer === null) return 0;
  return Object.entries(answer).reduce<number>(
    (sum, [key, value]) => sum + (/unreadable/iu.test(key) ? amount(value) : unreadableIn(value)),
    0,
  );
}

/** How much of an object is said to lack: in its own keys, and in the sums it holds. */
function lacks(object: Json, isSum = false): number {
  return Object.entries(object).reduce((sum, [key, value]) => {
    if (key === "unreadable") return sum + (isSum || typeof value === "number" || isObject(value) ? amount(value) : 0);
    if (/unreadable/iu.test(key)) return sum + amount(value);
    if (typeof value === "string" && REASON.test(value)) return sum + 1;
    if (key === "completeness") return sum + Number(isObject(value) && value.state !== "complete");
    return sum + (isSum || !isObject(value) ? 0 : lacks(value, true));
  }, 0);
}

/** The sentences of a text that say something cannot be read. */
const sentences = (value: unknown) =>
  (JSON.stringify(value) ?? "")
    .split(/[。.;；|]|\\n/u)
    .filter((sentence) => /unreadable|cannot be read|could not be read|讀不懂|讀不出來/iu.test(sentence));

function isTold({ around, said, whole }: Place, names: readonly string[], row: string | undefined): boolean {
  const isNamed = ({ unreadable }: Json) =>
    unreadable === true || (Array.isArray(unreadable) && names.some((name) => unreadable.includes(name)));
  const held = (object: Json) => Object.values(object).filter(isObject);
  // `newest…Id` and the like only point at a record: what stands beside one is no part of it.
  const isOfRow = (object: Json) =>
    [object, ...held(object)].some((each) => each.id === row) ||
    Object.entries(object).some(([key, value]) => value === row && /^(?!newest|latest|previous)\w+Id$/u.test(key));
  const objects = around.map(([object]) => object);
  const ofRow = row === undefined ? -1 : objects.map(isOfRow).lastIndexOf(true);

  const before = new Set(sentences(whole));
  const isSaid = sentences(said).some((sentence) => !before.has(sentence));
  const [object, other] = around.at(-1) ?? [{}, {}];
  const isReason = Object.keys(object).some((key) => REASON.test(String(object[key])) && object[key] !== other[key]);
  if (ofRow >= 0)
    return isSaid || isReason || objects.slice(ofRow).some((each) => isNamed(each) || held(each).some(isNamed));

  // The length of a list says what its entries say.
  const marked = (object: Json) =>
    Object.values(object).flatMap((value) => (Array.isArray(value) ? value.filter(isObject).filter(isNamed) : []))
      .length;
  return (
    isSaid ||
    objects.some(isNamed) ||
    around.some(([here, there]) => lacks(here) > lacks(there)) ||
    (typeof said === "number" && marked(object) > marked(other)) ||
    (whole === "complete" && (said === "pending" || said === "partial"))
  );
}

/** The places of `said` that lack something without a word of it. */
export function unsaid(whole: unknown, said: unknown, column: Column, row: unknown): string[] {
  if (DERIVED.test(column)) return [];
  const names = namesOf(column);
  const id = typeof row === "string" ? row : undefined;
  // A list with room again shows another record: that one lacks nothing.
  const isOther = (place: Place) => place.path.endsWith("(new)") && idOf(place.said) !== id;
  return [
    ...new Set(
      differences(whole, said, "", [])
        .filter((place) => !isOther(place) && !isTold(place, names, id))
        .map(({ path }) => path),
    ),
  ];
}
