// Prototype only: the indexed overlap comparison against the full one, on synthetic data.
import { describe, expect, it } from "vitest";
import { findKnowledgeCandidateOverlaps } from "../../../packages/storage/src/knowledge-candidate-overlap.js";
import { copyRows, fixture, seedKnowledge, type Fixture } from "../../../tests/helpers/repro-fixture.js";
import { buildIndex, createIndex, fullScan, indexed, type Candidate, type Scope } from "./overlap-index.js";

const SIZES = (process.env.WI_PROTO_SIZES ?? "10000,100000").split(",").map(Number);
/** Words in a body: 20-80 by default; WI_PROTO_BODY=300 gives 300-360 (about 2,500 characters). */
const BODY = Number(process.env.WI_PROTO_BODY ?? 20);

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Zipf-like words: word k is drawn about 1/k as often as word 1, so a few words are in most records. */
function vocabulary(size: number, next: () => number) {
  const words = Array.from({ length: size }, (_, index) => (index % 7 === 3 ? `詞彙${index}號` : `word${index}`));
  const harmonic = Math.log(size) + 0.5772;
  return () => words[Math.min(size - 1, Math.floor(Math.exp(next() * harmonic) - 1))]!;
}

function text(word: () => string, count: number) {
  return Array.from({ length: count }, word).join(" ");
}

