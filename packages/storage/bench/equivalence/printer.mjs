/** The only way harness output reaches a terminal: case names from the registry and integers, nothing else. */
/**
 * A cell is an integer, or a word of the closed list `words` (the endpoint grid's states and reasons).
 * @param {{ columns: string[], rows: Array<{ name: string, cells: Array<number | string> }>, allowedNames: Iterable<string>, words?: Iterable<string> }} input
 * @returns {string}
 */
export function formatTable({ columns, rows, allowedNames, words = [] }) {
  const allowed = new Set(allowedNames);
  const closedWords = new Set(words);
  const header = ["case", ...columns];
  const lines = [];
  const widths = header.map((name) => name.length);
  const body = rows.map((row) => {
    if (typeof row.name !== "string" || !allowed.has(row.name))
      throw new Error("The printer refuses a name that is not a registered case.");
    if (row.cells.length !== columns.length) throw new Error("The printer needs one cell per column.");
    const cells = row.cells.map((cell) => {
      if (typeof cell === "string" && closedWords.has(cell)) return cell;
      if (typeof cell === "string" || !Number.isSafeInteger(cell))
        throw new Error("The printer refuses a cell that is not an integer or a word of the closed list.");
      return cell < 0 ? "-" : String(cell);
    });
    cells.forEach((cell, index) => {
      widths[index + 1] = Math.max(widths[index + 1], cell.length);
    });
    widths[0] = Math.max(widths[0], row.name.length);
    return [row.name, ...cells];
  });
  const render = (/** @type {string[]} */ cells) =>
    cells.map((cell, index) => (index === 0 ? cell.padEnd(widths[0]) : cell.padStart(widths[index]))).join("  ");
  lines.push(render(header), ...body.map(render));
  return lines.join("\n");
}

/** A single `label: integer` line for the totals footer. */
/**
 * @param {Record<string, number>} totals
 * @returns {string}
 */
export function formatTotals(totals) {
  return Object.entries(totals)
    .map(([label, value]) => {
      if (!/^[a-z][a-zA-Z0-9_]*$/.test(label)) throw new Error("The printer refuses an unexpected label.");
      if (!Number.isSafeInteger(value)) throw new Error("The printer refuses a total that is not an integer.");
      return `${label}: ${value}`;
    })
    .join("   ");
}
