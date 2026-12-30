/**
 * Histories of one Session with drawings, walked through the product: one project per history. The reference answer
 * keeps, for the title and for each place of the drawings, what it says and the set of edits it was made knowing. It
 * reads no count, and knows no rule of the product but this: what a copy says goes, or the other copy stays out, only
 * where the one that stays was made knowing it, or somebody is told in that import.
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { newVersionAuthor } from "../../../packages/storage/src/row-versions.js";
import { importAsking } from "../../helpers/import-choices.js";
import { within } from "./model.js";
import { base, DIAGRAM, openPc, type Pc } from "./world.js";

/** `title`; draw the first place anew, draw it `alike` on every computer; take all out; a second drawing; void or restore. */
export const EDITS = ["title", "draw", "alike", "out", "second", "void"] as const;
export type Edit = (typeof EDITS)[number];
export type DrawingStep = { edit: Edit; at: number } | { from: number; to: number };
const EDIT_NAMES: Record<Edit, string> = {
  title: "改標題",
  draw: "重畫",
  alike: "畫成同一張",
  out: "拿掉",
  second: "加第二張",
  void: "作廢或還原",
};
export const spellDrawings = (steps: readonly DrawingStep[]) =>
  steps
    .map((s) => ("edit" in s ? `${"ABC"[s.at]}${EDIT_NAMES[s.edit]}` : `${"ABC"[s.from]}→${"ABC"[s.to]}`))
    .join(" · ");

function lettersOf(computers: number): DrawingStep[] {
  const all = Array.from({ length: computers }, (_, at) => at);
  return [
    ...EDITS.flatMap((edit) => all.map((at) => ({ edit, at }))),
    ...all.flatMap((from) => all.filter((to) => to !== from).map((to) => ({ from, to }))),
  ];
}

/** Longer histories by chance, about half of the steps an import; the same `seed` gives the same ones. */
export function randomDrawings(computers: number, steps: number, count: number, seed: number): DrawingStep[][] {
  const letters = lettersOf(computers);
  const [edits, imports] = [letters.filter((s) => "edit" in s), letters.filter((s) => !("edit" in s))];
  let state = seed;
  const next = (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  const pick = (from: readonly DrawingStep[]) => from[next(from.length)]!;
  return Array.from({ length: count }, () =>
    Array.from({ length: steps }, () => pick(next(2) === 0 ? edits : imports)),
  );
}

export function drawingHistories(computers: number, steps: number): DrawingStep[][] {
  const letters = lettersOf(computers);
  return Array.from({ length: letters.length ** steps }, (_, code) => {
    const history: DrawingStep[] = [];
    for (let rest = code, i = 0; i < steps; i += 1, rest = Math.floor(rest / letters.length))
      history.push(letters[rest % letters.length]!);
    return history;
  }).filter((history) => {
    // Histories that only name the computers otherwise are one, and one that ends in an edit says nothing new.
    const order = [...new Set(history.flatMap((s) => ("edit" in s ? [s.at] : [s.from, s.to])))];
    return order.every((name, i) => name === i) && !("edit" in history.at(-1)!);
  });
}

/** One Session of one computer: its title and its two places, by what they say. */
interface Shown {
  title: string;
  places: Array<{ id: string; text: string } | undefined>;
}
type Known = Array<Set<string>>;
export interface DrawingWalk {
  histories: number;
  imports: number;
  told: number;
  /** Sessions somebody was asked about, by what the edits say: made apart, each ahead at a part of its own, or in order. */
  asked: { apart: number; crossed: number; untrue: number };
  wrong: Array<{ kind: string; steps: number; text: string }>;
}
const AT = "2026-03-01T00:00:00.000Z";
const FILE_ROWS = 30;
let walks = 0;

const drawing = (title: string) => ({ kind: "architecture", formatVersion: 1, title, source: DIAGRAM(title) });

function draw(pc: Pc, root: string, key: string, title: string, drawn: readonly string[]): void {
  const done = pc.store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title,
    summary: "S.",
    changedFiles: [],
    startedAt: AT,
    completedAt: AT,
    verification: { status: "in_progress" },
    diagrams: drawn.map(drawing),
  } as never);
  if (done.outcome !== "finalized") throw new Error(JSON.stringify(done));
}

