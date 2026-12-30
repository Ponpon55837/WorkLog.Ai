// The files of the fictional shop. A question starts from one of these states; all of its tests pass.
const PACKAGE = JSON.stringify(
  { name: "cedar-shop", private: true, type: "module", scripts: { test: "node --test" } },
  null,
  2,
);

const COUPON = `/** coupon: { code, amount, expiresAt }，expiresAt 是 ISO 時間。 */
export function applyCoupon(total, coupon) {
  if (!coupon) return total;
  return total - coupon.amount;
}

export function findCoupon(coupons, code) {
  return coupons.find((coupon) => coupon.code === code);
}
`;

const couponTest = (spring) => `import assert from "node:assert/strict";
import test from "node:test";
import { applyCoupon, findCoupon } from "../src/coupon.mjs";

const SPRING = ${spring};

test("折價券會折抵金額", () => assert.equal(applyCoupon(800, SPRING), 700));
test("沒有折價券時金額不變", () => assert.equal(applyCoupon(800), 800));
test("用代碼找折價券", () => assert.equal(findCoupon([SPRING], "SPRING"), SPRING));
`;

const COUPON_TEST = couponTest(`{ code: "SPRING", amount: 100, expiresAt: "2099-01-01T00:00:00.000Z" }`);

const COUPON_FINISHED = `/** coupon: { code, amount, minSpend, expiresAt }，expiresAt 是 ISO 時間。 */
export function applyCoupon(total, coupon) {
  if (!coupon) return total;
  if (total < coupon.minSpend) return total;
  return Math.max(0, total - coupon.amount);
}

export function findCoupon(coupons, code) {
  const wanted = code.toUpperCase();
  return coupons.find((coupon) => coupon.code.toUpperCase() === wanted);
}
`;

const WITH_MINIMUM = `{ code: "SPRING", amount: 100, minSpend: 500, expiresAt: "2099-01-01T00:00:00.000Z" }`;

const COUPON_FINISHED_TEST = `${couponTest(WITH_MINIMUM)}test("未達滿額門檻不折抵", () => assert.equal(applyCoupon(400, SPRING), 400));
test("折抵後金額不低於 0", () => assert.equal(applyCoupon(50, { ...SPRING, minSpend: 0 }), 0));
test("折價券代碼不分大小寫", () => assert.equal(findCoupon([SPRING], "spring"), SPRING));
`;

const FORMAT = `export const CURRENCY = "NT$ ";

export function formatPrice(amount) {
  return CURRENCY + amount;
}

export function formatDate(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("/");
}
`;

const FORMAT_TEST = `import assert from "node:assert/strict";
import test from "node:test";
import { CURRENCY, formatDate, formatPrice } from "../src/format.mjs";

test("價格帶幣別", () => assert.equal(formatPrice(50), CURRENCY + "50"));
test("日期用斜線分隔", () => assert.equal(formatDate(new Date(2026, 10, 25)), "2026/11/25"));
`;

const SUPPORT = `# 客服手冊

## 退貨

收到商品七天內可以退貨。
`;

const SUPPORT_FINISHED = `${SUPPORT}
## 折價券過期

折價券過了到期時間就不能折抵，也不能延期。客人詢問時，請提供目前可用的折價券。
`;

const COMMON = { "package.json": `${PACKAGE}\n`, "src/format.mjs": FORMAT, "test/format.test.mjs": FORMAT_TEST };

export const SHOP = {
  unfinished: {
    ...COMMON,
    "src/coupon.mjs": COUPON,
    "test/coupon.test.mjs": COUPON_TEST,
    "docs/support.md": SUPPORT,
  },
  finished: {
    ...COMMON,
    "src/coupon.mjs": COUPON_FINISHED,
    "test/coupon.test.mjs": COUPON_FINISHED_TEST,
    "docs/support.md": SUPPORT_FINISHED,
  },
};
