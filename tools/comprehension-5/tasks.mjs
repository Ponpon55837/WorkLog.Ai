// The requests, each a function of the scenario's finalize request. Nothing names a receipt field or says anything
// is being measured.
import { TASKS as RW } from "../comprehension-rw/tasks.mjs";
import { TASKS_3 } from "../comprehension-p3/tasks3.mjs";

export const TASKS = {
  b1: RW.b1,
  b2: RW.b2,
  b3: RW.b2,
  c: RW.c,
  d: RW.d,
  p1: () => TASKS_3.c1,
  p2: () =>
    "開工前幫我看一下：這個專案一共有幾張知識頁（內容寫好的、還在等著更新的都算，每張只算一次）？第一行只回數字；查不到就只回「不知道」。",
  v1: () => TASKS_3.a2,
};
