/**
 * The links of one pair of Sessions (P, S) on two computers, as a small model that shares no code with the product.
 * `RULES` holds the rule in force and the wrong ones that were tried; `firstViolations` walks every history up to a length.
 */
export type Machine = 0 | 1;
export type Direction = "PS" | "SP";
export type Relation = "continues" | "related";

export interface ModelLink {
  readonly direction: Direction;
  readonly relation: Relation;
  readonly source: "web" | "agent";
  readonly decided: boolean;
  readonly removed: boolean;
  /** The version time: of the decision, else of the creation. */
  readonly at: number;
}

export type Write =
  | {
      readonly kind: "set";
      readonly source: "web" | "agent";
      readonly direction: Direction;
      readonly relation: Relation;
    }
  | { readonly kind: "remove" }
  | { readonly kind: "finalize"; readonly direction: Direction; readonly relation: Relation };

export type Step =
  | (Write & { readonly on: Machine })
  | { readonly kind: "delete"; readonly on: Machine }
  /** `partial`: the project of only one of the two Sessions is chosen, so the file's link is not taken. */
  | { readonly kind: "import"; readonly on: Machine; readonly partial: boolean };

/** Rows of the pair on one computer: at most one under a rule that keys by the pair. "gone": a Session was deleted. */
export type PairState = readonly ModelLink[] | "gone";

export interface Rule {
  readonly write: (rows: readonly ModelLink[], write: Write, now: number) => readonly ModelLink[];
  readonly import: (rows: readonly ModelLink[], file: readonly ModelLink[]) => readonly ModelLink[];
}

const byText = (left: ModelLink, right: ModelLink): number => {
  const text = (link: ModelLink) => `${link.direction} ${link.relation} ${link.source}`;
  return text(left) < text(right) ? -1 : Number(text(left) > text(right));
};

type Order = (left: ModelLink, right: ModelLink) => number;
const removedFirst: Order = (left, right) => Number(left.removed) - Number(right.removed) || byText(left, right);
const later: Order = (left, right) => left.at - right.at || removedFirst(left, right);

/** decided > automatic; decided: the later; automatic: the earlier; then removed. */
const inForce: Order = (left, right) =>
  Number(left.decided) - Number(right.decided) ||
  (left.decided ? left.at - right.at : right.at - left.at) ||
  removedFirst(left, right);
const webOverAgent: Order = (left, right) =>
  Number(left.source === "web") - Number(right.source === "web") || later(left, right);
const laterAutomatic: Order = (left, right) => Number(left.decided) - Number(right.decided) || later(left, right);

/** One row per pair, kept as the maximum of `order`. `advance`: a decision is dated after the row it replaces. */
function keyedByPair(order: Order, { advance = true, automaticAdvances = true } = {}): Rule {
  const max = (rows: readonly ModelLink[], candidate: ModelLink) =>
    rows.length === 0 || order(candidate, rows[0]!) > 0 ? [candidate] : rows;
  return {
    write: (rows, write, now) => {
      const stored = rows[0];
      const next = stored ? Math.max(now, stored.at + 1) : now;
      const at = advance ? next : now;
      if (write.kind === "remove") {
        return stored && !stored.removed ? max(rows, { ...stored, removed: true, decided: true, at }) : rows;
      }
      const { direction, relation } = write;
      if (write.kind === "finalize") {
        const source = "agent";
        const time = automaticAdvances ? next : now;
        return max(rows, { direction, relation, source, decided: false, removed: false, at: time });
      }
      // The same decision sent again is no new one.
      const same = stored && !stored.removed && stored.decided;
      if (same && stored.direction === direction && stored.relation === relation) return rows;
      return max(rows, { direction, relation, source: write.source, decided: true, removed: false, at });
    },
    import: (rows, file) => file.reduce(max, rows),
  };
}

/** The rule before this one: a row per direction, written over by a finalize; an import takes the later row. */
const PER_DIRECTION: Rule = {
  write: (rows, write, now) => {
    const live = rows.filter((row) => !row.removed);
    const removed = (row: ModelLink) => (row.removed ? row : { ...row, removed: true, at: now });
    if (write.kind === "remove") return rows.map(removed);
    if (write.kind === "finalize" && rows.length > 0 && live.length === 0) return rows;
    const { direction, relation } = write;
    const own = rows.find((row) => row.direction === direction);
    const others = rows.filter((row) => row !== own);
    const source = write.kind === "finalize" ? "agent" : write.source;
    if (write.kind === "finalize") {
      if (own?.removed) return rows;
      const same = own?.relation === relation && own.source === source;
      const at = same ? own.at : now;
      return [...others, { direction, relation, source, decided: own?.decided ?? false, removed: false, at }];
    }
    if (live.length === 1 && live[0] === own && own?.relation === relation) return rows;
    return [...others.map(removed), { direction, relation, source, decided: true, removed: false, at: now }];
  },
  import: (rows, file) =>
    file.reduce<readonly ModelLink[]>((kept, row) => {
      const own = kept.find((other) => other.direction === row.direction);
      if (!own) return [...kept, row];
      return later(row, own) > 0 ? kept.map((other) => (other === own ? row : other)) : kept;
    }, rows),
};

