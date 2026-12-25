// 記下原型自己（這個資料夾的檔案）送進資料庫的每一句 SQL。用法：WHOLE_SQL_LOG=<檔案> node --import ./record-sql.mjs run-pairs.mjs
import { appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const log = process.env.WHOLE_SQL_LOG;
const seen = new Set();
if (log)
  for (const name of ["prepare", "exec"]) {
    const real = DatabaseSync.prototype[name];
    DatabaseSync.prototype[name] = function (sql, ...rest) {
      if (!seen.has(sql)) {
        // 第一格是這裡，第二格是呼叫的人：只收這個資料夾的檔案，產品自己的 SQL 由產品的建置與測試負責。
        const caller = new Error().stack.split("\n")[2] ?? "";
        const file = /p40-(?:rebase|whole)\/([\w-]+\.mjs):(\d+)/.exec(caller);
        if (file) {
          seen.add(sql);
          appendFileSync(log, `${JSON.stringify({ at: `${file[1]}:${file[2]}`, call: name, sql })}\n`);
        }
      }
      return real.call(this, sql, ...rest);
    };
  }
