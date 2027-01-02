const CHROMIUM_COUNT_CAP = 3;

export interface PressSubject {
  on: unknown;
  record?: string;
}

interface PressRun {
  downs: readonly PressSubject[];
  count: number;
  first?: PressSubject;
  pressed: boolean;
}

export const NO_PRESSES: PressRun = { downs: [], count: 0, pressed: false };

export function isSameSubject(one: PressSubject | undefined, other: PressSubject | undefined): boolean {
  return one?.on === other?.on && one?.record === other?.record;
}

export function pointAt(run: PressRun, subject: PressSubject): PressRun {
  return { ...run, downs: [...run.downs, subject] };
}

/** `count` is the browser's: its run also holds the presses on a button that is off, which only `downs` has seen. */
export function startPress({ downs, count: last, first }: PressRun, count: number): PressRun {
  return {
    downs: count > 1 ? downs : downs.slice(-1),
    count,
    first: count >= CHROMIUM_COUNT_CAP && last >= CHROMIUM_COUNT_CAP ? first : downs.at(-Math.max(1, count)),
    pressed: true,
  };
}

export function isClickMeant(
  { pressed, first }: PressRun,
  { isTrusted, detail }: Pick<MouseEvent, "isTrusted" | "detail">,
  subject: PressSubject,
): boolean {
  return !isTrusted || detail === 0 || !pressed || !first || isSameSubject(subject, first);
}
