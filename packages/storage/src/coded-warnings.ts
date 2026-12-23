/** One warning of a write: a code for a receipt of bounded size, and the sentence REST and the Web read. */
export type CodedWarning<Code extends string> = readonly [code: Code, text: string];

/** The two fields of a result that say the same warnings, in one order; nothing when there is none. */
export function codedWarnings<Code extends string>(
  warnings: ReadonlyArray<CodedWarning<Code>>,
): { warnings?: string[]; warningCodes?: Code[] } {
  if (warnings.length === 0) return {};
  return { warnings: warnings.map(([, text]) => text), warningCodes: warnings.map(([code]) => code) };
}
