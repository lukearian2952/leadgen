// The verifier contract from brief §F.2.
//
// Two implementations sit behind it: `verify-svc` (our Go service wrapping
// AfterShip/email-verifier, running on our own IPs) and `apify-verifier` (the
// paid BounceVerify actor on Apify, which replaced Verifalia). The hybrid router
// in hybrid.ts decides which one sees a given address.

export type VerifyStatus = 'safe' | 'invalid' | 'risky' | 'unknown'

export interface VerifyResult {
  email: string
  status: VerifyStatus
  is_catch_all: boolean
  is_disposable: boolean
  is_role: boolean
  /** Which provider produced this verdict. */
  provider: string
  latency_ms: number
  cost_cents: number
  /** Present when the provider explained itself — SMTP banner, error text. */
  detail?: string
  /**
   * True when the provider could not run at all, as distinct from running and
   * reaching no conclusion.
   *
   * Both come back as `unknown`, and conflating them is what let a fleet-wide
   * outage look like a batch of inconclusive mailboxes. Only the first should
   * reroute the whole batch to the paid fallback; the second is a real verdict
   * and rerouting it wastes credits on addresses already judged.
   */
  unavailable?: boolean
}

export interface VerifierProvider {
  readonly name: string
  verify(emails: string[]): Promise<VerifyResult[]>
  /** False when the provider cannot run right now (no credentials, all IPs cooling). */
  available(): Promise<boolean>
}

/**
 * Tiers.
 *
 * Renamed from A/B/C/rejected, and the rules changed with the names — this is
 * not a relabelling. Two things drive it, both learned from live sends:
 *
 *  1. **A verified verdict is not evidence on a Microsoft-hosted domain.**
 *     Exchange Online accepts every recipient at the edge and NDRs afterwards,
 *     so a verifier's `Deliverable` there means "the server did not object",
 *     not "the mailbox exists". Measured: 149 of 153 Microsoft-hosted leads
 *     came back Deliverable and never once catch-all, and 6 of the first 11
 *     sent hard-bounced. On Google-hosted domains the same verdict bounced 0
 *     of 6. So on Microsoft the address must ALSO have been seen on the
 *     business's own website, or it is not trusted.
 *
 *  2. **An owner's name is a bonus, not a prerequisite.** The old gate rejected
 *     any lead without one, which threw away every business whose site
 *     published a perfectly good `info@`. Those are now their own tier rather
 *     than a rejection.
 */
export type Tier = 'Gold' | 'Meh' | 'Risky' | 'Ass'

export const ALL_TIERS: readonly Tier[] = ['Gold', 'Meh', 'Risky', 'Ass']

/** The tiers worth sending to. */
export const SENDABLE_TIERS: readonly Tier[] = ['Gold', 'Meh']

export const TIER_LABEL: Record<Tier, string> = {
  Gold:  'Gold — verified, owner named',
  Meh:   'Meh — verified, no owner name',
  Risky: 'Risky — catch-all, or Microsoft-hosted and unconfirmed',
  Ass:   'Ass — no usable address',
}

export interface TierInput {
  /** A verified address survived selection. */
  hasEmail: boolean
  hasDomain: boolean
  /** We know which human runs this business. */
  hasOwnerName: boolean
  status: VerifyStatus
  isCatchAll: boolean
  /** The recipient domain's MX is Exchange Online. */
  microsoftHosted: boolean
  /** This exact address was published on the business's own website. */
  seenOnWebsite: boolean
}

/**
 * Order matters, and each branch is load-bearing:
 *
 *  - No address at all ends the question before any verdict is consulted.
 *  - Catch-all is checked before `safe`, because a catch-all domain answers
 *    `safe` to everything including addresses that do not exist.
 *  - The Microsoft rule is checked after `safe`, so it demotes a *deliverable*
 *    address rather than rescuing an undeliverable one.
 */
export function assignTier(input: TierInput): Tier {
  if (!input.hasEmail || !input.hasDomain) return 'Ass'
  if (input.isCatchAll) return 'Risky'
  if (input.status !== 'safe') return 'Ass'
  if (input.microsoftHosted && !input.seenOnWebsite) return 'Risky'
  return input.hasOwnerName ? 'Gold' : 'Meh'
}

/**
 * Confidence score for a catch-all candidate, per the brief's weights.
 *
 * These decide Tier B, which is the bucket that recovers the 52% of *named*
 * leads v1 threw away on catch-all domains. Deliberately additive and capped
 * nowhere — a lead corroborated by registry, pattern and LinkedIn should score
 * far above the threshold, not sit exactly on it.
 */
export interface ScoreSignals {
  nameFromRegistryOrLinkedIn: boolean
  nameFromSiteWithOwnerTitle: boolean
  patternMatchesKnownDomainPattern: boolean
  emailSeenOnSiteOrMailto: boolean
  linkedInProfileLinksToDomain: boolean
}

export function scoreCandidate(signals: ScoreSignals): number {
  let score = 0
  if (signals.nameFromRegistryOrLinkedIn) score += 40
  if (signals.nameFromSiteWithOwnerTitle) score += 25
  if (signals.patternMatchesKnownDomainPattern) score += 20
  if (signals.emailSeenOnSiteOrMailto) score += 10
  if (signals.linkedInProfileLinksToDomain) score += 10
  return score
}
