import { describe, it, expect } from 'vitest'
import { probeLadder, type LadderVerifier } from '../src/verify/probe.js'
import type { VerifyResult } from '../src/verify/types.js'
import type { Candidate, HybridOutcome } from '../src/verify/hybrid.js'

const STATS: HybridOutcome['stats'] = {
  verifySvcChecks: 0, paidChecks: 0, spendCents: 0, budgetExhausted: false,
  bothRan: 0, agreed: 0, byProvider: {}, reroutedToFallback: false,
}

function result(email: string, over: Partial<VerifyResult> = {}): VerifyResult {
  return {
    email, status: 'invalid', is_catch_all: false, is_disposable: false,
    is_role: false, provider: 'stub', latency_ms: 1, cost_cents: 0.3, ...over,
  }
}

/** Records every batch it is asked to check, so we can assert on the spend. */
function stub(verdicts: Record<string, Partial<VerifyResult>>): LadderVerifier & {
  batches: string[][]
} {
  const batches: string[][] = []
  return {
    batches,
    async verify(_campaignId: string, candidates: Candidate[]) {
      batches.push(candidates.map(c => c.email))
      return {
        results: candidates.map(c => result(c.email, verdicts[c.email] ?? {})),
        stats: { ...STATS, paidChecks: candidates.length },
      }
    },
  }
}

const ladder = (...emails: string[]): Candidate[] =>
  emails.map(email => ({ email, highTrustName: false }))

describe('probeLadder', () => {
  it('spends one check when the first candidate is deliverable', async () => {
    const v = stub({ 'a@x.com': { status: 'safe' } })
    const out = await probeLadder(v, 'c1', ladder('a@x.com', 'b@x.com', 'c@x.com'))

    expect(out.stop).toBe('deliverable')
    expect(out.hit?.email).toBe('a@x.com')
    expect(out.checked).toBe(1)
    expect(v.batches).toEqual([['a@x.com']])
  })

  it('batches every remaining candidate after an undeliverable first answer', async () => {
    const v = stub({
      'a@x.com': { status: 'invalid' },
      'c@x.com': { status: 'safe' },
    })
    const out = await probeLadder(v, 'c1', ladder('a@x.com', 'b@x.com', 'c@x.com'))

    expect(out.stop).toBe('deliverable')
    expect(out.hit?.email).toBe('c@x.com')
    expect(out.rounds).toBe(2)
    // One probe, then the other two together — never three separate calls.
    expect(v.batches).toEqual([['a@x.com'], ['b@x.com', 'c@x.com']])
  })

  it('stops dead on a catch-all first answer and buys nothing more', async () => {
    const v = stub({ 'a@x.com': { status: 'safe', is_catch_all: true } })
    const out = await probeLadder(v, 'c1', ladder('a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'))

    expect(out.stop).toBe('catch_all')
    expect(out.hit).toBeNull()
    expect(out.checked).toBe(1)
    expect(v.batches).toEqual([['a@x.com']])
  })

  it('treats a risky first answer the same way — the domain cannot be probed', async () => {
    const v = stub({ 'a@x.com': { status: 'risky' } })
    const out = await probeLadder(v, 'c1', ladder('a@x.com', 'b@x.com'))

    expect(out.stop).toBe('catch_all')
    expect(v.batches).toEqual([['a@x.com']])
  })

  it('never returns a catch-all address as a hit', async () => {
    const v = stub({
      'a@x.com': { status: 'invalid' },
      'b@x.com': { status: 'safe', is_catch_all: true },
    })
    const out = await probeLadder(v, 'c1', ladder('a@x.com', 'b@x.com'))

    expect(out.hit).toBeNull()
    expect(out.stop).toBe('exhausted')
  })

  it('honours ladder order, not arrival order, when a batch has two hits', async () => {
    const v = stub({
      'a@x.com': { status: 'invalid' },
      'b@x.com': { status: 'safe' },
      'c@x.com': { status: 'safe' },
    })
    const out = await probeLadder(v, 'c1', ladder('a@x.com', 'b@x.com', 'c@x.com'))

    // b is preferred because the caller ranked it above c, and the caller's
    // ranking is the only statement of which address we would rather send to.
    expect(out.hit?.email).toBe('b@x.com')
  })

  it('reports exhaustion when nothing is deliverable', async () => {
    const v = stub({})
    const out = await probeLadder(v, 'c1', ladder('a@x.com', 'b@x.com'))

    expect(out.stop).toBe('exhausted')
    expect(out.hit).toBeNull()
    expect(out.checked).toBe(2)
  })

  it('handles an empty ladder without calling the verifier', async () => {
    const v = stub({})
    const out = await probeLadder(v, 'c1', [])

    expect(out.stop).toBe('no_candidates')
    expect(v.batches).toEqual([])
  })
})
