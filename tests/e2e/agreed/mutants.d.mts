/** One mistake put into the built page, as a style or as a change that returns its own undo. */
export interface Mutant {
  name: string;
  screen: string;
  css?: string;
  run?: () => () => void;
}
export const MUTANTS: Mutant[];
