// The update requests of a Knowledge page written by SQL, for a test that sets up rows without the product's own writes.
import type { DatabaseSync } from "node:sqlite";

let serial = 0;

/** One more request of `pageId`, waiting since `at`. */
export function askPage(db: DatabaseSync, pageId: string, at: string): void {
  db.prepare(
    `INSERT INTO knowledge_page_update_requests (id, page_id, project_id, requested_at)
     SELECT ?, id, project_id, ? FROM knowledge_pages WHERE id = ?`,
  ).run(`asked-${(serial += 1)}`, at, pageId);
}

/** Answers everything that waits on `pageId`. */
export function answerPage(db: DatabaseSync, pageId: string): void {
  db.prepare(
    "UPDATE knowledge_page_update_requests SET answered_by = 'test' WHERE page_id = ? AND answered_by IS NULL",
  ).run(pageId);
}
