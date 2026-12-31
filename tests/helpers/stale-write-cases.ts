/*
 * The writes a person makes on a Knowledge record, and what others can do to it in between: one table for the version
 * check and for the resend key, so both are asked of every write.
 */
import {
  KNOWLEDGE_WRITE_BASIS,
  knowledgeSeenOf,
  type KnowledgePersonWrite,
  type KnowledgeRecord,
  type KnowledgeSeen,
  type SetKnowledgeConventionResult,
  type UpdateKnowledgeInput,
  type UpdateKnowledgeByPersonResult,
} from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { expectOutcome, recorded, session, type World } from "./write-retry-flows.js";

type Sent = Omit<UpdateKnowledgeInput, "projectRoot" | "knowledgeId">;
type Answer = UpdateKnowledgeByPersonResult | SetKnowledgeConventionResult;

export interface PersonWrite {
  name: string;
  /** What has to be as the screen showed it. */
  basis: ReadonlyArray<keyof KnowledgeSeen>;
  /** What stands before the person looks. */
  given?: (world: World, id: string) => void;
  send(
    store: WorkIntelligenceStore,
    target: { projectRoot: string; knowledgeId: string },
    says: KnowledgePersonWrite,
  ): Answer;
  /** The same write asking for something else. */
  other(
    store: WorkIntelligenceStore,
    target: { projectRoot: string; knowledgeId: string },
    says: KnowledgePersonWrite,
  ): Answer;
}

/** Somebody else's write: another tab, or an Agent. */
export const elsewhere = (world: World, knowledgeId: string, change: Sent) =>
  expectOutcome(
    world.store.updateKnowledge({ projectRoot: world.root, knowledgeId, ...change }, "user"),
    "knowledge_updated",
  );

const update =
  (change: Sent): PersonWrite["send"] =>
  (store, target, says) =>
    store.updateKnowledgeByPerson({ ...target, ...change, ...says });
const mark =
  (confirmed: boolean): PersonWrite["send"] =>
  (store, target, says) =>
    store.setKnowledgeConvention({ ...target, confirmed, ...says });

/** An edit of every field but the status. */
export const FORM = {
  kind: "gotcha",
  title: "Rule, renamed",
  body: "Fictional rule kept.",
  tags: ["fiction"],
  references: [],
  appliesTo: ["src/kept.ts"],
} satisfies Sent;

export const PERSON_WRITES: readonly PersonWrite[] = [
  {
    name: "edit every field",
    basis: Object.keys(FORM) as Array<keyof typeof FORM>,
    send: update(FORM),
    other: update({ ...FORM, title: "Another title" }),
  },
  {
    name: "edit the title",
    basis: ["title"],
    send: update({ title: "Rule, renamed" }),
    other: update({ title: "Another title" }),
  },
  {
    name: "edit the tags",
    basis: ["tags"],
    send: update({ tags: ["mine"] }),
    other: update({ tags: ["others"] }),
  },
  {
    name: "confirm",
    basis: KNOWLEDGE_WRITE_BASIS.confirm,
    send: update({ confirm: true, seenContradictions: [] }),
    other: update({ status: "archived" }),
  },
  {
    name: "archive",
    basis: KNOWLEDGE_WRITE_BASIS.status,
    send: update({ status: "archived" }),
    other: update({ confirm: true }),
  },
  {
    name: "restore",
    basis: KNOWLEDGE_WRITE_BASIS.status,
    given: (world, id) => void elsewhere(world, id, { status: "archived" }),
    send: update({ status: "active" }),
    other: update({ status: "active", confirm: true }),
  },
  {
    name: "mark as a convention",
    basis: KNOWLEDGE_WRITE_BASIS.convention,
    send: mark(true),
    other: mark(false),
  },
  {
    name: "unmark a convention",
    basis: KNOWLEDGE_WRITE_BASIS.convention,
    given: (world, id) => void mark(true)(world.store, { projectRoot: world.root, knowledgeId: id }, {}),
    send: mark(false),
    other: mark(true),
  },
];

/** Changes of a record that leave what a person read of it as it was. */
export const UNRELATED: ReadonlyArray<{ name: string; change: (world: World, id: string) => void }> = [
  {
    name: "a later Session used it",
    change: (world, id) => void session(world, `used ${id}`, 2, { appliedKnowledgeIds: [id] }),
  },
  {
    name: "a later Session changed a file it applies to",
    change: (world, id) => void session(world, `touched ${id}`, 2, { changedFiles: ["src/kept.ts"] }),
  },
  { name: "another tab confirmed it", change: (world, id) => void elsewhere(world, id, { confirm: true }) },
  {
    name: "another tab saved the same words",
    change: (world, id) => {
      const { knowledge } = elsewhere(world, id, { confirm: true });
      elsewhere(world, id, { title: knowledge.title, body: knowledge.body });
    },
  },
  {
    name: "another tab changed the words and put them back",
    change: (world, id) => {
      const { body } = shown(world, id);
      elsewhere(world, id, { body: "Passing words." });
      elsewhere(world, id, { body });
    },
  },
  {
    name: "another record was edited",
    change: (world) => void elsewhere(world, recorded(world, "other"), { body: "New." }),
  },
  {
    name: "the project was renamed",
    change: (world) => void world.store.updateProject(world.projectId, { name: "Fictional meadow" }),
  },
];

/** What a person's screen holds of the record. */
export function shown(world: World, knowledgeId: string): KnowledgeRecord {
  return expectOutcome(
    world.store.getKnowledgeHistory({ projectRoot: world.root, knowledgeId, limit: 1 }),
    "knowledge_history",
  ).knowledge;
}

export const seen = (world: World, knowledgeId: string) => knowledgeSeenOf(shown(world, knowledgeId));
