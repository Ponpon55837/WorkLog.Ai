import { storeToRefs } from "pinia";
import { computed } from "vue";
import {
  listItemsOfText,
  listTextOf,
  privateBlocksOf,
  type PrivateBlockSelection,
  type PrivateSelectionField,
  type WorkSessionRecord,
  type WorkSummarySections,
} from "@work-intelligence/core";
import { ApiError } from "../api/client";
import { useToast } from "./useToast";
import {
  toForm,
  useSessionEditorStore,
  type SessionEditorForm,
  type SessionEditorSetAside,
} from "../stores/session-editor";
import { useSessionsStore, type SessionEditorSaveInput } from "../stores/sessions";
import { distinguishingExcerpts } from "../utils/distinguishing-excerpts";
import { errorMessage } from "../utils/format";
import { workSummarySectionLabels } from "../utils/labels";
import { LIST_LIMITS, overListLimitText } from "../utils/text-limits";
import { t } from "../i18n";

type SavedEdits = Awaited<ReturnType<ReturnType<typeof useSessionsStore>["saveSessionEdits"]>>;

// The same split the server counts a selected block in (core/private-selection).
const sectionItems = listItemsOfText;

/** An emptied list stays [] (no gaps) when the Session already declared one, otherwise it stays undeclared. */
function nextVerificationGaps(form: SessionEditorForm, session: WorkSessionRecord): string[] | undefined {
  if (form.verificationStatus === "not_supplied") return undefined;
  const gaps = sectionItems(form.verificationGaps);
  if (gaps.length > 0) return gaps;
  return session.verification?.gaps === undefined ? undefined : [];
}

/** The first list a save would send that is too long to be stored; empty when each fits. */
function overLimitNotice(
  form: SessionEditorForm,
  sections: ReadonlyArray<keyof WorkSummarySections>,
  gaps: readonly string[] | undefined,
): string {
  const tooLong = workSummarySectionLabels
    .filter(({ key }) => sections.includes(key))
    .map(({ key, label }) => overListLimitText(label, sectionItems(form.sections[key]), LIST_LIMITS.workSection))
    .find(Boolean);
  return tooLong ?? overListLimitText(t("session.verificationGaps"), gaps, LIST_LIMITS.verificationGaps);
}

