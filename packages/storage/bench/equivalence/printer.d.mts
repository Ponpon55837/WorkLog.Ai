export declare function formatTable(input: {
  columns: string[];
  rows: Array<{ name: string; cells: number[] }>;
  allowedNames: Iterable<string>;
}): string;
export declare function formatTotals(totals: Record<string, number>): string;
