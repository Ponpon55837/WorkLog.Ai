/**
 * Why a ledger may not key a statement by `text` (red team statfree 2, L-3). The ledgers and the read probe key a
 * statement by its text with each whitespace run made one space. That keeps the meaning everywhere but in two places: a
 * `--` comment, which swallows what a joined line puts after it, and a quoted string or name, whose value changes. With
 * neither in the text, two statements with one key differ only in whitespace between tokens, so they are one statement.
 */
export function ledgerKeyProblems(text: string): string[] {
  const problems: string[] = [];
  if (text.includes("--")) problems.push("has a -- comment");
  for (const [quoted] of text.matchAll(/'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]/g)) {
    if (/\s/.test(quoted)) problems.push(`has whitespace inside ${quoted}`);
  }
  return problems;
}
