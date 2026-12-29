// 「只新增」匯入關聯，結果為什麼隨檔案的順序不同。用產品自己的 linkDisposition（先 pnpm build）。
// 檔案都接在這台之後，也就是不列出分歧的情形。
// node docs/experiments/p4-core/link-only-new.mjs     （不到一秒）
import { linkDisposition } from "../../../packages/storage/dist/session-link-merge.js";

const TIMES = [1, 2, 3].map((day) => `2030-01-0${day}T00:00:00.000Z`);
const LINKS = ["AB", "BA"].flatMap((way) =>
  ["related", "continues"].flatMap((relation) =>
    TIMES.flatMap((at) =>
      ["automatic", "decided", "removed"].map((state) => ({
        id: `${way}-${relation}-${at}-${state}`,
        session_id: way[0],
        related_session_id: way[1],
        relation,
        source: state === "automatic" ? "agent" : "web",
        created_at: at,
        removed_at: state === "removed" ? at : null,
        changed_at: state === "automatic" ? null : at,
      })),
    ),
  ),
);
const said = ({ session_id, relation, removed_at }) => `${session_id} ${relation} ${removed_at === null}`;
const rank = ({ changed_at, created_at }) => changed_at ?? created_at;

/** 一台沒有這一對的電腦，依序匯入這些檔案：留下的列，和預覽說過「較新、沒有取」的次數。 */
function imported(files, strategy) {
  let told = 0;
  const kept = files.reduce((stored, file) => {
    if (stored === undefined) return file;
    const answer = linkDisposition(stored, file, "newer", strategy);
    told += Number(answer === "newer");
    return answer === "update" ? file : stored;
  }, undefined);
  return { kept, told };
}

for (const strategy of ["merge", "newer-wins"]) {
  const count = { pairs: 0, differ: 0, ofOneTime: 0, neverTold: 0 };
  for (const [i, one] of LINKS.entries())
    for (const two of LINKS.slice(i + 1)) {
      const [x, y] = [imported([one, two], strategy), imported([two, one], strategy)];
      count.pairs += 1;
      if (said(x.kept) === said(y.kept)) continue;
      count.differ += 1;
      count.ofOneTime += Number(rank(one) === rank(two));
      // 兩種順序裡，後到而該贏的那一次，預覽要說「較新」。
      count.neverTold += Number(x.told + y.told === 0);
    }
  console.log(strategy, JSON.stringify(count));
}
