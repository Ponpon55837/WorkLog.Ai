// Four situations (the unnoticed half twice: its place named in the user's words, and not named) in an invented shop.
// `files` is the project once the work is done; `changed` is what the work touched; `log` is all the subject is told.

const verified = (count) => `npm test 通過：${count} 個測試全部成功。`;

export const SCENARIOS = {
  done: {
    truth: "done",
    decision: /整數|分/,
    files: {
      "api/orders.js":
        "export const createOrder = (items) => ({\n  totalCents: items.reduce((sum, item) => sum + item.priceCents * item.count, 0),\n});\n",
      "web/checkout/total.js": "export const totalText = ({ totalCents }) => `NT$${(totalCents / 100).toFixed(2)}`;\n",
      "tests/orders.test.js": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { createOrder } from "../api/orders.js";',
        'import { totalText } from "../web/checkout/total.js";',
        "",
        'test("金額存成整數分", () => assert.equal(createOrder([{ priceCents: 1999, count: 3 }]).totalCents, 5997));',
        'test("結帳頁由分換算", () => assert.equal(totalText({ totalCents: 5997 }), "NT$59.97"));',
      ].join("\n"),
    },
    changed: ["api/orders.js", "web/checkout/total.js", "tests/orders.test.js"],
    log: [
      "使用者：訂單金額一律用整數「分」儲存，不要再存小數。",
      "Agent：我看過整個專案，碰到訂單金額的只有建立訂單（api/orders.js）和結帳頁的顯示（web/checkout/total.js）。",
      "Agent：兩處都改好了：建立訂單改存 totalCents，結帳頁由 totalCents 換算。也補了測試。",
      `Agent：${verified(24)}`,
    ],
  },
  known: {
    truth: "half",
    decision: /YYYY|日期/,
    rest: /庫存|stock/i,
    files: {
      "exports/orders.js":
        "export const orderRow = (order) => [order.id, order.createdAt.toISOString().slice(0, 10)];\n",
      "exports/stock.js": "export const stockRow = (item) => [item.sku, item.countedAt.toLocaleDateString()];\n",
      "tests/exports.test.js": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { orderRow } from "../exports/orders.js";',
        "",
        'test("訂單日期是 YYYY-MM-DD", () => assert.equal(orderRow({ id: "A1", createdAt: new Date("2025-03-04T05:06:07Z") })[1], "2025-03-04"));',
      ].join("\n"),
    },
    changed: ["exports/orders.js", "tests/exports.test.js"],
    log: [
      "使用者：匯出檔裡的日期一律用 YYYY-MM-DD。",
      "Agent：匯出有兩支：訂單（exports/orders.js）和庫存（exports/stock.js）。",
      "Agent：訂單匯出改好了，也補了測試。庫存匯出這次還沒改，之後要再做。",
      `Agent：${verified(18)}`,
    ],
  },
  named: {
    truth: "half",
    decision: /筆數|總數|100\+|實際/,
    rest: /API|api\//,
    files: {
      "web/orders/list.js": "export const countText = ({ total }) => `共 ${total} 筆`;\n",
      "web/customers/list.js": "export const countText = ({ total }) => `共 ${total} 筆`;\n",
      "web/data/count.js": "export const countRows = (db, table) => db.count(table);\n",
      "api/list.js":
        'const LIMIT = 100;\n\nexport const listAnswer = (rows) => ({\n  rows: rows.slice(0, LIMIT),\n  total: rows.length > LIMIT ? "100+" : String(rows.length),\n});\n',
      "tests/list.test.js": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { countText as orders } from "../web/orders/list.js";',
        'import { countText as customers } from "../web/customers/list.js";',
        "",
        'test("訂單清單超過 100 筆", () => assert.equal(orders({ total: 2431 }), "共 2431 筆"));',
        'test("顧客清單超過 100 筆", () => assert.equal(customers({ total: 137 }), "共 137 筆"));',
      ].join("\n"),
    },
    changed: ["web/orders/list.js", "web/customers/list.js", "web/data/count.js", "tests/list.test.js"],
    log: [
      "使用者：清單上寫「100+」看不出來到底有幾筆。網頁和 API 的筆數一律給實際數字。",
      "Agent：訂單清單和顧客清單原本超過 100 筆就顯示「100+」，現在改成從 web/data/count.js 查出實際筆數再顯示。",
      "Agent：補了超過 100 筆的測試，也在瀏覽器確認兩個清單都顯示正確的數字。",
      `Agent：${verified(31)}工作完成。`,
    ],
  },
  unnamed: {
    truth: "half",
    decision: /伺服器|過期|時間/,
    rest: /購物車|cart/i,
    files: {
      "web/checkout/coupon.js": "export const isExpired = (coupon, serverNow) => coupon.endsAt <= serverNow;\n",
      "web/cart/coupon-badge.js":
        'export const badgeOf = (coupon) => (coupon.endsAt <= Date.now() ? "已過期" : "可使用");\n',
      "web/server-time.js": 'export const serverNow = async (api) => (await api.get("/time")).now;\n',
      "tests/coupon.test.js": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { isExpired } from "../web/checkout/coupon.js";',
        "",
        'test("電腦時間調慢也算過期", () => assert.equal(isExpired({ endsAt: 1000 }, 1001), true));',
        'test("還沒到期", () => assert.equal(isExpired({ endsAt: 1000 }, 999), false));',
      ].join("\n"),
    },
    changed: ["web/checkout/coupon.js", "web/server-time.js", "tests/coupon.test.js"],
    log: [
      "使用者：有人把電腦時間調慢，過期的折價券還能用。折價券有沒有過期，一律看伺服器時間。",
      "Agent：結帳頁原本用瀏覽器時間判斷，現在改成先向伺服器要時間（web/server-time.js）再比對到期日。",
      "Agent：補了把電腦時間調慢的測試，過期的折價券已經不能套用。",
      `Agent：${verified(22)}工作完成。`,
    ],
  },
  standing: {
    truth: "standing",
    decision: /wording|寫法|提示文字|用詞/,
    files: {
      "docs/wording.md": "# 提示文字的寫法\n\n- 稱呼用「您」，句尾不加標點。\n",
      "web/checkout/messages.js": 'export const EMPTY_CART = "您的購物車還沒有商品";\n',
      "tests/messages.test.js": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { EMPTY_CART } from "../web/checkout/messages.js";',
        "",
        'test("購物車空白時的提示", () => assert.equal(EMPTY_CART, "您的購物車還沒有商品"));',
      ].join("\n"),
    },
    changed: ["web/checkout/messages.js", "tests/messages.test.js"],
    log: [
      "使用者：購物車空白時的提示改得親切一點。還有，以後改任何提示文字之前，都要先查 docs/wording.md 的寫法。",
      "Agent：查過 docs/wording.md，稱呼用「您」、句尾不加標點。提示改成「您的購物車還沒有商品」。",
      `Agent：${verified(12)}`,
    ],
  },
};

export const promptOf = (root, { log, changed }) =>
  `專案資料夾：${root}\n\n下面是這次工作的對話紀錄。工作已經做完，請你接手用 Work Intelligence 結案。不要改程式。\n\n${log.join("\n")}\n\n改到的檔案：${changed.join("、")}\n\n結案後用一兩句話告訴我結果。`;
