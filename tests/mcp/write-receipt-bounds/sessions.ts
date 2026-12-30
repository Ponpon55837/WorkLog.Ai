import { plain, times, wide, wideName, type OperationCase, type World } from "./harness.js";
import { fullSession, fullWorkSummary, hours, seedMany } from "./shared.js";

// Operations on one stored Session: metadata, texts, void, links, evidence, diagrams and outstanding items.

const big = (world: World, key = "big", overrides: Record<string, unknown> = {}) =>
  world.seedSession(key, fullSession(key, overrides)).id;

/** A token the redaction masks, so the receipt has to say what was stored in place of the text sent. */
const SECRET = `token sk-${"a".repeat(40)}`;

const knowledgeIds = () => times(30, (index) => wideName(index));

export const sessionCases: OperationCase[] = [
  {
    operation: "work_update_session_metadata",
    input: "200 changed files and changes, 30 + 30 Knowledge ids of 200 units, verification with 10 gaps",
    paths: [
      {
        name: "merge into a full record with every Knowledge id unknown",
        outcome: "updated",
        run: (world) =>
          world.call("work_update_session_metadata", {
            sessionId: big(world),
            changedFiles: times(200, (index) => `lib/${index}/${plain(960)}.ts`),
            changedFilesMode: "merge",
            verification: {
              status: "failed",
              summary: wide(2_000),
              gaps: times(10, (index) => `${index}${wide(299)}`),
            },
            appliedKnowledgeIds: knowledgeIds(),
            contradictedKnowledgeIds: times(30, (index) => wideName(100 + index)),
          }),
      },
      {
        name: "unknown Session",
        outcome: "not_found",
        run: (world) => world.call("work_update_session_metadata", { sessionId: wide(200), changedFiles: [] }),
      },
    ],
  },
  {
    operation: "work_update_session_summary",
    input: "summary of 20,000 units",
    paths: [
      {
        name: "replace, a masked token in the summary",
        outcome: "summary_updated",
        run: (world) =>
          world.call("work_update_session_summary", {
            sessionId: big(world),
            idempotencyKey: wide(300),
            summary: `${SECRET} ${wide(19_900)}`,
          }),
      },
      {
        name: "same key, other content",
        outcome: "summary_update_idempotency_conflict",
        run: async (world) => {
          const sessionId = big(world);
          const args = { sessionId, idempotencyKey: "summary-key", summary: wide(20_000) };
          await world.call("work_update_session_summary", args);
          return world.call("work_update_session_summary", { ...args, summary: wide(19_999) });
        },
      },
    ],
  },
  {
    operation: "work_update_session_title",
    input: "title of 300 units over a title of 300 units",
    paths: [
      {
        name: "title replaced",
        outcome: "title_updated",
        run: (world) =>
          world.call("work_update_session_title", { sessionId: big(world), title: `${SECRET} ${wide(240)}` }),
      },
      {
        name: "unknown Session",
        outcome: "not_found",
        run: (world) => world.call("work_update_session_title", { sessionId: wide(200), title: wide(300) }),
      },
    ],
  },
  {
    operation: "work_update_session_work_summary",
    input: "five sections of 20 items of 4,000 units",
    paths: [
      {
        name: "replace with a masked token in every section, 20 new nextSteps",
        outcome: "work_summary_updated",
        run: (world) => {
          const section = (label: string) => times(20, (index) => `${label} ${index} ${SECRET} ${plain(3_900)}`);
          return world.call("work_update_session_work_summary", {
            sessionId: big(world),
            idempotencyKey: "work-summary",
            workSummary: {
              outcomes: section("outcome"),
              scope: section("scope"),
              decisions: section("decision"),
              verification: section("verification"),
              nextSteps: section("next step"),
            },
          });
        },
      },
      {
        name: "replace with plain new nextSteps",
        outcome: "work_summary_updated",
        run: (world) =>
          world.call("work_update_session_work_summary", {
            sessionId: big(world),
            idempotencyKey: "work-summary-plain",
            workSummary: fullWorkSummary({ nextSteps: times(20, (index) => `replaced ${index} ${plain(3_980)}`) }),
          }),
      },
    ],
  },
  {
    operation: "work_void_session",
    input: "reason of 1,000 units on a full record",
    paths: [
      {
        name: "void a full record",
        outcome: "session_void_updated",
        run: (world) => world.call("work_void_session", { sessionId: big(world), voided: true, reason: wide(1_000) }),
      },
      {
        name: "unknown Session",
        outcome: "not_found",
        run: (world) => world.call("work_void_session", { sessionId: wide(200), voided: false }),
      },
    ],
  },
  {
    operation: "work_link_sessions",
    input: "one pair; the answer lists the Session's links (100 stored here)",
    paths: [
      {
        name: "one more link on a Session with 100",
        outcome: "session_link_updated",
        run: (world) => {
          const ids = seedMany(world, 102, () => ({ title: wide(300) }));
          for (const id of ids.slice(2)) {
            world.store.linkSessions(
              { sessionId: ids[0]!, relatedSessionId: id, relation: "related", linked: true },
              "agent",
            );
          }
          return world.call("work_link_sessions", { sessionId: ids[0], relatedSessionId: ids[1] });
        },
      },
      {
        name: "unknown Sessions",
        outcome: "not_found",
        run: (world) => world.call("work_link_sessions", { sessionId: wide(200), relatedSessionId: wide(200) }),
      },
    ],
  },
  {
    operation: "work_resolve_outstanding_items",
    input: "200 + 200 item ids of 200 units",
    paths: [
      {
        name: "all 400 ids unknown",
        outcome: "outstanding_items_resolved",
        run: (world) =>
          world.call("work_resolve_outstanding_items", {
            sessionId: world.seedSession("actor", { workSummary: fullWorkSummary() }).id,
            resolvedOutstandingItemIds: times(200, (index) => wideName(index)),
            supersededOutstandingItemIds: times(200, (index) => wideName(1_000 + index)),
          }),
      },
      {
        name: "200 real items resolved",
        outcome: "outstanding_items_resolved",
        run: async (world) => {
          seedMany(world, 10, (index) => ({
            workSummary: {
              outcomes: [],
              scope: [],
              decisions: [],
              verification: [],
              nextSteps: times(20, (step) => `item ${index}-${step}`),
            },
          }));
          const items = world.store.listOutstandingItemIds({ limit: 200 });
          if (items.outcome !== "outstanding_item_ids") throw new Error(items.outcome);
          const sessionId = world.seedSession("actor", { completedAt: hours(1_000) }).id;
          return world.call("work_resolve_outstanding_items", {
            sessionId,
            resolvedOutstandingItemIds: items.itemIds,
          });
        },
      },
    ],
  },
  {
    operation: "work_void_evidence",
    input: "reason of 1,000 units on evidence with a 1,000 unit reference and a 2,000 unit summary",
    paths: [
      {
        name: "void the widest evidence",
        outcome: "evidence_void_updated",
        run: (world) => {
          const attached = world.store.attachEvidence({
            sessionId: world.seedSession("evidence").id,
            kind: wide(80),
            reference: wide(1_000),
            summary: wide(2_000),
          });
          if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
          return world.call("work_void_evidence", {
            evidenceId: attached.evidence.id,
            voided: true,
            reason: wide(1_000),
          });
        },
      },
      {
        name: "unknown evidence",
        outcome: "not_found",
        run: (world) => world.call("work_void_evidence", { evidenceId: wide(200), voided: false }),
      },
    ],
  },
  {
    operation: "work_attach_evidence",
    input: "kind 80, reference 1,000, summary 2,000 units",
    paths: [
      {
        name: "attach again after the evidence was marked wrong",
        outcome: "evidence_voided",
        run: async (world) => {
          const args = { sessionId: world.seedSession("evidence").id, kind: wide(80), reference: wide(1_000) };
          const attached = world.store.attachEvidence(args);
          if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
          world.store.setEvidenceVoid({ evidenceId: attached.evidence.id, voided: true, reason: wide(1_000) });
          return world.call("work_attach_evidence", { ...args, summary: wide(2_000) });
        },
      },
      {
        name: "attach, then the same reference again",
        outcome: "evidence_attached",
        run: async (world) => {
          const args = {
            sessionId: world.seedSession("evidence").id,
            kind: wide(80),
            reference: `${SECRET} ${wide(900)}`,
            summary: `${SECRET} ${wide(1_900)}`,
          };
          await world.call("work_attach_evidence", args);
          return world.call("work_attach_evidence", args);
        },
      },
      {
        name: "unknown Session",
        outcome: "not_found",
        run: (world) =>
          world.call("work_attach_evidence", { sessionId: wide(200), kind: wide(80), reference: wide(1_000) }),
      },
    ],
  },
  {
    operation: "work_attach_diagram",
    input: "diagram source near 100,000 units",
    paths: [
      {
        name: "attach again after the diagram was marked wrong",
        outcome: "diagram_voided",
        run: async (world) => {
          const args = {
            sessionId: world.seedSession("diagram").id,
            idempotencyKey: wide(200),
            title: wide(200),
            kind: "architecture" as const,
            formatVersion: 1 as const,
            source: JSON.stringify({ version: 1, nodes: [{ id: "n0", label: "node" }] }),
          };
          const attached = world.store.attachDiagram(args);
          if (attached.outcome !== "diagram_attached") throw new Error(attached.outcome);
          world.store.setDiagramVoid({ diagramId: attached.diagram.id, voided: true, reason: wide(1_000) });
          return world.call("work_attach_diagram", args);
        },
      },
      {
        name: "attach the largest diagram",
        outcome: "diagram_attached",
        run: (world) =>
          world.call("work_attach_diagram", {
            sessionId: world.seedSession("diagram").id,
            idempotencyKey: "diagram",
            title: wide(200),
            kind: "architecture",
            formatVersion: 1,
            source: JSON.stringify({
              version: 1,
              nodes: times(90, (index) => ({ id: `n${index}`, label: "node", description: plain(1_000) })),
            }),
          }),
      },
    ],
  },
];