function read(pc: Pc): Map<string, Shown> {
  const out = new Map<string, Shown>();
  for (const { p, title } of pc.db.prepare("SELECT project_id AS p, title FROM sessions").all() as Array<{
    p: string;
    title: string;
  }>)
    out.set(p, { title, places: [undefined, undefined] });
  for (const { p, id, title, voided, key } of pc.db
    .prepare(
      "SELECT project_id AS p, id, title, voided_at IS NOT NULL AS voided, idempotency_key AS key FROM session_diagrams",
    )
    .all() as Array<{ p: string; id: string; title: string; voided: number; key: string }>)
    out.get(p)!.places[Number(key.at(-1))] = { id, text: voided ? `${title} (void)` : title };
  return out;
}
const partsOf = ({ title, places }: Shown) => [title, ...places.map((place) => place?.text ?? "nothing")];
const PART_NAMES = ["標題", "第一張圖", "第二張圖"];

export function walkDrawings(all: readonly DrawingStep[][], computers: number): DrawingWalk {
  const source = join(base, `drawings-${(walks += 1)}`);
  copyFileSync(join(base, "template.sqlite"), source);
  const maker = openPc("A", source, "");
  maker.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  const projects = all.map((_, i) => {
    const root = join(base, "drawn", String(i));
    const { id } = maker.store.addProject(`F${i}`, root);
    maker.store.updateProject(id, { status: "tracked" });
    draw(maker, root, `one-${i}`, "T0", ["D0"]);
    const session = String(maker.db.prepare("SELECT id FROM sessions WHERE project_id = ?").get(id)!.id);
    return { id, root, session, key: `one-${i}` };
  });
  maker.store.close();
  const pcs = Array.from({ length: computers }, (_, i) => {
    copyFileSync(source, `${source}.${i}`);
    const pc = openPc("ABC"[i]!, `${source}.${i}`, "");
    if (i > 0) pc.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
    return pc;
  });
  const knows = pcs.map(() => projects.map((): Known => PART_NAMES.map(() => new Set(["0"]))));
  const out: DrawingWalk = {
    histories: all.length,
    imports: 0,
    told: 0,
    asked: { apart: 0, crossed: 0, untrue: 0 },
    wrong: [],
  };
  const off = new Set<number>();
  const note = (i: number, step: number, kind: string, text: string) => {
    if (off.has(i)) return;
    off.add(i);
    out.wrong.push({ kind, steps: step + 1, text: `${spellDrawings(all[i]!.slice(0, step + 1))} ⇒ ${text}` });
  };

  function edit(i: number, step: number, { edit: what, at }: Extract<DrawingStep, { edit: Edit }>, now: Shown) {
    const [pc, project, own] = [pcs[at]!, projects[i]!, knows[at]![i]!];
    const [first, second] = now.places.map((place) => place?.text.replace(" (void)", ""));
    const drawn = (...titles: Array<string | undefined>) =>
      draw(
        pc,
        project.root,
        project.key,
        now.title,
        titles.filter((title) => title !== undefined),
      );
    if (what === "title") pc.store.updateSessionTitle({ sessionId: project.session, title: `T${step + 1}${pc.name}` });
    else if (what === "draw") drawn(`D${step + 1}${pc.name}`, second);
    else if (what === "alike") drawn("Alike", second);
    else if (what === "out") drawn();
    else if (what === "second") drawn(first ?? "D0", `E${step + 1}${pc.name}`);
    else if (now.places[0])
      pc.store.setDiagramVoid({
        diagramId: now.places[0].id,
        voided: !now.places[0].text.endsWith("(void)"),
        reason: "R",
      });
    // Two computers that draw the same made one edit: nothing of either is missing in the other.
    return { own, name: what === "alike" ? "alike" : `${pc.name}${step + 1}` };
  }

  function judge(i: number, step: number, to: number, from: number, [was, theirs, now]: Shown[], listed: Set<string>) {
    const [mine, others] = [knows[to]![i]!, knows[from]![i]!];
    const [a, b, c] = [partsOf(was!), partsOf(theirs!), partsOf(now!)];
    const session = listed.has(projects[i]!.session);
    const drawn = [was!, theirs!].flatMap(({ places }) => places.map((place) => place?.id));
    if (session || drawn.some((id) => id !== undefined && listed.has(id))) {
      const parts = PART_NAMES.map((_, part) => part).filter((part) => a[part] !== b[part]);
      const ahead = new Set(
        parts.map((part) =>
          within(mine[part]!, others[part]!) ? "file" : within(others[part]!, mine[part]!) ? "here" : "apart",
        ),
      );
      out.asked[ahead.has("apart") ? "apart" : ahead.size > 1 ? "crossed" : "untrue"] += 1;
    }
    PART_NAMES.forEach((name, part) => {
      const ids = part === 0 ? [] : [was!.places[part - 1]?.id, theirs!.places[part - 1]?.id];
      const told = session || ids.some((id) => id !== undefined && listed.has(id));
      if (told) out.told += 1;
      if (a[part] === b[part]) {
        if (c[part] !== a[part]) note(i, step, "兩邊相同卻變了", `${name} ${a[part]} → ${c[part]}`);
        // While the Session is asked about, nothing of the file's is taken, a part that says the same included: its edit is
        // still the other computer's alone, and is asked about where that one is met.
        if (!session) mine[part] = new Set([...mine[part]!, ...others[part]!]);
      } else if (c[part] === b[part]) {
        if (!told && !within(mine[part]!, others[part]!))
          note(i, step, "無聲蓋掉本機的修改", `${name} ${a[part]} → ${b[part]}`);
        mine[part] = new Set(others[part]);
      } else if (c[part] !== a[part]) note(i, step, "兩邊都沒有的內容", `${name} ${a[part]}、${b[part]} → ${c[part]}`);
      else if (!told && !within(others[part]!, mine[part]!))
        note(i, step, "無聲丟掉檔案的修改", `${name} 檔案 ${b[part]}，本機留 ${a[part]}`);
    });
  }

  for (let step = 0; step < all[0]!.length; step += 1) {
    const before = pcs.map(read);
    const groups = new Map<string, number[]>();
    const made: Array<{ i: number; at: number; own: Known; name: string }> = [];
    all.forEach((history, i) => {
      const letter = history[step]!;
      if ("edit" in letter) {
        made.push({ i, at: letter.at, ...edit(i, step, letter, before[letter.at]!.get(projects[i]!.id)!) });
        return;
      }
      const key = `${letter.from}${letter.to}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    });
    const edited = pcs.map(read);
    for (const { i, at, own, name } of made) {
      const id = projects[i]!.id;
      const [was, now] = [partsOf(before[at]!.get(id)!), partsOf(edited[at]!.get(id)!)];
      was.forEach((text, part) => {
        if (text !== now[part]) own[part]!.add(name);
      });
    }
    for (const [key, members] of groups) {
      const [from, to] = [Number(key[0]), Number(key[1])];
      // An import lists a hundred rows by name, so a file holds fewer Sessions than that.
      for (let start = 0; start < members.length; start += FILE_ROWS) {
        const part = members.slice(start, start + FILE_ROWS);
        const file = pcs[from]!.store.exportProjectData({ projectIds: part.map((i) => projects[i]!.id) });
        const result = importAsking(pcs[to]!.store, { bundle: file, strategy: "newer-wins" });
        if (result.conflictDetailsTruncated) throw new Error("Too many rows to tell by name.");
        out.imports += part.length;
        const listed = new Set(result.conflictDetails.map(({ id }) => id));
        const after = read(pcs[to]!);
        for (const i of part) {
          const { id } = projects[i]!;
          judge(i, step, to, from, [edited[to]!.get(id)!, edited[from]!.get(id)!, after.get(id)!], listed);
        }
        if (importAsking(pcs[to]!.store, { bundle: file, strategy: "newer-wins" }).changed)
          out.wrong.push({
            kind: "重送仍寫入",
            steps: step + 1,
            text: part.map((i) => spellDrawings(all[i]!.slice(0, step + 1))).join(" | "),
          });
      }
    }
  }
  for (const pc of pcs) pc.store.close();
  return out;
}
