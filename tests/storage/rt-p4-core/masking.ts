/**
 * A row whose text the computers mask by rules of their own. The question: may a row masked as it is taken in keep the
 * file's vector, or must it count as changed here?
 *
 * The reference answer is the set of edits a copy was made knowing (`model.ts`), here as bits. A mask is nobody's edit.
 * The vector has four bits for each computer.
 */
export interface Row {
  /** The edit that wrote the body, and which of its two secrets are still readable. */
  body: number;
  secrets: number;
  title: number;
  knows: number;
  vector: number;
}
interface Computer {
  /** The secrets the rules here mask. */
  rules: number;
  row: Row | undefined;
}
/**
 * `counted`: a masked row counts as changed here, as 2483ad8be does it. `file`: it has the file's vector.
 * `file, same kept`: and two copies of one vector are one version masked in two ways, so they are no question.
 */
export type Stamp = "counted" | "file" | "file, same kept";
type Step = { kind: "body" | "title" | "rules"; at: number } | { kind: "import"; from: number; to: number };

/** What is counted over all steps of all histories; each with the first shortest history. */
export const WRONGS = [
  /** An edit went, or was passed over, and nobody was told. */
  "edit lost",
  /** Told as changed on both computers though one copy was made knowing all of the other. */
  "asked untruly",
  /** The rules here let a text stand that the file's computer masks, and it went without a word. */
  "text masked by a taken copy",
] as const;
export type Wrong = (typeof WRONGS)[number];
export interface Tally {
  steps: number;
  asked: number;
  blocked: number;
  wrong: Record<Wrong, { count: number; shortest: string }>;
}

const BOTH = 3;
const within = (left: number, right: number) => (left & ~right) === 0;
const countAt = (vector: number, computer: number) => (vector >> (4 * computer)) & 15;
const plusOne = (vector: number, computer: number) => vector + (1 << (4 * computer));
function covers(left: number, right: number, computers: number): boolean {
  for (let i = 0; i < computers; i += 1) if (countAt(left, i) < countAt(right, i)) return false;
  return true;
}
function join(left: number, right: number, computers: number): number {
  let joined = 0;
  for (let i = 0; i < computers; i += 1) joined |= Math.max(countAt(left, i), countAt(right, i)) << (4 * i);
  return joined;
}
const spell = (steps: readonly Step[]) =>
  steps
    .map((step) =>
      step.kind === "import"
        ? `${"ABC"[step.from]}→${"ABC"[step.to]}`
        : `${"ABC"[step.at]}:${{ body: "內文", title: "標題", rules: "更新遮蔽規則" }[step.kind]}`,
    )
    .join(" ");

function stepsOf(computers: number, upgrades: boolean): Step[] {
  const all = Array.from({ length: computers }, (_, at) => at);
  return [
    ...(["body", "title", ...(upgrades ? (["rules"] as const) : [])] as const).flatMap((kind) =>
      all.map((at) => ({ kind, at })),
    ),
    ...all.flatMap((from) => all.filter((to) => to !== from).map((to) => ({ kind: "import" as const, from, to }))),
  ];
}

/**
 * Every history of `depth` steps. `rules` are the secrets each computer masks at first; only A has the row. With
 * `upgrades` a computer may come to mask both on the way.
 */
export function walkMasking(rules: readonly number[], depth: number, stamp: Stamp, upgrades: boolean): Tally {
  const computers = rules.length;
  const steps = stepsOf(computers, upgrades);
  const path: Step[] = [];
  const tally: Tally = {
    steps: 0,
    asked: 0,
    blocked: 0,
    wrong: Object.fromEntries(WRONGS.map((name) => [name, { count: 0, shortest: "" }])) as Tally["wrong"],
  };
  const note = (name: Wrong) => {
    const had = tally.wrong[name];
    had.count += 1;
    const text = `遮蔽規則 ${rules.join("/")}：${spell(path)}`;
    if (!had.shortest || path.length < had.shortest.split("：")[1]!.split(" ").length) had.shortest = text;
  };

  function edited(state: readonly Computer[], step: Exclude<Step, { kind: "import" }>): Computer | undefined {
    const { rules: masks, row } = state[step.at]!;
    // An upgrade masks what is stored, and the triggers count that.
    if (step.kind === "rules") {
      if (masks === BOTH) return undefined;
      return {
        rules: BOTH,
        row: row && (row.secrets ? { ...row, secrets: 0, vector: plusOne(row.vector, step.at) } : row),
      };
    }
    if (!row) return undefined;
    const edit = path.length;
    const next = { ...row, knows: row.knows | (1 << edit), vector: plusOne(row.vector, step.at) };
    return {
      rules: masks,
      row: step.kind === "title" ? { ...next, title: edit } : { ...next, body: edit, secrets: BOTH & ~masks },
    };
  }

  function taken(here: Computer, file: Row, to: number): Row {
    const secrets = file.secrets & ~here.rules;
    const masked = secrets !== file.secrets;
    const { row } = here;
    const stored = (vector: number): Row => ({
      ...file,
      secrets,
      vector: masked && stamp === "counted" ? plusOne(vector, to) : vector,
    });
    if (!row) return stored(file.vector);
    if (row.body === file.body && row.title === file.title && row.secrets === secrets) {
      if (masked && stamp === "counted") return row;
      return { ...row, knows: row.knows | file.knows, vector: join(row.vector, file.vector, computers) };
    }
    const [newer, older] = [covers(file.vector, row.vector, computers), covers(row.vector, file.vector, computers)];
    if (newer && !older) {
      if (masked) {
        tally.blocked += 1;
        return row;
      }
      if (!within(row.knows, file.knows)) note("edit lost");
      if (row.body === file.body && !within(row.secrets, secrets)) note("text masked by a taken copy");
      return stored(file.vector);
    }
    if (older && !newer) {
      if (!within(file.knows, row.knows)) note("edit lost");
      return row;
    }
    if (newer && older && stamp === "file, same kept") {
      if (row.knows !== file.knows) note("edit lost");
      return row;
    }
    tally.asked += 1;
    if (within(file.knows, row.knows) || within(row.knows, file.knows)) note("asked untruly");
    return row;
  }

  function walk(state: readonly Computer[]): void {
    if (path.length === depth) return;
    for (const step of steps) {
      path.push(step);
      let next: Computer[] | undefined;
      if (step.kind === "import") {
        const file = state[step.from]!.row;
        if (file) {
          next = [...state];
          next[step.to] = { rules: state[step.to]!.rules, row: taken(state[step.to]!, file, step.to) };
        }
      } else {
        const at = edited(state, step);
        if (at) {
          next = [...state];
          next[step.at] = at;
        }
      }
      // A step that says nothing here leaves a shorter history, which is walked as such.
      if (next) {
        tally.steps += 1;
        walk(next);
      }
      path.pop();
    }
  }
  walk(
    rules.map((masks, i) => ({
      rules: masks,
      row: i === 0 ? { body: 0, secrets: BOTH & ~masks, title: 0, knows: 1, vector: 1 } : undefined,
    })),
  );
  return tally;
}
