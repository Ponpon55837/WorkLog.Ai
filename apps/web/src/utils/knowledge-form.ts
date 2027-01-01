import {
  boundedText,
  KNOWLEDGE_CONTENT_FIELDS,
  type KnowledgeContent,
  type KnowledgeContentField,
  type KnowledgeKind,
  type KnowledgeRecord,
  type KnowledgeStatus,
} from "@work-intelligence/core";
import { isRepositoryRelativePath } from "@work-intelligence/schema/repository-path";
import { knowledgeKindLabels, knowledgeStatusLabels } from "./labels";
import { LIST_LIMITS, overListLimitText } from "./text-limits";
import { t } from "../i18n";

/** What separates tags: the commas of either keyboard. */
export const TAG_SEPARATORS = /[\n,，、]/;

/** What the Knowledge editor's fields hold: the lists as the text a person types. */
export interface KnowledgeEditorForm {
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags: string;
  references: string;
  appliesTo: string;
  status: KnowledgeStatus;
}

export type KnowledgeFormField = keyof KnowledgeEditorForm;

const KNOWLEDGE_FORM_FIELDS = [
  "title",
  "kind",
  "status",
  "body",
  "tags",
  "references",
  "appliesTo",
] as const satisfies readonly KnowledgeFormField[];

/** The entries of a field that takes several. A file name may hold a full-width comma, so only tags are split at one. */
export function splitKnowledgeValues(value: string, separators = /[\n,]/): string[] {
  return [
    ...new Set(
      value
        .split(separators)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function knowledgeFormOf(item: KnowledgeRecord): KnowledgeEditorForm {
  return {
    kind: item.kind,
    title: item.title,
    body: item.body,
    tags: item.tags.join(", "),
    references: item.references.join("\n"),
    appliesTo: item.appliesTo.join("\n"),
    status: item.status,
  };
}

/** The words of the form as a save sends them. */
export function knowledgeFormWords(form: KnowledgeEditorForm) {
  return {
    kind: form.kind,
    title: form.title.trim(),
    body: form.body.trim(),
    tags: splitKnowledgeValues(form.tags, TAG_SEPARATORS),
    references: splitKnowledgeValues(form.references),
    appliesTo: splitKnowledgeValues(form.appliesTo),
  };
}

type KnowledgeFormValues = ReturnType<typeof knowledgeFormWords> & Pick<KnowledgeEditorForm, "status">;

function formValues(form: KnowledgeEditorForm): KnowledgeFormValues {
  return { ...knowledgeFormWords(form), status: form.status };
}

/** Which entry a save would be refused for, and how to write it; empty when none is. */
export function outsidePathNotice(appliesTo: readonly string[] = []): string {
  const outside = appliesTo.find((path) => !isRepositoryRelativePath(path));
  return outside === undefined ? "" : t("knowledge.pathOutsideProject", { path: boundedText(outside) });
}

/** Why a save of these entries would be refused, as the field to change; empty when it would not. */
export function refusedEntriesNotice(
  sent: Partial<Pick<KnowledgeContent, "tags" | "references" | "appliesTo">>,
): string {
  const labels = knowledgeFieldLabels();
  return (
    outsidePathNotice(sent.appliesTo) ||
    overListLimitText(labels.tags, sent.tags, LIST_LIMITS.tags) ||
    overListLimitText(labels.references, sent.references, LIST_LIMITS.references) ||
    overListLimitText(labels.appliesTo, sent.appliesTo, LIST_LIMITS.appliesTo)
  );
}

/** The fields in which two forms would store something else. */
export function differingFields(one: KnowledgeEditorForm, other: KnowledgeEditorForm): KnowledgeFormField[] {
  const [first, second] = [formValues(one), formValues(other)];
  return KNOWLEDGE_FORM_FIELDS.filter((field) => JSON.stringify(first[field]) !== JSON.stringify(second[field]));
}

/** What a save of the form stores: only what its writer changed, so it writes over nothing they left alone. */
export function changedValues(form: KnowledgeEditorForm, opened: KnowledgeEditorForm): Partial<KnowledgeFormValues> {
  const values = formValues(form);
  return Object.fromEntries(differingFields(form, opened).map((field) => [field, values[field]]));
}

/** Whether a record says the same as each of `fields` that `wanted` names. */
export function holdsContent(
  now: KnowledgeContent | undefined,
  wanted: Partial<KnowledgeContent>,
  fields: readonly KnowledgeContentField[] = KNOWLEDGE_CONTENT_FIELDS,
): boolean {
  return fields.every(
    (field) => wanted[field] === undefined || JSON.stringify(now?.[field]) === JSON.stringify(wanted[field]),
  );
}

export function knowledgeFieldLabels(): Record<KnowledgeFormField, string> {
  return {
    kind: t("common.kind"),
    title: t("knowledge.title"),
    body: t("common.body"),
    tags: t("knowledge.tags"),
    references: t("knowledge.references"),
    status: t("common.status"),
    appliesTo: t("knowledge.appliesToPaths"),
  };
}

/** A field's value as its control shows it. */
export function knowledgeFieldText(form: KnowledgeEditorForm, field: KnowledgeFormField): string {
  if (field === "kind") return knowledgeKindLabels[form.kind];
  if (field === "status") return knowledgeStatusLabels[form.status];
  return form[field];
}

export function knowledgeDraftText(form: KnowledgeEditorForm): string {
  const labels = knowledgeFieldLabels();
  return KNOWLEDGE_FORM_FIELDS.map((field) => `${labels[field]}\n${knowledgeFieldText(form, field)}`).join("\n\n");
}