/** Knowledge and candidate rows in every status, some outside the scope by time, status or request. */
function seed(f: Fixture, total: number, seedValue: number, shape: "zipf" | "identical" = "zipf") {
  const next = random(seedValue);
  const word = vocabulary(5000, next);
  const { owner } = seedKnowledge(f, 0, false);
  const session = (f.db.prepare("SELECT id FROM sessions LIMIT 1").get() as { id: string }).id;
  const request = f.store.requestKnowledgeCandidates(owner.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
  const template = f.db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(owner.id) as Record<
    string,
    unknown
  >;
  const addKnowledge = copyRows(f.db, "knowledge", template);
  const addCandidate = f.db.prepare(
    `INSERT INTO knowledge_candidates (id, request_id, project_id, session_id, kind, title, body, rationale, status, created_at)
     VALUES (?, ?, ?, ?, 'gotcha', ?, ?, 'r', ?, ?)`,
  );
  const same = text(word, 600);
  f.db.exec("BEGIN");
  for (let index = 0; index < total; index += 1) {
    const stamp = new Date(Date.UTC(2020, 0, 1) + index * 60_000).toISOString();
    const title = shape === "identical" ? "Same title words" : text(word, 3 + Math.floor(next() * 6));
    const body = shape === "identical" ? same : next() < 0.02 ? "" : text(word, BODY + Math.floor(next() * 60));
    if (index % 5 === 4) {
      const status = ["proposed", "rejected", "accepted"][Math.floor(next() * 3)]!;
      addCandidate.run(
        `c-${index}`,
        next() < 0.01 ? request.request.id : "other-request",
        owner.id,
        session,
        title,
        body || "b",
        status,
        stamp,
      );
    } else {
      addKnowledge({
        id: `k-${index}`,
        idempotency_key: `k-${index}`,
        title,
        body: body || "b",
        status: next() < 0.2 ? "archived" : "active",
        created_at: stamp,
        updated_at: stamp,
        session_id: session,
      });
    }
  }
  f.db.exec("COMMIT");
  const rows = f.db
    .prepare("SELECT title, body FROM knowledge WHERE project_id = ? ORDER BY created_at LIMIT 400")
    .all(owner.id) as Candidate[];
  const scope: Scope = {
    projectId: owner.id,
    requestId: request.request.id,
    createdAtOrBefore: new Date(Date.UTC(2020, 0, 1) + Math.floor(total * 0.98) * 60_000).toISOString(),
  };
  // Probes: exact copies, near copies (half the body replaced), title-only matches, a short one, an unrelated one, an empty-token one.
  const probes: Candidate[] = [
    rows[1]!,
    { title: rows[2]!.title, body: `${rows[2]!.body.split(" ").slice(0, 20).join(" ")} ${text(word, 20)}` },
    { title: rows[3]!.title, body: text(word, 40) },
    { title: text(word, 4), body: rows[4]!.body },
    { title: "word1", body: "word1" },
    { title: text(word, 5), body: text(word, 50) },
    { title: "!!!", body: "…" },
    { title: rows[5]!.title.toUpperCase(), body: `${rows[5]!.body} ${"filler ".repeat(700)}${rows[6]!.body}` },
  ];
  return { owner, scope, probes };
}

function createCandidateRequestStub(f: Fixture) {
  f.db.exec("PRAGMA foreign_keys = OFF");
}

describe("candidates.overlap from an inverted index", () => {
  it("the copy of the product's comparison is the product's, cut or not", () => {
    for (const total of [700, 1300]) {
      const f = fixture();
      createCandidateRequestStub(f);
      const { scope, probes } = seed(f, total, 7 + total);
      const product = findKnowledgeCandidateOverlaps(f.db, scope, probes);
      const copy = fullScan(f.db, scope, probes, 1000);
      expect(copy.overlaps).toEqual(
        product.overlaps.map((list) => list.map(({ type, id, status, score }) => ({ type, id, status, score }))),
      );
      expect(copy.cut).toBe(product.scan.state !== "complete");
    }
  });

  it("equals the full comparison on 60 random worlds, and the window does not", () => {
    let differsFromWindow = 0;
    let found = 0;
    for (let world = 0; world < 60; world += 1) {
      const f = fixture();
      createCandidateRequestStub(f);
      const { scope, probes } = seed(f, 300 + world * 60, 1000 + world);
      createIndex(f.db);
      buildIndex(f.db);
      const whole = fullScan(f.db, scope, probes, Number.MAX_SAFE_INTEGER);
      expect(indexed(f.db, scope, probes).overlaps).toEqual(whole.overlaps);
      found += whole.overlaps.flat().length;
      if (JSON.stringify(fullScan(f.db, scope, probes, 1000).overlaps) !== JSON.stringify(whole.overlaps))
        differsFromWindow += 1;
    }
    console.log(
      `\n### equivalence: 60 worlds, ${found} overlaps found; the 1,000 window answered differently in ${differsFromWindow} worlds`,
    );
    expect(found).toBeGreaterThan(100);
  });

  it.each(SIZES)("steps and milliseconds at %i records", (total) => {
    const f = fixture();
    createCandidateRequestStub(f);
    const { scope, probes } = seed(f, total, 42);
    createIndex(f.db);
    let start = performance.now();
    const built = buildIndex(f.db);
    const buildMs = performance.now() - start;
    start = performance.now();
    const whole = fullScan(f.db, scope, probes, Number.MAX_SAFE_INTEGER);
    const fullMs = performance.now() - start;
    start = performance.now();
    const windowed = fullScan(f.db, scope, probes, 1000);
    const windowMs = performance.now() - start;
    start = performance.now();
    const fast = indexed(f.db, scope, probes);
    const indexMs = performance.now() - start;
    expect(fast.overlaps).toEqual(whole.overlaps);
    // The worst single candidate: the long one (4,000 characters of body).
    start = performance.now();
    const one = indexed(f.db, scope, [probes[7]!]);
    const oneMs = performance.now() - start;
    console.log(
      `\n### ${total} records, ${probes.length} candidates, body ${BODY}+ words\n` +
        JSON.stringify(
          {
            index: {
              records: built.records,
              postings: built.postings,
              buildMs: Math.round(buildMs),
              msPerRecord: +(buildMs / built.records).toFixed(4),
            },
            full: { rowsRead: whole.rowsRead, ms: Math.round(fullMs) },
            window1000: {
              rowsRead: windowed.rowsRead,
              ms: Math.round(windowMs),
              sameAsFull: JSON.stringify(windowed.overlaps) === JSON.stringify(whole.overlaps),
            },
            indexed: { postings: fast.postings, lookups: fast.lookups, ms: +indexMs.toFixed(1), sameAsFull: true },
            longestCandidate: { postings: one.postings, ms: +oneMs.toFixed(1) },
          },
          null,
          1,
        ),
    );
  });

  it("worst case: every record holds the same 600 words", () => {
    for (const total of [10_000, 100_000].filter((size) => SIZES.includes(size))) {
      const f = fixture();
      createCandidateRequestStub(f);
      const { scope } = seed(f, total, 9, "identical");
      const probe = [f.db.prepare("SELECT title, body FROM knowledge WHERE id = 'k-1'").get() as Candidate];
      createIndex(f.db);
      const built = buildIndex(f.db);
      let start = performance.now();
      const whole = fullScan(f.db, scope, probe, Number.MAX_SAFE_INTEGER);
      const fullMs = performance.now() - start;
      start = performance.now();
      const fast = indexed(f.db, scope, probe);
      const indexMs = performance.now() - start;
      expect(fast.overlaps).toEqual(whole.overlaps);
      console.log(
        `\n### identical ${total}: ` +
          JSON.stringify({
            postingsStored: built.postings,
            full: { ms: Math.round(fullMs) },
            indexed: { postings: fast.postings, lookups: fast.lookups, ms: Math.round(indexMs) },
          }),
      );
    }
  });
});
