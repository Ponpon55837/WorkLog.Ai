import { throughIndex } from "../database-schema.js";

/**
 * Whether the person asked for the outstanding item `i`, by adding it or by opening it again (#747):
 * wanted(i) ⟺ ∃ event w of i : w is a person's ∧ w.to = pending.
 */
export const WANTED_SQL = `EXISTS (
  SELECT 1 FROM ${throughIndex("idx_outstanding_item_events_item", "wanting")}
  WHERE wanting.item_id = i.id AND wanting.to_status = 'pending' AND wanting.source = 'web')`;
