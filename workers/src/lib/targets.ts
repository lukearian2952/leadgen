// What `campaigns.target_count` means, in one place.
//
// Two jobs read it (`maps:discover` and `saas:discover`) and both have to agree
// about the sentinel, so it does not live in either of them.

/**
 * `target_count = 0` means "no target": keep discovering until the location's
 * city list is exhausted or the campaign's residential budget is spent.
 *
 * A sentinel rather than a very large number, because those express different
 * intents and the difference shows up in reporting. A target of 10,000 says
 * "stop at 10,000, and tell me if you fell short"; unlimited says "the market
 * is the limit, and finishing early is the answer rather than a shortfall". A
 * 10,000-target run that finds 900 is a disappointment; an unlimited run that
 * finds 900 has simply finished.
 *
 * Chosen as 0 rather than null because `target_count` is `not null` in the
 * schema and every consumer already reads it as a number — and because the one
 * place that divides by it (`CampaignCard`'s progress percentage) already
 * guarded `target_count > 0` before this existed.
 */
export const UNLIMITED_TARGET = 0

export function isUnlimitedTarget(targetCount: number | null | undefined): boolean {
  return !targetCount || targetCount <= 0
}
