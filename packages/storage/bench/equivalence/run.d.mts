export declare function pendingEntries(
  ledger: Record<string, { pending?: boolean; phase?: number }>,
  phase: number,
): string[];
