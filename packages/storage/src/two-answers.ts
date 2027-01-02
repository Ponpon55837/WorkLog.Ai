/**
 * A question of yes or no that may rest on a text nobody can read has two answers: `sure`, it holds whatever the text
 * said, and `possible`, it holds for something the text may have said. Each place that decides by one names which it
 * asks for. Turning an answer over swaps the two, so `possible` is never negated by itself. In SQL the same is NULL, with
 * `IS 1` for `sure` and `IS NOT 0` for `possible`.
 */
export interface TwoAnswers {
  readonly sure: boolean;
  readonly possible: boolean;
}

export const told = (holds: boolean): TwoAnswers => ({ sure: holds, possible: holds });

/** What a text nobody can read says of a question that it alone decides. */
export const UNTOLD: TwoAnswers = { sure: false, possible: true };

export const not = ({ sure, possible }: TwoAnswers): TwoAnswers => ({ sure: !possible, possible: !sure });

export const both = (one: TwoAnswers, other: TwoAnswers): TwoAnswers => ({
  sure: one.sure && other.sure,
  possible: one.possible && other.possible,
});
