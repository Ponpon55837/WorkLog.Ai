/*
 * Whether an answer says what it lacks where it lacks it. Let W be the answer beside a good text, S the one beside a bad
 * text of the column c in the row r. Wherever S differs from W:
 *
 *   inside a record of r, or        that record names c: `unreadable: [name of c]`, or `unreadable: true` where it is all of c,
 *   r new in a list                 or its state is `unreadable`; one of the two, never both (`saidTwice`)
 *   anywhere else (a list, a sum,   the same of anything around it, or a word that more is lacking than in W: a count
 *   a record that reads r)          `unreadable…` or `…Unreadable`, a reason `…_unreadable`, an answer no longer `complete`,
 *                                   a new sentence in the text itself, or, for the length of a list, its entries' words;
 *                                   for a list cut short its own flag (`partial`, `<list>Truncated`), and for the notes of
 *                                   a write the note of a text it replaced
 *
 * That an answer differs is no word of its own, and what one record says of itself tells nothing of another. Nor is a
 * word enough where it cannot be why: beside `unreadableSessions` a count that verifications make moves by no more than
 * that number does, and any other count not at all; a verification nobody can read is never told as another one; and what
 * another Session owes stays owed. A page as full as before, of a list that is longer now, has only moved on.
 */
import { DERIVED } from "./write-world.js";
import { parts, type Column } from "./damaged-cell.js";

type Json = Readonly<Record<string, unknown>>;

/** What an answer calls a column, where it is not its name without `_json` in camel case. */
const OTHER_NAMES: Readonly<Record<Column, readonly string[]>> = {
  "agent_review_requests.completion_pages_json": ["knowledgePages"],
  "knowledge_pages.sections_json": ["previousSections"],
  "report_summaries.source_session_ids_json": ["sources"],
  "sessions.work_summary_json": ["previousWorkSummary"],
};

export const camel = (name: string) =>
  name.replace(/_json$/u, "").replace(/_(\w)/gu, (_, letter: string) => letter.toUpperCase());
const namesOf = (column: Column): readonly string[] => [camel(parts(column)[1]), ...(OTHER_NAMES[column] ?? [])];

/**
 * Of the state of the whole database, or made of it; and of how an answer was found, not of what a record holds: a score
 * (each hit says what of it cannot be read) and how many nodes a path search visited.
 */
const OF_THE_STATE = /revision$|fingerprint$|^seen$|token$|digest$|^score$|^searchedNodes$|^backupFileName$/iu;
/** Words on what is lacking; a difference in one is no fault. */
const WORDS = /unreadable|^completeness$|^coverage$|^notice$|^keptUnlisted$/iu;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** The ID of a list entry: its own, or the one of the record it holds. */
function idOf(value: unknown): string | undefined {
  if (!isObject(value)) return undefined;
  // What a thread owes is told thing by thing, several of them of one Session.
  if ("kind" in value && "text" in value) return [value.sessionId, value.kind, value.text].join(" ");
  const id = value.id ?? value.sessionId ?? (isObject(value.session) ? value.session.id : undefined);
  return typeof id === "string" ? id : undefined;
}

/** The counts of a thread that a verification moves; how many Sessions it has is none of them. */
const MOVED_BY_STATE = /\.(?:owedCount|setbackCount|total)$/u;
const ONLY_OF_A_THREAD = /\.(?:owedCount|setbackCount)$/u;
const VERIFICATIONS: ReadonlySet<unknown> = new Set(["passed", "partial", "failed", "in_progress"]);

interface Place {
  readonly path: string;
  /** The objects of S and W around it, the outermost first. */
  readonly around: ReadonlyArray<readonly [said: Json, whole: Json]>;
  readonly said: unknown;
  readonly whole: unknown;
}

