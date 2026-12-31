/*
 * What each write of the web app rests on: the content the person had on screen, the field that says so, and what
 * happens when somebody else changed it first. A write that is not declared here turns this red.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "../../../apps/web/src/api/client.js";
import { webSourceText } from "../../helpers/web-source-text.js";

/** The names a request of `Method` can carry, at the top of any of its arguments. */
type SentField<Method> = Method extends (...args: infer Args) => unknown
  ? { [Index in keyof Args]: Args[Index] extends infer Arg ? (Arg extends object ? keyof Arg : never) : never }[number]
  : never;

/** Handed to the client as an argument of its own, not in an object. */
type OwnArgument = "expectedVersionCount";

interface Basis<Field> {
  /** The content the person decides on. */
  basis: string;
  /** The fields that carry it, compared in the write's own transaction. */
  sends?: readonly Field[];
  /** What the write does when that content was changed first. */
  changedFirst: string;
  /** It would then write over somebody's words, or stand behind words nobody read. */
  gap?: true;
  /** The client offers it and no screen calls it. */
  uncalled?: true;
}

type WriteName = {
  [Name in keyof ApiClient]: ApiClient[Name] extends (...args: never[]) => unknown ? Name : never;
}[keyof ApiClient];

const NOTHING_READ = "nothing: it starts something new";
const ADDS_ONLY = "adds; no stored words are touched";

const WRITES = {
  createAgentReviewRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelAgentReviewRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  overturnAgentReview: {
    basis: "the review shown, and the Knowledge it was given on",
    sends: ["expectedRequestId", "expectedKnowledgeRevision"],
    changedFirst: "refused, nothing written",
  },
  updateAttentionPreference: {
    basis: "the reminder shown",
    sends: ["expectedRevision", "sourceRevision"],
    changedFirst: "refused, nothing written",
  },
  createBackup: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  deleteBackup: { basis: "the named file, which is never rewritten", changedFirst: "one already gone is answered so" },
  importHandoffs: { basis: "the files on disk, read again by the import", changedFirst: ADDS_ONLY },
  requestKnowledgePageUpdate: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  updateKnowledgePage: {
    basis: "the page version the editor opened, and the requests it listed",
    sends: ["baseVersion", "seenRequestIds"],
    changedFirst: "version_conflict, nothing written",
  },
  deleteKnowledgePage: {
    basis: "the number of versions the question named",
    sends: ["expectedVersionCount"],
    changedFirst: "refused, nothing deleted",
  },
  recordKnowledge: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  requestKnowledgeCandidates: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelKnowledgeCandidateRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  decideKnowledgeCandidate: {
    basis: "the candidate's text, which is never rewritten",
    changedFirst: "one already decided is answered so, nothing written",
  },
  updateKnowledge: {
    basis: "an edit: the fields it writes over; a confirmation, an archive or a restore: the whole record",
    changedFirst: "writes the form's old text over the new one, or confirms text nobody read",
    gap: true,
  },
  setKnowledgeConvention: {
    basis: "the whole record",
    changedFirst: "marks text nobody read as a convention",
    gap: true,
  },
  keepKnowledgeFork: {
    basis: "the rules shown and their text",
    sends: ["ruleIds"],
    changedFirst: "refused for another set of rules; keeps rules whose text nobody read",
    gap: true,
  },
  createMetadataBackfillRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelMetadataBackfillRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  createOutstandingCleanupRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelOutstandingCleanupRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  batchUpdateOutstandingItemStatus: {
    basis: "the items' text, which is never rewritten, and their status",
    sends: ["expectedStatus"],
    changedFirst: "refused whole, nothing written",
  },
  updateOutstandingItemStatus: {
    basis: "the item's text, which is never rewritten",
    changedFirst: "sets the status asked for",
    uncalled: true,
  },
  previewProjectDataImport: { basis: NOTHING_READ, changedFirst: "reads only", uncalled: true },
  importProjectData: { basis: "the plan of the preview", changedFirst: "refused for another plan", uncalled: true },
  stageProjectDataImport: { basis: NOTHING_READ, changedFirst: "keeps an uploaded file" },
  previewStagedProjectDataImport: { basis: NOTHING_READ, changedFirst: "reads only" },
  listImportDifferences: { basis: NOTHING_READ, changedFirst: "reads only" },
  importStagedProjectDataImport: { basis: "the plan of the preview", changedFirst: "refused for another plan" },
  discardStagedProjectDataImport: { basis: "the uploaded file", changedFirst: "one already gone is answered so" },
  createProject: { basis: NOTHING_READ, changedFirst: "answers the project the folder has" },
  updateProject: {
    basis: "the repository URL the form opened with; for the tracking state, nothing but the state asked for",
    changedFirst: "writes the form's URL over the new one",
    gap: true,
  },
  updateProjectLocation: {
    basis: "the folder shown",
    changedFirst: "sets the folder asked for, checked on disk; a change during the check is refused",
  },
  updateProjectGitSource: {
    basis: "the grant shown",
    changedFirst: "sets the grant asked for; a change during the check is refused",
  },
  deleteProject: { basis: "the project's name, typed again", changedFirst: "refused for another name" },
  previewProjectExport: { basis: NOTHING_READ, changedFirst: "reads only" },
  updateReportPresentation: {
    basis: "the presentation shown",
    sends: ["expectedRevision"],
    changedFirst: "refused, nothing written",
  },
  createReportSynthesisRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  retryReportSynthesisRequest: { basis: "the request failed", changedFirst: "another state is left as it is" },
  cancelReportSynthesisRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  deleteReportSummary: {
    basis: "the report shown, whose text is never rewritten",
    changedFirst: "deletes it with a presentation saved since",
  },
  reviewSessionDecision: {
    basis: "the decision's words, which are never rewritten, and its review",
    changedFirst: "writes over a review nobody saw",
    gap: true,
  },
  updateSessionVerification: { basis: "the verification", changedFirst: "writes over it", uncalled: true },
  linkSession: { basis: "that the two are related", changedFirst: "one already there is answered so" },
  unlinkSession: { basis: "that the two are not related", changedFirst: "one already gone is answered so" },
  setSessionVoid: { basis: "the Session shown", changedFirst: "sets the mark asked for; no words are touched" },
  setDiagramVoid: { basis: "the diagram shown", changedFirst: "sets the mark asked for; no words are touched" },
  setEvidenceVoid: {
    basis: "the evidence shown, which is never rewritten",
    changedFirst: "sets the mark asked for; no words are touched",
  },
  deleteSession: { basis: "the Session, whatever it holds", changedFirst: "deletes it, after a backup" },
  updateSessionTitle: { basis: "the title", changedFirst: "writes over it", uncalled: true },
  saveSessionEdits: {
    basis: "the revision the editor opened",
    sends: ["baseVersion"],
    changedFirst: "refused whole, nothing written",
  },
  updateSessionSummary: { basis: "the summary", changedFirst: "writes over it", uncalled: true },
  updateSessionWorkSummary: { basis: "the work summary", changedFirst: "writes over it", uncalled: true },
  pickFolder: { basis: NOTHING_READ, changedFirst: "opens the folder picker" },
  openDesktopAgentSetup: { basis: NOTHING_READ, changedFirst: "opens a window" },
  openDesktopPortSettings: { basis: NOTHING_READ, changedFirst: "opens a window" },
  setDesktopLanguage: { basis: NOTHING_READ, changedFirst: "sets the language asked for" },
  download: { basis: NOTHING_READ, changedFirst: "reads only" },
  scanUsage: { basis: NOTHING_READ, changedFirst: "counts tokens again" },
} satisfies { [Name in WriteName]?: Basis<SentField<ApiClient[Name]> | OwnArgument> };

