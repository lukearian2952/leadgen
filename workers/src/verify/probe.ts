// How a ladder of candidate addresses is spent against the verifier.
//
// Every candidate used to be submitted in one batch, which meant a lead on a
// catch-all domain cost a full ladder of credits to learn the one thing the
// first answer already said: that this domain answers "deliverable" to
// everything and no amount of further probing will distinguish a real mailbox
// from a guess.
//
// The ladder is now spent in at most two rounds:
//
//   round 1   the single best candidate.
//               deliverable            → done, and nothing else is bought
//               risky / catch-all      → STOP. The domain cannot answer the
//                                        question, so more probes buy noise.
//               undeliverable/unknown  → the shape was wrong, not the domain
//
//   round 2   every remaining candidate, in one batch — reached only from an
//             undeliverable first answer.
//
// The asymmetry is the point. An undeliverable answer is information about one
// mailbox and says nothing about the next; a catch-all answer is information
// about the *domain* and says everything about the next.

import type { VerifyResult } from './types.js'
import type { Candidate, HybridOutcome } from './hybrid.js'

/** Anything with a `verify` shaped like the hybrid router's. */
export interface LadderVerifier {
  verify(campaignId: string, candidates: Candidate[]): Promise<HybridOutcome>
}

export type LadderStop =
  | 'deliverable'       // a mailbox was confirmed
  | 'catch_all'         // the domain answers yes to everything
  | 'exhausted'         // every candidate was tried and none was deliverable
  | 'no_candidates'

export interface LadderOutcome {
  results: VerifyResult[]
  /** The deliverable, non-catch-all result, when there was one. */
  hit: VerifyResult | null
  stop: LadderStop
  /** How many addresses were actually submitted. The number this exists to cut. */
  checked: number
  rounds: number
  stats: HybridOutcome['stats']
}

const EMPTY_STATS: HybridOutcome['stats'] = {
  verifySvcChecks: 0, paidChecks: 0, spendCents: 0, budgetExhausted: false,
  bothRan: 0, agreed: 0, byProvider: {}, reroutedToFallback: false,
}

function merge(a: HybridOutcome['stats'], b: HybridOutcome['stats']): HybridOutcome['stats'] {
  const byProvider = { ...a.byProvider }
  for (const [k, v] of Object.entries(b.byProvider)) byProvider[k] = (byProvider[k] ?? 0) + v
  return {
    verifySvcChecks: a.verifySvcChecks + b.verifySvcChecks,
    paidChecks: a.paidChecks + b.paidChecks,
    spendCents: a.spendCents + b.spendCents,
    budgetExhausted: a.budgetExhausted || b.budgetExhausted,
    bothRan: a.bothRan + b.bothRan,
    agreed: a.agreed + b.agreed,
    byProvider,
    reroutedToFallback: a.reroutedToFallback || b.reroutedToFallback,
  }
}

/** A usable address: the server said it exists, and not by saying yes to all. */
export function isHit(r: VerifyResult): boolean {
  return r.status === 'safe' && !r.is_catch_all
}

/**
 * A verdict that tells us the *domain* cannot be probed, so the rest of the
 * ladder is unbuyable information.
 *
 * `risky` is included on the verifier's own terms: the Apify verifier returns
 * it for a catch-all server (alongside `is_catch_all`) and for a mailbox it
 * reached but distrusts. Either way the next guess on the same domain inherits
 * the same doubt.
 */
export function isDomainVerdict(r: VerifyResult): boolean {
  return r.is_catch_all || r.status === 'risky'
}

/**
 * Spend a candidate ladder against the verifier.
 *
 * `candidates` must already be in preference order — the first is the one the
 * single probe is spent on, so it should be the learned domain pattern or the
 * address actually published on the site, never an arbitrary guess.
 */
export async function probeLadder(
  verifier: LadderVerifier,
  campaignId: string,
  candidates: Candidate[],
): Promise<LadderOutcome> {
  if (!candidates.length) {
    return { results: [], hit: null, stop: 'no_candidates', checked: 0, rounds: 0, stats: EMPTY_STATS }
  }

  const [first, ...rest] = candidates

  const round1 = await verifier.verify(campaignId, [first])
  let stats = merge(EMPTY_STATS, round1.stats)
  const results = [...round1.results]

  const firstResult = results.find(r => r.email === first.email) ?? results[0]

  if (firstResult && isHit(firstResult)) {
    return { results, hit: firstResult, stop: 'deliverable', checked: 1, rounds: 1, stats }
  }

  // The domain, not the mailbox, is what answered. Buying the rest of the
  // ladder here is the spend this whole function exists to stop.
  if (firstResult && isDomainVerdict(firstResult)) {
    return { results, hit: null, stop: 'catch_all', checked: 1, rounds: 1, stats }
  }

  if (!rest.length) {
    return { results, hit: null, stop: 'exhausted', checked: 1, rounds: 1, stats }
  }

  // Undeliverable or unknown: the shape was wrong. The domain is still
  // answering honestly, so the remaining shapes are worth asking about — all of
  // them at once, since there is no further branch to take on the answers.
  const round2 = await verifier.verify(campaignId, rest)
  stats = merge(stats, round2.stats)
  results.push(...round2.results)

  // Preference order decides, not arrival order: a batch gives no ordering and
  // the caller's ladder is the only statement of which address we would rather
  // send to.
  let hit: VerifyResult | null = null
  for (const c of candidates) {
    const r = results.find(x => x.email === c.email)
    if (r && isHit(r)) { hit = r; break }
  }

  return {
    results,
    hit,
    stop: hit ? 'deliverable' : 'exhausted',
    checked: 1 + rest.length,
    rounds: 2,
    stats,
  }
}