/** The smallest places where two answers differ. Records of a list stand against those of the same ID. */
function differences(whole: unknown, said: unknown, path: string, around: Place["around"]): Place[] {
  if (Array.isArray(whole) && Array.isArray(said)) {
    const isKeyed = [whole, said].every(
      (list) => list.every((item) => idOf(item) !== undefined) && new Set(list.map(idOf)).size === list.length,
    );
    if (!isKeyed && whole.length !== said.length) return [{ path, around, said, whole }];
    const found = new Map(said.map((item, index) => [isKeyed ? idOf(item)! : String(index), item as unknown]));
    const places = whole.flatMap((item: unknown, index) => {
      const key = isKeyed ? idOf(item)! : String(index);
      const same = found.get(key);
      found.delete(key);
      return same === undefined
        ? [{ path: `${path}[] (gone)`, around, said: undefined, whole: item }]
        : differences(item, same, `${path}[]`, around);
    });
    const added = [...found.values()].map((item) => ({
      path: `${path}[] (new)`,
      around: isObject(item) ? [...around, [item, {}] as const] : around,
      said: item,
      whole: undefined,
    }));
    return [...places, ...added];
  }
  if (isObject(whole) && isObject(said)) {
    return [...new Set([...Object.keys(whole), ...Object.keys(said)])]
      .filter((key) => !OF_THE_STATE.test(key) && !WORDS.test(key))
      .flatMap((key) => differences(whole[key], said[key], `${path}.${key}`, [...around, [said, whole]]));
  }
  return JSON.stringify(whole) === JSON.stringify(said) ? [] : [{ path, around, said, whole }];
}

/** A code that says why an answer has nothing. */
const REASON = /_unreadable$/u;

/** How much a word of an object says is lacking. */
function amount(value: unknown): number {
  if (typeof value === "number") return value;
  if (isObject(value)) return Object.values(value).reduce<number>((sum, each) => sum + amount(each), 0);
  return Array.isArray(value) ? value.length : Number(value !== undefined);
}

/** How much an answer says cannot be read, wherever it says so. */
export function unreadableIn(answer: unknown): number {
  if (typeof answer !== "object" || answer === null) return 0;
  return Object.entries(answer).reduce<number>(
    (sum, [key, value]) => sum + (/unreadable/iu.test(key) ? amount(value) : unreadableIn(value)),
    0,
  );
}

/** The fields of an answer that say what a stored cell holds, by the name a mark gives the cell. */
const SAYS: Readonly<Record<string, readonly string[]>> = {
  verification: ["verification", "verificationStatus", "latestVerificationStatus", "executionStatus"],
  changedFiles: ["changedFiles", "changedFilesCount", "files", "fileCount"],
  changedFilesProvenance: ["changedFilesProvenance", "changedFilesProvenanceCount"],
  changedFileChanges: ["changedFileChanges", "changedFileChangesCount"],
  workSummary: ["outcomes", "outcomesOmitted", "outcomesTruncated", "sections"],
};
/** A state, a number, a flag or an empty list that says by itself that there is nothing, or nothing to read. */
const isNothing = (value: unknown): boolean =>
  value === "not_supplied" ||
  value === "unreadable" ||
  value === "completed" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  (Array.isArray(value) && value.length === 0) ||
  (isObject(value) && Object.values(value).every((count) => count === 0));

/**
 * The fields REST and an export give as they are on a whole record, each empty beside its mark where nobody can read it:
 * a Session's three lists of files and its one status, and the sections of a report's summary. The page shows the mark
 * in their place, and the export and the edits take the record as it is.
 */
function keptWhole(object: Json): readonly string[] {
  if ("executionStatus" in object && "changedFileChanges" in object)
    return ["executionStatus", "changedFiles", "changedFilesProvenance", "changedFileChanges"];
  return "executiveSummary" in object && "themes" in object ? ["verification"] : [];
}

/** Where a record says twice what one cell holds: beside the mark that names it, a field says it has nothing. */
export function saidTwice(answer: unknown, hasWholeRecords: boolean, path = ""): string[] {
  if (typeof answer !== "object" || answer === null) return [];
  const inner = Object.entries(answer).flatMap(([key, value]) =>
    saidTwice(value, hasWholeRecords, Array.isArray(answer) ? `${path}[]` : `${path}.${key}`),
  );
  const { metadata, ...object } = answer as Json;
  const marks: readonly unknown[] = Array.isArray(object.unreadable) ? object.unreadable : [];
  const kept = hasWholeRecords ? keptWhole(object) : [];
  const own = marks
    .flatMap((cell) => SAYS[String(cell)] ?? [])
    .filter((field) => isNothing(object[field] ?? Object(metadata)[field]) && !kept.includes(field));
  return [...new Set([...own.map((field) => `${path}.${field}`), ...inner])];
}