const declared: Record<string, Basis<string>> = WRITES;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The method or arrow property each write method (`"POST"`, …) is sent from. */
function writesOf(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const visit = (node: ts.Node, owner: string): void => {
    const named = ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node) || ts.isFunctionDeclaration(node);
    const callable = named && (!ts.isPropertyAssignment(node) || ts.isArrowFunction(node.initializer));
    const name = callable && node.name ? node.name.getText(source) : owner;
    if (ts.isStringLiteralLike(node) && WRITE_METHODS.has(node.text) && !ts.isLiteralTypeNode(node.parent)) {
      names.push(name || `${file}: outside a function`);
    }
    ts.forEachChild(node, (child) => visit(child, name));
  };
  visit(source, "");
  return names;
}

const scripts = webSourceText(["**/*.ts", "**/*.vue"]);
const api = Object.entries(scripts).filter(([file]) => file.startsWith("api/"));
const callers = Object.entries(scripts).filter(([file]) => !file.startsWith("api/"));

describe("what a web write rests on", () => {
  it("is declared for every write the API client sends, and for nothing else", () => {
    const sent = api.flatMap(([file, text]) => writesOf(file, text));
    expect([...new Set(sent)].sort()).toEqual(Object.keys(declared).sort());
  });

  it("has no write sent past the API client", () => {
    const past = callers.filter(([, text]) =>
      /["'`](POST|PUT|PATCH|DELETE)["'`]|\bfetch\(["'`$/]|sendBeacon/.test(text),
    );
    expect(past.map(([file]) => file)).toEqual([]);
  });

  it("names the writes no screen calls", () => {
    const uncalled = Object.keys(declared).filter(
      (name) => !callers.some(([, text]) => new RegExp(`\\.${name}\\(`).test(text)),
    );
    expect(uncalled.sort()).toEqual(
      Object.entries(declared)
        .filter(([, write]) => write.uncalled)
        .map(([name]) => name)
        .sort(),
    );
  });

  it("is sent by the screens wherever a field carries it", () => {
    const unsent = Object.entries(declared).flatMap(([name, { sends = [] }]) =>
      sends
        .filter((field) => !callers.some(([, text]) => new RegExp(`\\b${field}\\b`).test(text)))
        .map((field) => [name, field]),
    );
    expect(unsent).toEqual([]);
  });

  it("is compared by every write that would touch somebody's words, but for these", () => {
    const gaps = Object.entries(declared).filter(([, { gap }]) => gap);
    expect(gaps.map(([name]) => name)).toEqual([
      "updateKnowledge",
      "setKnowledgeConvention",
      "keepKnowledgeFork",
      "updateProject",
      "reviewSessionDecision",
    ]);
  });
});
