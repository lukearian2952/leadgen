// The Apify verifier against the shapes the live actor actually returns.
//
// Fixtures are copied from real runs on 2026-09-13, not from the README — the
// README's example omits `is_spamtrap`, shows catch-all only as a flag, and
// says nothing about inputs that produce no row. Every one of those differs
// from Verifalia in a way the tiering code would have misread.

import { describe, it, expect, vi, beforeEach } from 'vitest'

// The provider calls `httpFetch` (undici with a pinned dispatcher), not global
// fetch, so the module is mocked — mocking globalThis.fetch would let the test
// make real, billed requests.
vi.mock('../src/net.js', () => ({
  httpFetch: vi.fn(),
  networkMode: () => 'test',
}))

import { httpFetch } from '../src/net.js'
import {
  ApifyVerifierProvider, APIFY_VERIFY_COST_CENTS, toVerifyStatus, type ActorVerdict,
} from '../src/verify/apify-verifier.js'
import {
  MemoryAlertSink, ALERT_VERIFIER_PAYMENT, ALERT_VERIFIER_AUTH,
} from '../src/verify/alerts.js'
import { Logger } from '../src/logger.js'

const silent = new Logger('error')
const fetchMock = vi.mocked(httpFetch)

const LIVE: Record<string, ActorVerdict> = {
  'support@apify.com': {
    email: 'support@apify.com', status: 'valid', score: 95, smtp_valid: true,
    is_catch_all: false, is_disposable: false, is_role_based: true, is_spamtrap: false,
    risk_type: 'role_based', reason: 'Email address is valid and deliverable',
  },
  'zz9qx7random@apify.com': {
    email: 'zz9qx7random@apify.com', status: 'invalid', score: 0, smtp_valid: false,
    is_catch_all: false, is_disposable: false, is_role_based: false, is_spamtrap: false,
    risk_type: 'none', reason: 'Mailbox does not exist',
  },
  'info@github.com': {
    email: 'info@github.com', status: 'risky', score: 70, smtp_valid: true,
    is_catch_all: true, is_disposable: false, is_role_based: true, is_spamtrap: false,
    risk_type: 'role_based', reason: 'Catch-all domain — delivery not guaranteed',
  },
  'test@mailinator.com': {
    email: 'test@mailinator.com', status: 'risky', score: 45, smtp_valid: true,
    is_catch_all: true, is_disposable: true, is_role_based: false, is_spamtrap: false,
    risk_type: 'disposable', reason: 'Catch-all domain — delivery not guaranteed',
  },
  'info@yahoo.co.jp': {
    email: 'info@yahoo.co.jp', status: 'unknown', score: 55, smtp_valid: null,
    is_catch_all: false, is_disposable: false, is_role_based: true, is_spamtrap: false,
    risk_type: 'role_based', reason: 'Could not verify mailbox — server did not respond',
  },
}

type Answer = { status: number; body: unknown }

function json(status: number, body: unknown) {
  // The cast is the seam between undici's Response type and the global one.
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  }) as unknown as Awaited<ReturnType<typeof httpFetch>>
}

/**
 * Route the three Apify calls a run makes. Each handler may return a list of
 * answers, consumed one per call, so retries can be scripted.
 */
function apify(handlers: {
  start?: Answer | Answer[]
  poll?: Answer | Answer[]
  items?: Answer | ((submitted: string[]) => Answer)
  abort?: Answer
}) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = []
  let submitted: string[] = []
  const queue = (a: Answer | Answer[] | undefined, fallback: Answer) => {
    const list = Array.isArray(a) ? [...a] : [a ?? fallback]
    return () => (list.length > 1 ? list.shift()! : list[0])
  }
  const nextStart = queue(handlers.start, { status: 201, body: { data: run('RUNNING') } })
  const nextPoll = queue(handlers.poll, { status: 200, body: { data: run('SUCCEEDED') } })

  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method, url, body })

    if (method === 'POST' && url.includes('/abort')) {
      const a = handlers.abort ?? { status: 200, body: { data: run('ABORTED') } }
      return json(a.status, a.body)
    }
    if (method === 'POST' && url.includes('/runs')) {
      submitted = (body as { emails: string[] }).emails
      const a = nextStart()
      return json(a.status, a.body)
    }
    if (url.includes('/actor-runs/')) {
      const a = nextPoll()
      return json(a.status, a.body)
    }
    if (url.includes('/datasets/')) {
      const h = handlers.items
      const a = typeof h === 'function'
        ? h(submitted)
        : h ?? { status: 200, body: submitted.map(e => LIVE[e]).filter(Boolean) }
      return json(a.status, a.body)
    }
    throw new Error(`unexpected call ${method} ${url}`)
  })
  return calls
}

