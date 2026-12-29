// 「只新增」匯入關聯，結果為什麼隨檔案的順序不同。用產品自己的 linkDisposition（先 pnpm build）。
// 兩種世界：第二筆是看過第一筆才寫的（after）；兩筆各寫各的（apart）。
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

/** 一台沒有這一對的電腦先拿到 `first`，再匯入 `file`：留下的列，和預覽有沒有說這一筆沒有取。 */
function imported(first, file, standing, strategy) {
  const answer = linkDisposition(first, file, standing, strategy);
  return { kept: answer === "update" ? file : first, told: ["newer", "both_changed"].includes(answer) };
}

const WORLDS = { after: ["newer", "older"], apart: ["diverged", "diverged"] };
for (const [world, [forward, backward]] of Object.entries(WORLDS))
  for (const strategy of ["merge", "newer-wins"]) {
    const count = { pairs: 0, differ: 0, neverTold: 0 };
    for (const one of LINKS)
      for (const two of LINKS) {
        if (one === two) continue;
        const [x, y] = [imported(one, two, forward, strategy), imported(two, one, backward, strategy)];
        count.pairs += 1;
        if (said(x.kept) === said(y.kept)) continue;
        count.differ += 1;
        count.neverTold += Number(!x.told && !y.told);
      }
    console.log(world, strategy, JSON.stringify(count));
  }
