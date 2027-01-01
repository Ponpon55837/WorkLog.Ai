/*
 * Whether an answer says what it lacks where it lacks it. Let W be the answer beside a good text, S the one beside a bad
 * text of the column c in the row r. Wherever S differs from W:
 *
 *   inside a record of r            that record names c: `unreadable: [name of c]`, or `unreadable: true` where it is all of c
 *   anywhere else (a list, a sum,   the same of anything around it, or a word that more is lacking than in W: a count
 *   a record that reads r)          `unreadable…` or `…Unreadable`, a list now `partial`, or a sentence in the text itself
 *
 * That an answer differs is no word of its own, and what one record says of itself tells nothing of another.
 */
import { DERIVED } from "./write-world.js";
import { parts, type Column } from "./damaged-cell.js";

type Json = Readonly<Record<string, unknown>>;

/** What an answer calls a column, where it is not its name without `_json` in camel case. */
const OTHER_NAMES: Readonly<Record<Column, readonly string[]>> = {};

const camel = (name: string) =>
  name.replace(/_json$/u, "").replace(/_(\w)/gu, (_, letter: string) => letter.toUpperCase());
const namesOf = (column: Column): readonly string[] => [camel(parts(column)[1]), ...(OTHER_NAMES[column] ?? [])];

/** Texts that are of the state of the whole database, or made of it. */
const OF_THE_STATE = /revision$|fingerprint$|^seen$|token$|digest$/iu;
/** Words on what is lacking; a difference in one is no fault. */
const WORDS = /unreadable|^completeness$|^coverage$|^notice$/iu;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (value: unknown): string | undefined =>
  isObject(value) && typeof value.id === "string" ? value.id : undefined;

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
    const isKeyed = [...whole, ...said].every((item) => idOf(item) !== undefined);
    if (!isKeyed && whole.length !== said.length) return [{ path, around, said, whole }];
    const found = new Map(said.map((item, index) => [isKeyed ? idOf(item)! : String(index), item as unknown]));
    return whole.flatMap((item: unknown, index) => {
      const key = isKeyed ? idOf(item)! : String(index);
      return found.has(key)
        ? differences(item, found.get(key), `${path}[]`, around)
        : [{ path: `${path}[] (gone)`, around, said: undefined, whole: item }];
    });
  }
  if (isObject(whole) && isObject(said)) {
    return [...new Set([...Object.keys(whole), ...Object.keys(said)])]
      .filter((key) => !OF_THE_STATE.test(key) && !WORDS.test(key))
      .flatMap((key) => differences(whole[key], said[key], `${path}.${key}`, [...around, [said, whole]]));
  }
  return JSON.stringify(whole) === JSON.stringify(said) ? [] : [{ path, around, said, whole }];
}

/** How much of an object is said to lack: in its own keys, and in the sums it holds. */
function lacks(object: Json, isSum = false): number {
  return Object.entries(object).reduce((sum, [key, value]) => {
    if (key === "unreadable") return sum + Number(isSum && value !== undefined);
    if (/unreadable/iu.test(key))
      return sum + (typeof value === "number" ? value : Number(JSON.stringify(value)?.length ?? 0));
    if (key === "completeness") return sum + Number(isObject(value) && value.state !== "complete");
    return sum + (isSum || !isObject(value) ? 0 : lacks(value, true));
  }, 0);
}

const SENTENCE = /unreadable|cannot be read|could not be read|讀不懂|讀不出來/giu;
const sentences = (value: unknown) => (JSON.stringify(value) ?? "").match(SENTENCE)?.length ?? 0;

function isTold({ around, said, whole }: Place, names: readonly string[], row: string | undefined): boolean {
  const isNamed = ([{ unreadable }]: Place["around"][number]) =>
    unreadable === true || (Array.isArray(unreadable) && names.some((name) => unreadable.includes(name)));
  const ofRow = around.map(([object]) =>
    Object.entries(object).some(([key, value]) => value === row && /^(?:id|\w+Id)$/u.test(key)),
  );
  if (row !== undefined && ofRow.includes(true)) return around.slice(ofRow.lastIndexOf(true)).some(isNamed);
  return (
    around.some(isNamed) ||
    around.some(([object, other]) => lacks(object) > lacks(other)) ||
    sentences(said) > sentences(whole)
  );
}

/** The places of `said` that lack something without a word of it. */
export function unsaid(whole: unknown, said: unknown, column: Column, row: unknown): string[] {
  if (DERIVED.test(column)) return [];
  const names = namesOf(column);
  const id = typeof row === "string" ? row : undefined;
  return [
    ...new Set(
      differences(whole, said, "", [])
        .filter((place) => !isTold(place, names, id))
        .map(({ path }) => path),
    ),
  ];
}
