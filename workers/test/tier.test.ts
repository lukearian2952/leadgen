import { describe, it, expect } from 'vitest'
import { assignTier, scoreCandidate, type TierInput } from '../src/verify/types.js'

/** A verified, deliverable address on an ordinary Google-hosted domain. */
const base: TierInput = {
  hasEmail: true,
  hasDomain: true,
  hasOwnerName: true,
  status: 'safe',
  isCatchAll: false,
  microsoftHosted: false,
  seenOnWebsite: false,
}

describe('assignTier', () => {
  it('sends anything with no address to Ass, whatever the verdict says', () => {
    expect(assignTier({ ...base, hasEmail: false })).toBe('Ass')
    expect(assignTier({ ...base, hasDomain: false })).toBe('Ass')
  })

  it('gives Gold to a verified address when we know whose it is', () => {
    expect(assignTier(base)).toBe('Gold')
  })

  it('gives Meh to the same address when nobody is named', () => {
    expect(assignTier({ ...base, hasOwnerName: false })).toBe('Meh')
  })

  it('does not care whether the local part is a person or a role', () => {
    // The tier is about evidence, not about the shape of the address. A
    // published `info@` that verifies is a better contact than a guessed
    // `john@` that merely did not get rejected.
    expect(assignTier({ ...base, seenOnWebsite: true })).toBe('Gold')
  })

  describe('catch-all', () => {
    it('is Risky no matter how good everything else looks', () => {
      expect(assignTier({ ...base, isCatchAll: true })).toBe('Risky')
      expect(assignTier({ ...base, isCatchAll: true, seenOnWebsite: true })).toBe('Risky')
    })

    it('beats the safe verdict, because the domain answers safe to everything', () => {
      expect(assignTier({ ...base, status: 'safe', isCatchAll: true })).toBe('Risky')
    })
  })

  describe('the Microsoft rule', () => {
    // Exchange Online accepts every recipient at the edge and reports the
    // failure by mail hours later, so "Deliverable" there is the server
    // declining to object rather than confirming a mailbox exists.
    it('demotes a deliverable Microsoft address that the site never published', () => {
      expect(assignTier({ ...base, microsoftHosted: true, seenOnWebsite: false }))
        .toBe('Risky')
    })

    it('allows Gold once the same address is found on the business website', () => {
      expect(assignTier({ ...base, microsoftHosted: true, seenOnWebsite: true }))
        .toBe('Gold')
    })

    it('allows Meh for a confirmed Microsoft address with no owner named', () => {
      expect(assignTier({
        ...base, microsoftHosted: true, seenOnWebsite: true, hasOwnerName: false,
      })).toBe('Meh')
    })

    it('does not rescue an undeliverable address just because it was published', () => {
      // The rule demotes; it must never promote.
      expect(assignTier({
        ...base, status: 'invalid', microsoftHosted: true, seenOnWebsite: true,
      })).toBe('Ass')
    })

    it('leaves non-Microsoft domains alone when nothing was published', () => {
      expect(assignTier({ ...base, microsoftHosted: false, seenOnWebsite: false }))
        .toBe('Gold')
    })
  })

  it('sends every non-deliverable verdict to Ass', () => {
    expect(assignTier({ ...base, status: 'invalid' })).toBe('Ass')
    expect(assignTier({ ...base, status: 'unknown' })).toBe('Ass')
    // `risky` on its own — the verifier reached the mailbox and distrusted it.
    expect(assignTier({ ...base, status: 'risky' })).toBe('Ass')
  })
})

describe('scoreCandidate', () => {
  it('adds its signals', () => {
    expect(scoreCandidate({
      nameFromRegistryOrLinkedIn: true,
      nameFromSiteWithOwnerTitle: false,
      patternMatchesKnownDomainPattern: true,
      emailSeenOnSiteOrMailto: true,
      linkedInProfileLinksToDomain: false,
    })).toBe(70)
  })

  it('is zero when nothing corroborates', () => {
    expect(scoreCandidate({
      nameFromRegistryOrLinkedIn: false,
      nameFromSiteWithOwnerTitle: false,
      patternMatchesKnownDomainPattern: false,
      emailSeenOnSiteOrMailto: false,
      linkedInProfileLinksToDomain: false,
    })).toBe(0)
  })
})