function run(status: string) {
  return { id: 'run1', status, defaultDatasetId: 'ds1' }
}

function provider(alerts = new MemoryAlertSink(), over: Record<string, unknown> = {}) {
  return new ApifyVerifierProvider('token', silent, {
    alerts, campaignId: 'campaign-1', retryDelaysMs: [0, 0], pollGraceMs: 0,
    maxWaitMs: 1_000, ...over,
  })
}

beforeEach(() => { fetchMock.mockReset() })

describe('status mapping, on live shapes', () => {
  it('maps every observed verdict to the status the tiers expect', async () => {
    apify({})
    const results = await provider().verify(Object.keys(LIVE))
    const by = Object.fromEntries(results.map(r => [r.email, r]))

    // A role address on a real mailbox stays deliverable.
    expect(by['support@apify.com']).toMatchObject({ status: 'safe', is_role: true, is_catch_all: false })
    expect(by['zz9qx7random@apify.com']).toMatchObject({ status: 'invalid' })
    // Catch-all arrives as risky + flag. The flag is what assignTier checks first.
    expect(by['info@github.com']).toMatchObject({ status: 'risky', is_catch_all: true })
    expect(by['test@mailinator.com']).toMatchObject({ status: 'risky', is_disposable: true })
    expect(by['info@yahoo.co.jp']).toMatchObject({ status: 'unknown' })
    // A verdict is a verdict: none of these may park the lead.
    expect(results.every(r => !r.unavailable)).toBe(true)
  })

  it('bills decided verdicts and not unknown, which the actor does not charge', async () => {
    apify({})
    const results = await provider().verify(['support@apify.com', 'info@yahoo.co.jp'])
    expect(results.find(r => r.status === 'safe')?.cost_cents).toBe(APIFY_VERIFY_COST_CENTS)
    expect(results.find(r => r.status === 'unknown')?.cost_cents).toBe(0)
  })

  it('never lets an unrecognised, disposable or spamtrap verdict read as safe', () => {
    expect(toVerifyStatus({ status: 'VALID' })).toBe('safe')
    expect(toVerifyStatus({ status: 'something_new' })).toBe('unknown')
    expect(toVerifyStatus({})).toBe('unknown')
    expect(toVerifyStatus({ status: 'catch_all' })).toBe('risky')
    expect(toVerifyStatus({ status: 'valid', is_disposable: true })).toBe('risky')
    expect(toVerifyStatus({ status: 'valid', is_spamtrap: true })).toBe('invalid')
  })
})

describe('what gets submitted', () => {
  it('lowercases and dedupes into a single run', async () => {
    const calls = apify({})
    const results = await provider().verify(['Support@Apify.com', 'support@apify.com ', 'INFO@github.com'])

    const starts = calls.filter(c => c.method === 'POST' && c.url.includes('/runs'))
    expect(starts).toHaveLength(1)
    // The actor drops case-variant duplicates without a row, so they must never reach it.
    expect((starts[0].body as { emails: string[] }).emails).toEqual(['support@apify.com', 'info@github.com'])
    expect(results.map(r => r.email)).toEqual(['support@apify.com', 'info@github.com'])
  })

  it('caps what one run may charge', async () => {
    const calls = apify({})
    await provider().verify(['support@apify.com'])
    expect(calls[0].url).toMatch(/maxTotalChargeUsd=0\.010*(&|$)/)
    expect(calls[0].url).toMatch(/timeout=\d+/)
  })

  it('decides a malformed address itself instead of submitting it', async () => {
    const calls = apify({})
    const results = await provider().verify(['not-an-email', 'support@apify.com'])

    expect((calls[0].body as { emails: string[] }).emails).toEqual(['support@apify.com'])
    const bad = results.find(r => r.email === 'not-an-email')!
    expect(bad.status).toBe('invalid')
    expect(bad.unavailable).toBeUndefined()
    expect(bad.cost_cents).toBe(0)
  })
})

