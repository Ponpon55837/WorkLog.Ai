export declare function checkWorkBaseline(
  base: unknown,
  head: unknown,
  clock?: { version: string; today: string },
): Promise<string[]>;
