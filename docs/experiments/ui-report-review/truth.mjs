// The independent truth of both questions: it names each case by its story and never reads formula.mjs or the product.

// A source's story is a list of events; "|" is the moment the report started to be read.
export const STORIES = {
  untouched: "|",
  "edited before": "e|",
  "edited after": "|e",
  "edited twice after": "|ee",
  "voided before": "v|",
  "voided after": "|v",
  "voided and restored before": "vr|",
  "voided and restored after": "|vr",
  "voided before, restored after": "v|r",
  "deleted after": "|vd",
  "project paused after": "|p",
  "paused and tracked again": "|pt",
  "edited, then paused": "|ep",
  "voided, then paused": "|vp",
};
/** Truth, from the story's text alone. */
export function truthOf(story, hasRead) {
  const gone = story.includes("d");
  const paused = /p[^t]*$/.test(story);
  const voidedNow = /v[^r]*$/.test(story);
  if (gone || paused || voidedNow) return "differs";
  if (!hasRead) return "unknown";
  return /[evr]/.test(story.split("|")[1]) ? "differs" : "same";
}

// The week 2026-09-07 to 2026-09-13 in UTC+8.
export const START = "2026-09-06T16:00:00.000Z";
export const END = "2026-09-13T16:00:00.000Z";
const TIMES = [
  ["just before", "2026-09-06T15:59:59.999Z", false],
  ["first instant", START, true],
  ["last instant", "2026-09-13T15:59:59.999Z", true],
  ["just after", END, false],
];
const KINDS = [
  ["passed, one gap", '{"status":"passed","gaps":["x"]}', true],
  ["passed, two gaps", '{"status":"passed","gaps":["x","y"]}', true],
  ["passed, no gaps", '{"status":"passed","gaps":[]}', false],
  ["passed, gaps not given", '{"status":"passed"}', false],
  ["failed, gap", '{"status":"failed","gaps":["x"]}', false],
  ["not run, gap", '{"status":"not_run","gaps":["x"]}', false],
  ["in progress, gap", '{"status":"in_progress","gaps":["x"]}', false],
  ["not supplied", null, false],
  ["not JSON", "{", false],
];
const PROJECTS = [
  ["A", true],
  ["B", true],
  ["paused", false],
];
export const SESSIONS = PROJECTS.flatMap(([project, tracked]) =>
  TIMES.flatMap(([when, completedAt, inside]) =>
    KINDS.flatMap(([kind, verification, isPartial]) =>
      [false, true].flatMap((voided) => {
        const session = { project, tracked, completedAt, verification, voided };
        const label = `${project}/${when}/${kind}${voided ? "/voided" : ""}`;
        return [{ ...session, label, truth: isPartial && inside && tracked && !voided }];
      }),
    ),
  ),
);
