export declare const LEDGER_EPOCH: string;
export declare function checkWorkLedgers(
  repo: string,
  options?: { epoch?: string },
): Promise<{ problems: string[]; summaries: string[] }>;