describe('an address with no verdict', () => {
  it('is unavailable, not unknown, when a successful run returns no row for it', async () => {
    // Verifalia always answered; a gap here used to be tiered as Ass unchecked.
    apify({ items: { status: 200, body: [LIVE['support@apify.com']] } })
    const results = await provider().verify(['support@apify.com', 'someone@example-business.com'])

    const gap = results.find(r => r.email === 'someone@example-business.com')!
    expect(gap.status).toBe('unknown')
    expect(gap.unavailable).toBe(true)
    expect(gap.cost_cents).toBe(0)
    expect(results.find(r => r.email === 'support@apify.com')?.status).toBe('safe')
  })

  it('keeps the rows a failed run did produce and parks the rest', async () => {
    apify({
      poll: { status: 200, body: { data: run('FAILED') } },
      items: { status: 200, body: [LIVE['zz9qx7random@apify.com']] },
    })
    const results = await provider().verify(['zz9qx7random@apify.com', 'support@apify.com'])

    expect(results.find(r => r.email === 'zz9qx7random@apify.com')).toMatchObject({ status: 'invalid' })
    const parked = results.find(r => r.email === 'support@apify.com')!
    expect(parked.unavailable).toBe(true)
    expect(parked.detail).toMatch(/FAILED/)
  })

  it('aborts a run that outlives its wait, and parks what it did not answer', async () => {
    const calls = apify({
      poll: { status: 200, body: { data: run('RUNNING') } },
      items: { status: 200, body: [] },
    })
    const results = await provider(new MemoryAlertSink(), { maxWaitMs: 0 }).verify(['support@apify.com'])

    expect(calls.some(c => c.method === 'POST' && c.url.includes('/actor-runs/run1/abort'))).toBe(true)
    expect(results[0].unavailable).toBe(true)
  })
})

describe('account and credential failures', () => {
  it('raises a payment alert when Apify refuses to run a paid actor', async () => {
    apify({ start: { status: 402, body: { error: { type: 'not-enough-usage-to-run-paid-actor' } } } })
    const alerts = new MemoryAlertSink()
    const results = await provider(alerts).verify(['a@x.com', 'b@x.com'])

    expect(alerts.kinds()).toEqual([ALERT_VERIFIER_PAYMENT])
    const alert = alerts.raised[0]
    expect(alert.severity).toBe('error')
    expect(alert.campaignId).toBe('campaign-1')
    expect(alert.detail?.http_status).toBe(402)
    expect(alert.detail?.addresses_pending).toBe(2)

    expect(results).toHaveLength(2)
    expect(results.every(r => r.status === 'unknown' && r.unavailable === true)).toBe(true)
    expect(results.every(r => r.cost_cents === 0)).toBe(true)
  })

  it('raises an auth alert on a bad token, with the body Apify actually sends', async () => {
    apify({ start: { status: 401, body: { error: {
      type: 'user-or-token-not-found',
      message: 'User was not found or authentication token is not valid',
    } } } })
    const alerts = new MemoryAlertSink()
    const results = await provider(alerts).verify(['a@x.com'])

    expect(alerts.kinds()).toEqual([ALERT_VERIFIER_AUTH])
    expect(alerts.raised[0].message).toMatch(/credentials/i)
    expect(results[0].unavailable).toBe(true)
  })

  it('retries a full account memory limit instead of reporting it as unpaid', async () => {
    // Same 402 status, different meaning: it clears when other runs finish.
    const calls = apify({ start: [
      { status: 402, body: { error: { type: 'actor-memory-limit-exceeded' } } },
      { status: 201, body: { data: run('RUNNING') } },
    ] })
    const alerts = new MemoryAlertSink()
    const results = await provider(alerts).verify(['support@apify.com'])

    expect(calls.filter(c => c.method === 'POST' && c.url.includes('/runs'))).toHaveLength(2)
    expect(alerts.raised).toHaveLength(0)
    expect(results[0].status).toBe('safe')
  })

  it('parks without alerting when rate limiting outlasts the retries', async () => {
    apify({ start: { status: 429, body: { error: { type: 'rate-limit-exceeded' } } } })
    const alerts = new MemoryAlertSink()
    const results = await provider(alerts).verify(['a@x.com'])

    // One throttled answer is not an account problem.
    expect(alerts.raised).toHaveLength(0)
    expect(results[0].unavailable).toBe(true)
  })

  it('reports unavailable without calling Apify when no token is configured', async () => {
    const alerts = new MemoryAlertSink()
    const results = await new ApifyVerifierProvider('', silent, { alerts }).verify(['a@x.com'])

    expect(fetchMock).not.toHaveBeenCalled()
    expect(alerts.raised).toHaveLength(0)
    expect(results[0].unavailable).toBe(true)
    expect(results[0].cost_cents).toBe(0)
  })
})
