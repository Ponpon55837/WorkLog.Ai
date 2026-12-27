/** The ways a list's first page can state its total. `fields` are added to the page before its items. */
export const WORDINGS = {
  total: { label: "甲", fields: (total) => ({ total }) },
  totalMatching: { label: "乙", fields: (total) => ({ totalMatching: total }) },
  totalReturned: { label: "丙", fields: (total, returned) => ({ total, returned }) },
  none: { label: "丁", fields: () => ({}) },
};

const NO_TOTAL = "; there is no total";

/** The first page with the wording's fields put just before `items`; every other key keeps its place. */
export function withTotal(page, wording, total) {
  const fields = WORDINGS[wording].fields(total, page.items.length);
  return Object.fromEntries(
    Object.entries(page).flatMap((entry) => (entry[0] === "items" ? [...Object.entries(fields), entry] : [entry])),
  );
}

/** The operation's own contract. It says "there is no total", which is only true of the control. */
export const contractFor = (wording, contract) => (wording === "none" ? contract : contract.replace(NO_TOTAL, ""));
