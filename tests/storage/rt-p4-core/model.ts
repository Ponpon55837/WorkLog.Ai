/**
 * Red team of 0202424e. The reference answer: a copy of a row is its content and the SET of edits it was made knowing.
 * A file's copy replaces the one here only where its set holds every edit of this one. Nothing here reads a count, a
 * time or the product.
 */
export type Letter = { edit: number } | { from: number; to: number; merge: boolean };
export interface Copy {
  content: string;
  knows: ReadonlySet<string>;
}
export type Answer = "add" | "alike" | "take" | "keep" | "newer_content" | "both_changed";

export const within = <T>(left: ReadonlySet<T>, right: ReadonlySet<T>) => [...left].every((one) => right.has(one));
export const union = <T>(left: ReadonlySet<T>, right: ReadonlySet<T>) => new Set([...left, ...right]);

export function bringCopy(here: Copy | undefined, file: Copy, merge: boolean): { next: Copy; answer: Answer } {
  if (!here) return { next: file, answer: "add" };
  if (here.content === file.content)
    return { next: { ...here, knows: union(here.knows, file.knows) }, answer: "alike" };
  if (within(here.knows, file.knows) && !within(file.knows, here.knows))
    return merge ? { next: here, answer: "newer_content" } : { next: file, answer: "take" };
  if (within(file.knows, here.knows) && !within(here.knows, file.knows)) return { next: here, answer: "keep" };
  return { next: here, answer: "both_changed" };
}

export function alphabet(computers: number, withMerge: boolean): Letter[] {
  const all = Array.from({ length: computers }, (_, i) => i);
  return [
    ...all.map((edit) => ({ edit })),
    ...(withMerge ? [false, true] : [false]).flatMap((merge) =>
      all.flatMap((from) => all.filter((to) => to !== from).map((to) => ({ from, to, merge }))),
    ),
  ];
}
/** Every history of `steps` letters, one of those that only name the computers otherwise. */
export function* histories(letters: readonly Letter[], steps: number, computers: number): Generator<Letter[]> {
  const total = letters.length ** steps;
  const named = (letter: Letter) => ("edit" in letter ? [letter.edit] : [letter.from, letter.to]);
  for (let code = 0; code < total; code += 1) {
    const history: Letter[] = [];
    for (let rest = code, i = 0; i < steps; i += 1, rest = Math.floor(rest / letters.length))
      history.push(letters[rest % letters.length]!);
    const order = [...new Set(history.flatMap(named))];
    if (order.every((name, i) => name === i) && order.length <= computers) yield history;
  }
}
export const spell = (history: readonly Letter[]) =>
  history
    .map((l) => ("edit" in l ? `改${"ABC"[l.edit]}` : `${"ABC"[l.from]}→${"ABC"[l.to]}${l.merge ? "(只新增)" : ""}`))
    .join(" ");
