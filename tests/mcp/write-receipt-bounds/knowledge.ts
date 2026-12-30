import { plain, times, wide, wideName, type OperationCase, type World } from "./harness.js";
import { fullWorkSummary, hours, seedMany, unregisteredPath } from "./shared.js";

// Knowledge, Knowledge candidates and Knowledge pages.

const knowledgeFields = (index = 0) => ({
  kind: "decision",
  title: wide(300),
  body: wide(20_000),
  tags: times(30, (tag) => `${tag}${wide(78)}`),
  references: times(30, (reference) => `docs/${index}/${reference}/${plain(960)}`),
  appliesTo: times(30, (entry) => `src/${index}/${entry}/${plain(960)}`),
});

const record = (world: World) => {
  const result = world.store.recordKnowledge(
    {
      projectRoot: world.root,
      idempotencyKey: "seed-knowledge",
      ...knowledgeFields(),
      kind: "decision",
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
};

/** Ten candidate source Sessions with every text the candidate context returns at its limit. */
const candidateRequest = (world: World) => {
  seedMany(world, 10, () => ({
    title: wide(300),
    summary: wide(20_000),
    workSummary: fullWorkSummary(),
    handoffContent: plain(200_000),
  }));
  const result = world.store.requestKnowledgeCandidates(world.root);
  if (result.outcome !== "knowledge_candidate_request") throw new Error(result.outcome);
  return result.request;
};

const candidates = (sourceSessionId: string) =>
  times(30, (index) => ({
    ...knowledgeFields(index),
    sourceSessionId,
    title: `${index}${wide(298)}`,
    body: plain(20_000),
    tags: times(30, (tag) => `${tag}${plain(78)}`),
    references: times(10, (reference) => `docs/${index}/${reference}/${plain(960)}`),
    appliesTo: times(10, (entry) => `src/${index}/${entry}/${plain(960)}`),
    rationale: plain(2_000),
  }));

const PAGE = "architecture";
const HEADINGS = times(12, (index) => `${index}${wide(118)}`);

const sections = (sources: string[]) =>
  HEADINGS.map((heading) => ({ heading, content: wide(666), sourceSessionIds: sources }));

/** The page itself is created by a request made for it. */
const createPage = (world: World) => {
  const result = world.store.requestKnowledgePageUpdate({
    projectRoot: world.root,
    slug: PAGE,
    title: wide(80),
    question: wide(300),
  });
  if (result.outcome !== "knowledge_page_update_requested") throw new Error(result.outcome);
};

/** A saved page at its limits: 12 sections, 8,000 content units, 20 sources each; and the read's token. */
const fullPage = (world: World, sessions = 20) => {
  const ids = seedMany(world, sessions, () => ({ title: wide(300) }));
  createPage(world);
  const saved = world.store.saveKnowledgePage({
    projectRoot: world.root,
    slug: PAGE,
    idempotencyKey: "seed-page",
    sections: sections(ids.slice(0, 20)),
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  // The save above names no request, so the one that made the page is answered here.
  const { id: pageId, updateRequests = [] } = saved.page;
  world.store.answerKnowledgePageRequests({
    pageId,
    answer: "checked",
    requestIds: updateRequests.map(({ id }) => id),
  });
  const read = world.store.getKnowledgePageContext({ projectRoot: world.root, slug: PAGE });
  if (!("reviewToken" in read) || !read.reviewToken) throw new Error("No review token.");
  return { ids, reviewToken: read.reviewToken };
};

const save = (world: World, args: Record<string, unknown>) =>
  world.call("work_save_knowledge_page", { projectRoot: world.root, slug: PAGE, ...args });

export const knowledgeCases: OperationCase[] = [
  {
    operation: "work_record_knowledge",
    input: "body 20,000, title 300, 30 tags, 30 references and 30 appliesTo entries of 1,000 units",
    paths: [
      {
        name: "record, then the same key again",
        outcome: "knowledge_recorded",
        run: async (world) => {
          const args = { projectRoot: world.root, idempotencyKey: "record", ...knowledgeFields() };
          await world.call("work_record_knowledge", args);
          return world.call("work_record_knowledge", args);
        },
      },
      {
        name: "unknown source Session",
        outcome: "not_found",
        run: (world) =>
          world.call("work_record_knowledge", {
            projectRoot: world.root,
            idempotencyKey: "record",
            ...knowledgeFields(),
            sessionId: wide(200),
          }),
      },
      unregisteredPath("work_record_knowledge", { idempotencyKey: "record", ...knowledgeFields() }),
    ],
  },
  {
    operation: "work_update_knowledge",
    input: "every field of the Knowledge at its limit",
    paths: [
      {
        name: "replace every field",
        outcome: "knowledge_updated",
        run: (world) =>
          world.call("work_update_knowledge", {
            projectRoot: world.root,
            knowledgeId: record(world),
            ...knowledgeFields(1),
          }),
      },
      {
        name: "unknown Knowledge",
        outcome: "not_found",
        run: (world) =>
          world.call("work_update_knowledge", { projectRoot: world.root, knowledgeId: wide(200), confirm: true }),
      },
      unregisteredPath("work_update_knowledge", { knowledgeId: "k", confirm: true }),
    ],
  },
  {
    operation: "work_request_knowledge_candidates",
    input: "projectRoot; the answer lists at most 10 source Sessions",
    paths: [
      {
        name: "request opened, then returned again",
        outcome: "knowledge_candidate_request",
        run: async (world) => {
          seedMany(world, 12);
          await world.call("work_request_knowledge_candidates", { projectRoot: world.root });
          return world.call("work_request_knowledge_candidates", { projectRoot: world.root });
        },
      },
      unregisteredPath("work_request_knowledge_candidates", {}),
    ],
  },
  {
    operation: "work_get_knowledge_candidate_context",
    input: "10 source Sessions with every returned text at its limit",
    paths: [
      {
        name: "context of a full request",
        outcome: "knowledge_candidate_context",
        run: (world) => world.call("work_get_knowledge_candidate_context", { requestId: candidateRequest(world).id }),
      },
      {
        name: "unknown request",
        outcome: "not_found",
        run: (world) => world.call("work_get_knowledge_candidate_context", { requestId: wide(200) }),
      },
    ],
  },
  {
    operation: "work_submit_knowledge_candidates",
    input: "30 candidates, about 1.4 MB of the 1.5 MB request limit",
    paths: [
      {
        name: "submit, then the same payload again",
        outcome: "knowledge_candidates_submitted",
        run: async (world) => {
          seedMany(world, 1);
          const request = world.store.requestKnowledgeCandidates(world.root);
          if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
          const args = { requestId: request.request.id, candidates: candidates(request.request.sourceSessionIds[0]!) };
          await world.call("work_submit_knowledge_candidates", args);
          return world.call("work_submit_knowledge_candidates", args);
        },
      },
      {
        name: "source Session outside the request",
        outcome: "invalid_candidates",
        run: (world) => {
          seedMany(world, 1);
          const request = world.store.requestKnowledgeCandidates(world.root);
          if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
          return world.call("work_submit_knowledge_candidates", {
            requestId: request.request.id,
            candidates: candidates(wide(200)).slice(0, 1),
          });
        },
      },
    ],
  },
  {
    operation: "work_request_knowledge_page_update",
    input: "title 80 and question 300 units; the answer carries the stored page",
    paths: [
      {
        name: "request an update of a full page",
        outcome: "knowledge_page_update_requested",
        run: (world) => {
          fullPage(world);
          return world.call("work_request_knowledge_page_update", {
            projectRoot: world.root,
            slug: PAGE,
            title: wide(80),
            question: wide(300),
          });
        },
      },
      {
        name: "unknown slug without a title",
        outcome: "invalid_page",
        run: (world) =>
          world.call("work_request_knowledge_page_update", { projectRoot: world.root, slug: "a".repeat(40) }),
      },
      unregisteredPath("work_request_knowledge_page_update", { slug: PAGE }),
    ],
  },
  {
    operation: "work_save_knowledge_page",
    input: "12 sections, 8,000 content units, up to 200 sources a section",
    paths: [
      {
        name: "first whole-page save",
        outcome: "knowledge_page_saved",
        run: (world) => {
          createPage(world);
          return save(world, {
            idempotencyKey: "whole",
            sections: sections(seedMany(world, 20, () => ({ title: wide(300) }))),
          });
        },
      },
      {
        name: "section update citing 200 Sessions each, the older 180 dropped",
        outcome: "knowledge_page_saved",
        run: (world) => {
          const { ids, reviewToken } = fullPage(world, 200);
          return save(world, { idempotencyKey: "sections", reviewToken, upsertSections: sections(ids) });
        },
      },
      {
        name: "every cited Session unknown",
        outcome: "invalid_sources",
        run: (world) => {
          createPage(world);
          return save(world, {
            idempotencyKey: "invalid",
            sections: HEADINGS.map((heading, section) => ({
              heading,
              content: wide(666),
              sourceSessionIds: times(200, (index) => `${section}-${index}-${plain(190)}`),
            })),
          });
        },
      },
      unregisteredPath("work_save_knowledge_page", {
        slug: PAGE,
        idempotencyKey: "unregistered",
        sections: sections(["s"]),
      }),
    ],
  },
  {
    operation: "work_mark_knowledge_page_checked",
    input: "throughSessionId and reviewToken on a full page",
    paths: [
      {
        name: "checked through the last Session a read listed",
        outcome: "knowledge_page_checked",
        run: (world) => {
          fullPage(world);
          world.seedSession("newest", { completedAt: hours(500) });
          // A check may only pass what a read returned, so it names the last Session this one listed.
          const read = world.store.getKnowledgePageContext({ projectRoot: world.root, slug: PAGE });
          if (!("mode" in read)) throw new Error("Expected a review read.");
          const { reviewToken } = read;
          const sessionId = read.sessions.at(-1)!.id;
          return world.call("work_mark_knowledge_page_checked", {
            projectRoot: world.root,
            slug: PAGE,
            throughSessionId: sessionId,
            reviewToken,
          });
        },
      },
      {
        name: "unknown page",
        outcome: "not_found",
        run: (world) =>
          world.call("work_mark_knowledge_page_checked", {
            projectRoot: world.root,
            slug: "a".repeat(40),
            throughSessionId: wideName(1),
          }),
      },
      unregisteredPath("work_mark_knowledge_page_checked", { slug: PAGE, throughSessionId: "s" }),
    ],
  },
];