/** How much of an object is said to lack: in its own keys, and in the sums it holds. */
function lacks(object: Json, isSum = false): number {
  return Object.entries(object).reduce((sum, [key, value]) => {
    if (key === "unreadable") return sum + (isSum || typeof value === "number" || isObject(value) ? amount(value) : 0);
    if (/unreadable/iu.test(key)) return sum + amount(value);
    if (typeof value === "string" && REASON.test(value)) return sum + 1;
    if (key === "unchanged") return sum + unreadableIn(value);
    // What a write left off its lists and kept, as nobody can read the summary it replaced.
    if (key === "keptUnlisted") return sum + amount(value);
    if (key === "completeness") {
      // `skipped` is a word of its own in an answer that is a page of more anyway.
      if (!isObject(value)) return sum;
      return sum + Number(value.state !== "complete") + Number(value.reason === "skipped");
    }
    return sum + (isSum || !isObject(value) ? 0 : lacks(value, true));
  }, 0);
}

const lacksMore = (said: unknown, whole: unknown): boolean =>
  isObject(said) && isObject(whole) && lacks(said) > lacks(whole);

/** How many groups, of an object or of its lists, say of themselves that they are not complete. */
const behind = (object: Json): number =>
  [object, ...Object.values(object).flatMap((value) => (Array.isArray(value) ? value.filter(isObject) : []))].filter(
    ({ state }) => state === "pending" || state === "partial",
  ).length;

/** The sentences of a text that say something cannot be read. */
const sentences = (value: unknown) =>
  (JSON.stringify(value) ?? "")
    .split(/[。.;；|]|\\n/u)
    .filter((sentence) => /unreadable|cannot be read|could not be read|讀不懂|讀不出來/iu.test(sentence));

/** The notes of a write over a text that may be the user's, each shown only where the write found one. */
const TEXT_KEPT: ReadonlySet<unknown> = new Set(["text_replaced", "earlier_version_text"]);
const keptNotes = (object: Json): number =>
  isObject(object.notes) && Array.isArray(object.notes.items)
    ? object.notes.items.filter((note) => isObject(note) && TEXT_KEPT.has(note.code)).length
    : 0;

/** How many fields a write names whose text, as far as anything here shows, may be the user's (`ReplacedText`). */
export const fieldsReplaced = ({ replaced }: Json): number =>
  isObject(replaced) && Array.isArray(replaced.items) ? replaced.items.length : 0;
/** A write over a text nobody can read says so by its note, or by more fields under a note it has anyway. */
const saysKept = (object: Json): number => keptNotes(object) + fieldsReplaced(object);

/** A flag of its own on a list cut short: `partial` is of the object it stands in, `<list>Truncated` of that list alone. */
function isCutShort({ path, around, said, whole }: Place): boolean {
  if (whole === undefined && isObject(said) && said.partial === true) return true;
  return around.some(([here, there]) =>
    Object.keys(here).some(
      (key) =>
        here[key] === true &&
        there[key] !== true &&
        ((key === "partial" && here !== around[0]?.[0]) ||
          (key.endsWith("Truncated") && path.includes(`.${key.replace(/Truncated$/u, "")}`))),
    ),
  );
}

/** How many objects of an answer, at any depth, `isNamed` holds for. */
const markedIn = (value: unknown, isNamed: (object: Json) => boolean): number =>
  typeof value !== "object" || value === null
    ? 0
    : Object.values(value).reduce<number>(
        (sum, each) => sum + markedIn(each, isNamed),
        Number(isObject(value) && isNamed(value)),
      );
const isMoreMarked = (said: unknown, whole: unknown, isNamed: (object: Json) => boolean): boolean =>
  markedIn(said, isNamed) > markedIn(whole, isNamed);