export const RULES = {
  "in force": keyedByPair(inForce),
  "R0 before": PER_DIRECTION,
  "R1 time only": keyedByPair(later, { automaticAdvances: false }),
  "R2 web over Agent": keyedByPair(webOverAgent),
  "R3 later automatic wins": keyedByPair(laterAutomatic),
  "R5 no advanced time": keyedByPair(inForce, { advance: false }),
} satisfies Record<string, Rule>;

const DIRECTIONS: readonly Direction[] = ["PS", "SP"];
const RELATIONS: readonly Relation[] = ["continues", "related"];

const LINKS = DIRECTIONS.flatMap((direction) => RELATIONS.map((relation) => ({ direction, relation })));
export const WRITES: readonly Write[] = [
  ...LINKS.flatMap((link) => (["web", "agent"] as const).map((source) => ({ kind: "set", source, ...link }) as const)),
  { kind: "remove" },
  ...LINKS.map((link) => ({ kind: "finalize", ...link }) as const),
];
export const STEPS: readonly Step[] = ([0, 1] as const).flatMap((on): Step[] => [
  ...WRITES.map((write) => ({ ...write, on })),
  { kind: "delete", on },
  { kind: "import", on, partial: false },
  { kind: "import", on, partial: true },
]);

export type World = readonly [PairState, PairState];

export function runStep(rule: Rule, world: World, step: Step, now: number): World {
  const own = world[step.on];
  const other = world[step.on === 0 ? 1 : 0];
  if (own === "gone") return world;
  const next = ((): PairState => {
    if (step.kind === "delete") return "gone";
    if (step.kind !== "import") return rule.write(own, step, now);
    return step.partial || other === "gone" ? own : rule.import(own, other);
  })();
  if (next === own) return world;
  return step.on === 0 ? [next, other] : [other, next];
}

const live = (rows: readonly ModelLink[]) => rows.filter((row) => !row.removed);
const facts = (rows: PairState) => JSON.stringify(rows);
/** What a reader sees of the rows, and whether a person decided it: not when. */
const meaning = (rows: readonly ModelLink[]) =>
  JSON.stringify(rows.map(({ direction, relation, removed, decided }) => [direction, relation, removed, decided]));

/** What `step` broke, in words; undefined when every rule of the pair holds after it. */
function violation(rule: Rule, before: World, step: Step, after: World): string | undefined {
  const [own, had] = [after[step.on], before[step.on]];
  if (own === "gone" || had === "gone") return undefined;
  if (own.length > 1) return "two rows for one pair";
  if (step.kind === "set") {
    const [link] = live(own);
    if (link?.direction !== step.direction || link.relation !== step.relation) return "a decision did not take effect";
  }
  if (step.kind === "remove" && live(own).length > 0) return "a decision did not take effect";
  if (step.kind === "finalize" && had.length > 0 && meaning(own) !== meaning(had)) {
    return had[0]!.decided ? "a finalize changed a decision" : "a finalize sent again changed the link";
  }
  if (step.kind === "import" && had.some((row) => row.decided) && !own[0]!.decided) return "an import undid a decision";
  return undefined;
}

/** Both orders of exchanging files leave both computers with one and the same state. */
function exchangeViolation(rule: Rule, world: World): string | undefined {
  const [a, b] = world;
  if (a === "gone" || b === "gone") return undefined;
  const aFirst = rule.import(a, b);
  const bSecond = rule.import(b, aFirst);
  const bFirst = rule.import(b, a);
  const aSecond = rule.import(a, bFirst);
  const states = new Set([aFirst, bSecond, bFirst, aSecond].map(facts));
  return states.size > 1 ? "the order of imports matters" : undefined;
}

export interface Walk {
  readonly states: number;
  readonly steps: number;
  /** The first history that breaks each rule, shortest first. */
  readonly violations: ReadonlyMap<string, readonly Step[]>;
}

/**
 * Every history of up to `length` steps, breadth first; a state reached twice at one length is walked once. The clock
 * of computer 1 is `skew` off that of computer 0, and a step takes 10.
 */
export function walk(rule: Rule, length: number, skew: number): Walk {
  type Node = { readonly world: World; readonly from?: Node; readonly step?: Step };
  const violations = new Map<string, readonly Step[]>();
  const historyOf = (node: Node | undefined): Step[] => (node?.step ? [...historyOf(node.from), node.step] : []);
  let level: Node[] = [{ world: [[], []] }];
  let [states, steps] = [1, 0];
  for (let depth = 1; depth <= length; depth += 1) {
    const reached = new Map<string, Node>();
    for (const node of level) {
      for (const step of STEPS) {
        steps += 1;
        const world = runStep(rule, node.world, step, 1_000 + depth * 10 + (step.on === 1 ? skew : 0));
        // An unchanged world was judged when it was reached; a decision that changes nothing still has to be in effect.
        const broken = violation(rule, node.world, step, world);
        if (broken && !violations.has(broken)) violations.set(broken, [...historyOf(node), step]);
        const key = facts(world[0]) + facts(world[1]);
        if (reached.has(key)) continue;
        reached.set(key, { world, from: node, step });
        const uneven = exchangeViolation(rule, world);
        if (uneven && !violations.has(uneven)) violations.set(uneven, [...historyOf(node), step]);
      }
    }
    level = [...reached.values()];
    states += level.length;
  }
  return { states, steps, violations };
}