function sameGaps(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** A private block the form holds, as the save would name it. */
export type PrivateBlockChoice = PrivateBlockSelection & {
  field: PrivateSelectionField;
  key: string;
  label: string;
  text: string;
  /** What the list shows of `text`: the shortest window that tells it from the other blocks (a narrow list cuts the rest). */
  shown: string;
};

/** The text each field of the form will hold once saved, by the field's name: the text a selected block counts in. */
function fieldTexts(form: SessionEditorForm): Array<{ field: PrivateSelectionField; label: string; text: string }> {
  const gapsShown = form.verificationStatus !== "not_supplied";
  return [
    { field: "title", label: t("session.title"), text: form.title.trim() },
    { field: "summary", label: t("session.summary"), text: form.summary.trim() },
    ...workSummarySectionLabels.map(({ key, label }) => ({
      field: `workSummary.${key}` as PrivateSelectionField,
      label,
      text: listTextOf(sectionItems(form.sections[key])),
    })),
    { field: "verification.summary", label: t("session.verificationNotes"), text: form.verificationSummary.trim() },
    ...(gapsShown
      ? [
          {
            field: "verification.gaps" as const,
            label: t("session.verificationGaps"),
            text: listTextOf(sectionItems(form.verificationGaps)),
          },
        ]
      : []),
  ];
}

/** Every whole private block in the form (core/private-selection finds them, as the server checks them). */
function privateBlockChoices(form: SessionEditorForm): PrivateBlockChoice[] {
  const found = fieldTexts(form).flatMap(({ field, label, text }) =>
    privateBlocksOf(text).map(({ start, end }) => ({
      field,
      start,
      end,
      key: `${field}:${start}:${end}`,
      label,
      text: text.slice(start, end),
    })),
  );
  const shown = distinguishingExcerpts(found.map((block) => block.text));
  return found.map((block, index) => ({ ...block, shown: shown[index]! }));
}

/** Every text of the form, by where it is kept and the label its field shows. */
function formTexts(): Array<{
  label: string;
  read: (form: SessionEditorForm) => string;
  write: (form: SessionEditorForm, text: string) => void;
}> {
  return [
    {
      label: t("session.title"),
      read: (form) => form.title,
      write: (form, text) => {
        form.title = text;
      },
    },
    {
      label: t("session.summary"),
      read: (form) => form.summary,
      write: (form, text) => {
        form.summary = text;
      },
    },
    ...workSummarySectionLabels.map(({ key, label }) => ({
      label,
      read: (form: SessionEditorForm) => form.sections[key],
      write: (form: SessionEditorForm, text: string) => {
        form.sections[key] = text;
      },
    })),
    {
      label: t("session.verificationNotes"),
      read: (form) => form.verificationSummary,
      write: (form, text) => {
        form.verificationSummary = text;
      },
    },
    {
      label: t("session.verificationGaps"),
      read: (form) => form.verificationGaps,
      write: (form, text) => {
        form.verificationGaps = text;
      },
    },
  ];
}

/**
 * The form of an editor that read `base`, moved onto `latest`. With b, f and n a field as `base` held it, as the
 * form holds it and as `latest` holds it:
 *
 *   the field becomes f when f ≠ b and n = b (only this editor changed it), and n otherwise;
 *   f is set aside when f ≠ b, n ≠ b and f ≠ n (both changed it): shown beside the form, and not in it.
 *
 * So a save made from the new form sends, against `latest`, only what its user typed or put back by hand: text this
 * editor merely showed and another writer has since replaced or hidden is in no field.
 */
function rebaseSessionEditor(latest: WorkSessionRecord): void {
  const store = useSessionEditorStore();
  const base = toForm(store.sessionEditor ?? undefined);
  const form = store.sessionEditorForm;
  const next = toForm(latest);
  const before = new Map(fieldTexts(form).map(({ field, text }) => [field, text]));
  const setAside: SessionEditorSetAside[] = [];
  for (const { label, read, write } of formTexts()) {
    const [b, f, n] = [read(base), read(form), read(next)];
    if (f !== b && n === b) write(next, f);
    else if (f !== b && f !== n) setAside.push({ label, text: f });
  }
  if (form.verificationStatus !== base.verificationStatus && next.verificationStatus === base.verificationStatus) {
    next.verificationStatus = form.verificationStatus;
  }
  // A chosen block stays chosen where its field holds the same text as before: its place is counted in that text.
  const same = new Set(fieldTexts(next).flatMap(({ field, text }) => (before.get(field) === text ? [field] : [])));
  const chosen = new Set(store.sessionEditorPrivateChoices);
  store.sessionEditorPrivateChoices = privateBlockChoices(next)
    .filter((choice) => chosen.has(choice.key) && same.has(choice.field))
    .map((choice) => choice.key);
  store.sessionEditor = latest;
  store.sessionEditorForm = next;
  store.sessionEditorSetAside = setAside;
}

/** After a save refused as stale: moves the form onto the Session as it was read again; says what happened. */
function afterStaleSave(latest: WorkSessionRecord | undefined): string {
  if (!latest) return t("session.editedElsewhereNotRead");
  rebaseSessionEditor(latest);
  return useSessionEditorStore().sessionEditorSetAside.length > 0
    ? t("session.editedElsewhereSetAside")
    : t("session.editedElsewhere");
}

function openSessionEditor(session: WorkSessionRecord): void {
  useSessionEditorStore().sessionEditor = session;
  useSessionEditorStore().sessionEditorForm = toForm(session);
  useSessionEditorStore().sessionEditorError = "";
  useSessionEditorStore().sessionEditorPrivateChoices = [];
  useSessionEditorStore().sessionEditorSetAside = [];
}

function closeSessionEditor(): void {
  if (useSessionEditorStore().sessionEditorSaving) {
    return;
  }
  useSessionEditorStore().sessionEditor = null;
  useSessionEditorStore().sessionEditorError = "";
}

function newIdempotencyKey(kind: string, sessionId: string): string {
  return `web-${kind}-${sessionId}-${crypto.randomUUID()}`;
}

/** The sections a save sends. Beside a summary nobody can read there is nothing to keep the others from: all five go. */
function sectionsToSend<Key extends keyof WorkSummarySections>(
  session: WorkSessionRecord,
  all: readonly Key[],
  changed: readonly Key[],
): readonly Key[] {
  return changed.length > 0 && session.unreadable?.includes("workSummary") ? all : changed;
}

/** What to say of a stored save. Tags stored as text hide nothing, and items kept off the lists are still open. */
function savedMessage({ privateTagWarnings, keptUnlisted }: SavedEdits): string {
  const storedAsText = (privateTagWarnings?.unclosed ?? 0) + (privateTagWarnings?.stray ?? 0);
  const notes = [
    ...(storedAsText > 0 ? [t("session.privateTagsStoredAsText", { count: storedAsText })] : []),
    ...(keptUnlisted ? [t("session.sessionUpdatedKept", { ...keptUnlisted })] : []),
  ];
  return notes.length > 0 ? notes.join(" ") : t("session.sessionUpdated");
}

/**
 * Saves only what changed, on the same Session: the summary is replaced, edited sections are
 * patched so untouched sections (and legacy Sessions without workSummary) are preserved, and a
 * verification correction is written through its own audited endpoint.
 */
async function saveSessionEditor(): Promise<void> {
  const session = useSessionEditorStore().sessionEditor;
  if (!session) {
    return;
  }
  const form = useSessionEditorStore().sessionEditorForm;
  const title = form.title.trim();
  if (!title) {
    useSessionEditorStore().sessionEditorError = t("session.theTitleCannotBeEmpty");
    return;
  }
  const summary = form.summary.trim();
  if (!summary) {
    useSessionEditorStore().sessionEditorError = t("session.theSummaryCannotBeEmpty");
    return;
  }
  const original = toForm(session);
  // A block chosen in a field makes the save send that field, changed or not: only a field sent can hide a block.
  const chosenKeys = new Set(useSessionEditorStore().sessionEditorPrivateChoices);
  const chosen = privateBlockChoices(form).filter((choice) => chosenKeys.has(choice.key));
  const chosenIn = (field: PrivateSelectionField) => chosen.some((choice) => choice.field === field);
  const sectionKeys = workSummarySectionLabels.map(({ key }) => key);
  const changedSections = sectionsToSend(
    session,
    sectionKeys,
    sectionKeys.filter((key) => form.sections[key] !== original.sections[key] || chosenIn(`workSummary.${key}`)),
  );
  const titleChanged = title !== session.title.trim() || chosenIn("title");
  const summaryChanged = summary !== session.summary.trim() || chosenIn("summary");
  const verificationStatus = form.verificationStatus;
  const gaps = nextVerificationGaps(form, session);
  const verificationChanged =
    verificationStatus !== original.verificationStatus ||
    form.verificationSummary.trim() !== original.verificationSummary.trim() ||
    !sameGaps(gaps, session.verification?.gaps) ||
    chosenIn("verification.summary") ||
    chosenIn("verification.gaps");
  const overLimit = overLimitNotice(form, changedSections, verificationChanged ? gaps : undefined);
  if (overLimit) {
    useSessionEditorStore().sessionEditorError = overLimit;
    return;
  }
  if (verificationChanged && verificationStatus === "not_supplied") {
    useSessionEditorStore().sessionEditorError = t("session.chooseAVerificationStatusPassed");
    return;
  }
  if (!titleChanged && !summaryChanged && changedSections.length === 0 && !verificationChanged) {
    closeSessionEditor();
    return;
  }

  // Every save is made against the Session as this editor read it; one read without its revision cannot be saved.
  if (!session.writeRevision) {
    useSessionEditorStore().sessionEditorError = t("session.noVersionToSaveAgainst");
    return;
  }
  useSessionEditorStore().sessionEditorSaving = true;
  useSessionEditorStore().sessionEditorError = "";
  let message: string;
  try {
    const edits: SessionEditorSaveInput = {
      sessionId: session.id,
      idempotencyKey: newIdempotencyKey("save", session.id),
      baseVersion: session.writeRevision,
      ...(chosen.length > 0 ? { privateBlocks: chosen.map(({ field, start, end }) => ({ field, start, end })) } : {}),
    };
    if (titleChanged) {
      edits.title = title;
    }
    if (summaryChanged) {
      edits.summary = summary;
    }
    if (changedSections.length > 0) {
      edits.workSummary = Object.fromEntries(
        changedSections.map((key) => [key, sectionItems(form.sections[key])]),
      ) as Partial<WorkSummarySections>;
    }
    if (verificationChanged && verificationStatus !== "not_supplied") {
      const summaryText = form.verificationSummary.trim();
      edits.verification = {
        status: verificationStatus,
        ...(summaryText ? { summary: summaryText } : {}),
        ...(gaps ? { gaps } : {}),
      };
    }
    message = savedMessage(await useSessionsStore().saveSessionEdits(edits));
  } catch (error) {
    const refusal =
      error instanceof ApiError ? (error.details as { outcome?: string } | undefined)?.outcome : undefined;
    // A refused save leaves the Session as another writer made it: it is read again, once, for everything shown.
    const latest = await useSessionsStore()
      .reloadSession(session.id)
      .catch(() => undefined);
    useSessionEditorStore().sessionEditorError =
      refusal === "session_edits_stale"
        ? afterStaleSave(latest)
        : refusal === "private_selection_rejected"
          ? t("session.privateSelectionRefused")
          : errorMessage(error, t("session.couldNotUpdateTheSession"));
    useSessionEditorStore().sessionEditorSaving = false;
    return;
  }

  useSessionEditorStore().sessionEditorSaving = false;
  closeSessionEditor();
  useToast().showToast(message);
}

export function useSessionEditor() {
  const {
    sessionEditor,
    sessionEditorForm,
    sessionEditorSaving,
    sessionEditorError,
    sessionEditorPrivateChoices,
    sessionEditorSetAside,
  } = storeToRefs(useSessionEditorStore());
  const sessionEditorPrivateBlocks = computed(() => privateBlockChoices(sessionEditorForm.value));
  return {
    sessionEditorPrivateBlocks,
    sessionEditorPrivateChoices,
    sessionEditor,
    sessionEditorForm,
    sessionEditorSaving,
    sessionEditorError,
    sessionEditorSetAside,
    openSessionEditor,
    closeSessionEditor,
    saveSessionEditor,
  };
}
