import {
  anyCell,
  enumCell,
  integerCell,
  listCell,
  nullableCell,
  objectCell,
  recordCell,
  textCell,
  trueCell,
  type Cell,
} from "../../packages/core/src/index.js";

/** A cell of random parts, with what was drawn and a value it takes. */
export interface DrawnCell {
  cell: Cell<unknown>;
  drawn: ReadonlySet<string>;
  sample: () => unknown;
}

type Random = () => number;

const pick = <T>(random: Random, from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
const KEYS = ["a", "b", "c"] as const;
const ENUMS = [["passed", "failed"], ["", "x"], ["null", "0"], ["1"]] as const;
/** Numbers as a text can write them, whole or not, up to and beyond what JavaScript counts exactly. */
const NUMBERS = ["0", "1", "1.0", "1e2", "1.5", "-1", "-0.5", "9007199254740991", "-9007199254740991"];
const BEYOND = ["9007199254740992", "-9007199254740992", "9223372036854775808", "1e300", "1e999"];
/** A number in place of its text, which `textOf` writes: `JSON.stringify` has one form for 1 and 1.0. */
const WRITTEN = [...NUMBERS, ...BEYOND].map((number) => `number:${number}`);
/** Every type of JSON, and the texts an enumeration is taken for. */
const ODD: readonly unknown[] = [
  ...[null, true, false, "", "null", "0", "passed", [], [null], [1], {}, { a: null }],
  ...WRITTEN,
];

export const textOf = (value: unknown): string => JSON.stringify(value).replace(/"number:([^"]*)"/gu, "$1");

const LEAVES: ReadonlyArray<(random: Random) => [string, Cell<unknown>, unknown]> = [
  () => ["text", textCell(), "text"],
  (random) => ["integer", integerCell, `number:${pick(random, ["0", "1", "1.0", "1e2", "9007199254740991"])}`],
  () => ["true", trueCell, true],
  () => ["any", anyCell(), { odd: [1] }],
  (random) => {
    const values = pick(random, ENUMS);
    return ["enum", enumCell(values), pick(random, values)];
  },
];

export function drawCell(random: Random, depth = 3): DrawnCell {
  const shape = depth === 0 ? "leaf" : pick(random, ["leaf", "list", "object", "object", "record", "nullable"]);
  if (shape === "leaf") {
    const [name, cell, value] = pick(random, LEAVES)(random);
    return { cell, drawn: new Set([name]), sample: () => value };
  }
  if (shape === "object") return drawObject(random, depth);
  const inner = drawCell(random, depth - 1);
  const drawn = new Set([
    shape,
    ...[...inner.drawn].map((name) => (shape === "nullable" ? name : `${shape} > ${name}`)),
  ]);
  if (shape === "nullable") {
    return { cell: nullableCell(inner.cell), drawn, sample: () => (random() < 0.3 ? null : inner.sample()) };
  }
  const items = () => Array.from({ length: Math.floor(random() * 3) }, inner.sample);
  return shape === "list"
    ? { cell: listCell(inner.cell), drawn, sample: items }
    : { cell: recordCell(inner.cell), drawn, sample: () => ({ ...items() }) };
}

function drawObject(random: Random, depth: number): DrawnCell {
  const parts = KEYS.flatMap((key) => {
    const role = pick(random, ["required", "optional", "none"] as const);
    return role === "none" ? [] : [{ key, role, ...drawCell(random, depth - 1) }];
  });
  const cellsOf = (role: string) =>
    Object.fromEntries(parts.flatMap((part) => (part.role === role ? [[part.key, part.cell] as const] : [])));
  return {
    cell: objectCell(cellsOf("required"), cellsOf("optional")),
    drawn: new Set(["object", ...parts.flatMap(({ role, drawn }) => [...drawn].map((name) => `${role} > ${name}`))]),
    sample: () =>
      Object.fromEntries(
        parts.flatMap(({ key, role, sample }) =>
          role === "required" || random() < 0.6 ? [[key, sample()] as const] : [],
        ),
      ),
  };
}

/** `value` with one of its parts, at any depth, put in another's place, taken away or added. */
export function oneOffAtRandom(random: Random, value: unknown): unknown {
  if (typeof value !== "object" || value === null || random() < 0.2) return pick(random, ODD);
  if (Array.isArray(value)) {
    const at = Math.floor(random() * (value.length + 1));
    return Object.assign([...value], { [at]: oneOffAtRandom(random, value[at]) });
  }
  const key = pick(random, KEYS);
  const { [key]: part, ...rest } = value as Record<string, unknown>;
  return random() < 0.3 ? rest : { ...rest, [key]: oneOffAtRandom(random, part) };
}