/** A page no longer chosen, which the answer names with its mark among what it leaves out. */
function isLeftOut({ path, around, whole }: Place, isNamed: (object: Json) => boolean): boolean {
  if (!path.endsWith("(gone)") || !isObject(whole) || typeof whole.slug !== "string") return false;
  const lists = around.flatMap(([object]) => (Array.isArray(object.omitted) ? object.omitted.filter(isObject) : []));
  return lists
    .flatMap(({ entries }) => (Array.isArray(entries) ? entries.filter(isObject) : []))
    .some((entry) => entry.id === whole.slug && isNamed(entry));
}

/** Whether an entry is gone from a page because others came before it: the page is as full, and its list says it is longer. */
function isPushedOn({ path, around }: Place): boolean {
  const key = /\.(\w+)\[\] \(gone\)$/u.exec(path)?.[1];
  const [here, there] = around.at(-1) ?? [{}, {}];
  if (key === undefined || amount(here[key]) !== amount(there[key])) return false;
  const total = (object: Json) => object.total ?? object[`total${key[0]!.toUpperCase()}${key.slice(1)}`];
  return Number(total(here)) > Number(total(there));
}

/** Whether a thing owed is gone that is another Session's than the one of the bad text. */
const isOwedByOther = ({ path, whole }: Place, sessionId: string | undefined): boolean =>
  path.endsWith("(gone)") &&
  isObject(whole) &&
  "kind" in whole &&
  typeof whole.sessionId === "string" &&
  whole.sessionId !== sessionId;

/** Whether a verification nobody can read is told as one that can: as another one than it was, or as a thing owed. */
function isToldAsAnother({ path, said, whole }: Place, column: Column, sessionId: string | undefined): boolean {
  if (column !== "sessions.verification_json") return false;
  if (path.endsWith("(new)"))
    return (
      isObject(said) && said.kind === "verification" && said.sessionId === sessionId && VERIFICATIONS.has(said.text)
    );
  return VERIFICATIONS.has(said) && VERIFICATIONS.has(whole);
}

function isTold(place: Place, names: readonly string[], row: string | undefined): boolean {
  const { path, around, said, whole } = place;
  const isNamed = ({ unreadable, ...object }: Json) =>
    unreadable === true ||
    (Array.isArray(unreadable) && names.some((name) => unreadable.includes(name))) ||
    names.some((name) => (SAYS[name] ?? []).some((field) => object[field] === "unreadable"));
  const held = (object: Json) => Object.values(object).filter(isObject);
  // `newest…Id` and the like only point at a record: what stands beside one is no part of it.
  const isOfRow = (object: Json) =>
    [object, ...held(object)].some((each) => each.id === row) ||
    Object.entries(object).some(
      ([key, value]) => value === row && /^(?!newest|latest|previous|start)\w+Id$/u.test(key),
    );
  const objects = around.map(([object]) => object);
  const [object, other] = around.at(-1) ?? [{}, {}];
  // Beside the number of those nobody can read, a count says how many of what it counts they are, whosever record it is.
  const unread = [object, other].map(({ unreadableSessions = 0 }) => unreadableSessions);
  if (
    typeof said === "number" &&
    (ONLY_OF_A_THREAD.test(path) || unread.some((count) => count !== 0 && amount(count) === count))
  )
    return MOVED_BY_STATE.test(path) && Math.abs(said - Number(whole)) <= amount(unread[0]) - amount(unread[1]);
  if (isCutShort(place) || isLeftOut(place, isNamed)) return true;
  // An entry asks for the next page beside the answer, and a list nobody can read has none.
  if (path === ".next" && said === undefined)
    return isMoreMarked(objects[0], around[0]?.[1], isNamed) || lacksMore(objects[0]?.first, around[0]?.[1].first);
  // How many hits a word has, and how much a context leaves out, are of records it marks where it shows them.
  // So are the places of a page in its whole list, of which the answer may also say how much it lacks.
  const isPlace = path.startsWith(".pageInfo.");
  if (isPlace || /\.(?:termHits|omitted)\[\]\.(?:count|duplicates)$/u.test(path))
    return (isPlace && lacksMore(...(around[0] ?? [{}, {}]))) || isMoreMarked(objects[0], around[0]?.[1], isNamed);
  if (/^\.(?:notes|replaced)\b/u.test(path)) return saysKept(objects[0] ?? {}) > saysKept(around[0]?.[1] ?? {});
  const ofRow = row === undefined ? -1 : objects.map(isOfRow).lastIndexOf(true);

  const before = new Set(sentences(whole));
  const isSaid = sentences(said).some((sentence) => !before.has(sentence));
  // An answer may hold what the row said under a name of its own, and names that.
  const isPlaceNamed = Array.isArray(object.unreadable) && object.unreadable.includes(path.split(".").at(-1));
  const isReason = Object.keys(object).some((key) => REASON.test(String(object[key])) && object[key] !== other[key]);
  if (ofRow >= 0)
    return (
      isSaid ||
      isReason ||
      isPlaceNamed ||
      objects.slice(ofRow).some((each) => isNamed(each) || held(each).some(isNamed))
    );

  // The length of a list says what its entries say.
  const marked = (object: Json) =>
    Object.values(object).flatMap((value) => (Array.isArray(value) ? value.filter(isObject).filter(isNamed) : []))
      .length;
  return (
    isSaid ||
    isPlaceNamed ||
    objects.some(isNamed) ||
    around.some(([here, there]) => lacksMore(here, there) || behind(here) > behind(there)) ||
    (typeof said === "number" && marked(object) > marked(other)) ||
    (whole === "complete" && (said === "pending" || said === "partial"))
  );
}

