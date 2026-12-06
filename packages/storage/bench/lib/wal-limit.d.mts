export const MIB: number;
export function walBytes(databasePath: string): number;
export function isBusyError(error: unknown): boolean;
export function startPeer(): { call(op: string, extra?: Record<string, unknown>): Promise<void>; stop(): void };
export interface LargeTransactionWrite {
  label: string;
  ms: number;
  walMiB: number;
}
export interface CheckpointFrames {
  busy: number;
  totalFrames: number;
  backfilledFrames: number;
}
export interface LargeTransactionResult {
  scenario: string;
  bigMiB: number;
  limitMiB: number;
  busy: number;
  writes: LargeTransactionWrite[];
  journalSizeLimit: number;
  largeTransactionMs: number;
  walAfterLargeMiB: number;
  checkpointAfterLarge: CheckpointFrames;
  checkpointAfterRelease?: CheckpointFrames;
  walJudgedMiB: number;
  withinLimit: boolean;
}
export function largeTransactionScenario(options: {
  Store: new (databasePath: string) => unknown;
  directory: string;
  bigMiB: number;
  limitBytes: number;
  peerHolds: boolean;
  writerLimit?: number;
}): Promise<LargeTransactionResult>;
