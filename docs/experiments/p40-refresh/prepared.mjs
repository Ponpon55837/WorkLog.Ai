// 一個資料庫、一句 SQL，只 prepare 一次（產品的匯入本來就這樣寫）。
const kept = new WeakMap();
export function prepared(db, sql) {
  let statements = kept.get(db);
  if (!statements) kept.set(db, (statements = new Map()));
  let statement = statements.get(sql);
  if (!statement) statements.set(sql, (statement = db.prepare(sql)));
  return statement;
}
