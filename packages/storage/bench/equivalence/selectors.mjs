/** Rules that pick the inputs of a case from any database. They read with SQL only and break ties by id, so two identical copies give the same input. */
export function largestSessionProject(db) {
  return db
    .prepare(
      `SELECT p.id, p.root_path AS root FROM projects p
       JOIN sessions s ON s.project_id = p.id AND s.voided_at IS NULL
       WHERE p.status = 'tracked'
       GROUP BY p.id ORDER BY COUNT(*) DESC, p.id ASC LIMIT 1`,
    )
    .get();
}
