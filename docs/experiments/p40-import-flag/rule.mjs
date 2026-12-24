// The import of the last round with the flag: the vectors decide each row, then `settle` holds or frees rows, which gives
// no version. The rules of the last round stay for the controls; they never set the flag.
import { flag, pending } from "./lab.mjs";

// Not a static import: that would load it before the hooks.
const { PICKS: PAST, RULES: PAST_RULES, importFile: pastImport } = await import("../p40-import-rule/rule.mjs");

export const RULES = {
  ...PAST_RULES,
  /** The held rows of this computer are told: they are its list of open questions. */
  flag: { flag: true, pending: true },
  /** The same writes, with the held rows not counted as told. */
  "flag, silent": { flag: true },
};
const HELD = "held by an active replacement";
/** The answers of the last round go to rows two computers wrote; a held row is answered by an ordinary edit. */
const others = (pick) => (listed) => pick(new Map([...listed].filter(([, { why }]) => why !== HELD)));
export const PICKS = Object.fromEntries(Object.entries(PAST).map(([name, pick]) => [name, others(pick)]));

export const importFile = (machine, file, options = {}) =>
  options.dry ? importOnce(machine, file, options) : flag.given(machine.store.db, file, options.choices, () => importOnce(machine, file, options));
function importOnce(machine, file, options) {
  const { rule = RULES.flag } = options;
  if (!rule.flag) return pastImport(machine, file, options);
  const outcome = pastImport(machine, file, { ...options, off: ["overruled", "keepLocalVerdict"] });
  if (rule.pending)
    for (const [id, heads] of pending(machine.store.db)) {
      const key = `knowledge ${id}`;
      if (!outcome.listed.has(key)) outcome.listed.set(key, { why: HELD, cause: heads.map((head) => `knowledge ${head}`) });
    }
  return outcome;
}