/**
 * Of a request for what Sessions lack, or of its preview, which Sessions it is about, and so whether a page is its last:
 * one nobody can read is among them, since it may lack it.
 */
const isAskedFor = ({ path, around }: Place, column: Column): boolean =>
  (/^\.request\.sourceSession(?:Count|Ids)\b/u.test(path) ||
    (/(?:^|\.)(?:total|completeness\b.*)$/u.test(path) &&
      around.some(([here]) => here.outcome === "backfill_preview"))) &&
  (column === "sessions.changed_files_json" || column === "sessions.verification_json");

/** Marks say which sources are checked, so a page without any that read needs a check: that is the word for them. */
const isToCheck = ({ path, said }: Place, column: Column): boolean =>
  column === "knowledge_pages.source_marks_json" && path.endsWith(".needsReview") && said === true;
const isRight = (place: Place, column: Column): boolean => isAskedFor(place, column) || isToCheck(place, column);

const withoutState = (answer: unknown): string =>
  JSON.stringify(answer, (key, value: unknown) => (OF_THE_STATE.test(key) ? undefined : value));

/** Whether the two answers differ in nothing but the state they are of, the Sessions a request asks about and a check. */
export const isOnlyRight = (whole: unknown, said: unknown, column: Column): boolean => {
  if (withoutState(whole) === withoutState(said)) return true;
  const places = differences(whole, said, "", []);
  return places.length > 0 && places.every((place) => isRight(place, column));
};

const outcomeOf = (answer: unknown) => (answer as { outcome?: unknown } | null)?.outcome;

/** Whether `said` is the whole record where the other was told that it holds it already; the plain read judges that one. */
const isReadAnew = (whole: unknown, said: unknown): boolean =>
  outcomeOf(whole) === "session_unchanged" && (outcomeOf(said) ?? "session_detail") === "session_detail";

/** The places of `said` that lack something without a word of it. `sessionId`: the Session the bad text is of. */
export function unsaid(whole: unknown, said: unknown, column: Column, row: unknown, sessionId = row): string[] {
  if (DERIVED.test(column) || isReadAnew(whole, said)) return [];
  const names = namesOf(column);
  const id = typeof row === "string" ? row : undefined;
  const owner = typeof sessionId === "string" ? sessionId : undefined;
  const isWrong = (place: Place) => isOwedByOther(place, owner) || isToldAsAnother(place, column, owner);
  // A list with room again shows another record: that one lacks nothing.
  const isOther = (place: Place) => place.path.endsWith("(new)") && idOf(place.said) !== id;
  return [
    ...new Set(
      differences(whole, said, "", [])
        .filter((place) => !isPushedOn(place))
        .filter((place) => isWrong(place) || (!isOther(place) && !isRight(place, column) && !isTold(place, names, id)))
        .map(({ path }) => path),
    ),
  ];
}
