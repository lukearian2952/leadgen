// Email verification through an Apify actor, behind the VerifierProvider
// interface: BounceVerify (apify.com/bounceverify/bounceverify-email-verifier).
//
// It replaced Verifalia. The differences below were measured against the live
// actor on 2026-09-13 rather than taken from its README, and each is a way a
// straight swap would have gone wrong:
//
//  - It is a *run*, not a request: start it, wait, read its dataset. Each run
//    also bills platform compute on top of the per-email event, so a batch goes
//    in one run rather than one run per address.
//  - Catch-all is `status: "risky"` with `is_catch_all: true`, not a status of
//    its own. Tiering reads the flag, so the flag is taken as given and never
//    inferred from the status.
//  - A role address on a real mailbox is `valid` with `is_role_based: true`
//    (support@apify.com). Role does not demote a verdict, so neither do we.
//  - `unknown` is not charged; `invalid` is.
//  - An input it rejects produces **no row at all** — a syntax-invalid address,
//    or a case-variant duplicate. Verifalia answered every entry, and a missing
//    entry used to become `unknown`, which enrich-lead tiers as Ass without
//    anything having been checked. Here a missing row is `unavailable`, so the
//    lead parks for a retry, unless our own syntax check already explains it.

import type { VerifierProvider, VerifyResult, VerifyStatus } from './types.js'
import { httpFetch } from '../net.js'
import type { Logger } from '../logger.js'
import { metrics } from '../metrics.js'
import {
  ALERT_VERIFIER_AUTH, ALERT_VERIFIER_PAYMENT, NullAlertSink, type AlertSink,
} from './alerts.js'

export const APIFY_API_BASE = 'https://api.apify.com/v2'

/** bounceverify/bounceverify-email-verifier, by id so a rename cannot break it. */
export const EMAIL_VERIFIER_ACTOR_ID = 'j4YDbwiXnPFzYeF5w'

/**
 * Cents per decided check, for the per-campaign cap.
 *
 * $0.00089 per `email-verified` event plus roughly $0.0002 of platform compute
 * per run — two measured runs came to $0.00284 for 3 charged addresses and
 * $0.00375 for 4. The ladder's first round is a one-address run, where the
 * compute share is largest, so this rounds up to that case.
 */
export const APIFY_VERIFY_COST_CENTS = 0.11

const EVENT_PRICE_USD = 0.00089

/** The actor's own input limit. */
const MAX_EMAILS_PER_RUN = 5000

const TERMINAL_RUN_STATES = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'])

/** Loose on purpose: it only has to predict what the actor's skipInvalidSyntax drops. */
const SYNTAX_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Must stay under net.ts's 60s `headersTimeout`: Apify holds a
 * `waitForFinish` request open without sending headers until it answers.
 */
const MAX_WAIT_FOR_FINISH_SECS = 50

/** One dataset row as the actor writes it. All optional — it is not our schema. */
export interface ActorVerdict {
  email?: string
  status?: string
  score?: number
  smtp_valid?: boolean | null
  is_catch_all?: boolean
  is_disposable?: boolean
  is_role_based?: boolean
  is_free_provider?: boolean
  is_spamtrap?: boolean
  risk_type?: string | null
  reason?: string
}

/**
 * Actor status → ours.
 *
 * `valid` on a disposable mailbox is not a business owner's address, and a
 * spamtrap is worse than invalid. Anything unrecognised is `unknown`, which can
 * never reach a sendable tier.
 */
export function toVerifyStatus(verdict: ActorVerdict): VerifyStatus {
  if (verdict.is_spamtrap === true) return 'invalid'
  switch ((verdict.status ?? '').trim().toLowerCase()) {
    case 'valid':      return verdict.is_disposable === true ? 'risky' : 'safe'
    case 'invalid':    return 'invalid'
    case 'risky':
    case 'catch_all':
    case 'catch-all':
    case 'disposable': return 'risky'
    default:           return 'unknown'
  }
}

export function isCatchAllVerdict(verdict: ActorVerdict): boolean {
  return verdict.is_catch_all === true || /catch.?all/i.test(verdict.status ?? '')
}

function describe(verdict: ActorVerdict): string {
  return [
    verdict.reason,
    verdict.risk_type && verdict.risk_type !== 'none' ? `risk:${verdict.risk_type}` : '',
    typeof verdict.score === 'number' ? `score:${verdict.score}` : '',
  ].filter(Boolean).join(' · ')
}

export interface ApifyVerifierOptions {
  /** How long one run may take, and so how long a batch may block its job. */
  maxWaitMs?: number
  alerts?: AlertSink
  /** Set so alerts can name the run they broke. */
  campaignId?: string | null
  /** API root. Overridable so the 402 path can be exercised against a stub. */
  baseUrl?: string
  /** Backoff before each retry of a retryable API answer (429, 5xx, account memory full). */
  retryDelaysMs?: number[]
  /** Past the run's own timeout, so a timed-out run is still observed and its partial dataset read. */
  pollGraceMs?: number
  /** The actor's per-address SMTP timeout. */
  perEmailTimeoutSecs?: number
}

interface Fatal {
  kind: 'auth' | 'payment'
  httpStatus: number
  message: string
}

type CallResult =
  | { ok: true; body: unknown }
  | { ok: false; message: string; fatal?: Fatal }

interface RunData {
  id: string
  status: string
  defaultDatasetId: string
}

interface RunOutcome {
  items: ActorVerdict[]
  /** Why the run did not answer for every address, when it did not. */
  incomplete?: string
  /** Set when no further run can succeed until an operator acts. */
  fatal?: Fatal
}

/**
 * Apify error → what to do about it.
 *
 * The account's memory and concurrency ceilings answer 402 as well, and they
 * clear by themselves once other runs finish — alerting "out of money" on those
 * would send someone to top up an account that is not empty.
 */
function classifyError(status: number, type: string): 'retry' | 'auth' | 'payment' | 'fail' {
  if (status === 429 || status >= 500) return 'retry'
  if (/memory-limit|concurren|rate-limit/i.test(type)) return 'retry'
  if (status === 401 || status === 403) return 'auth'
  if (status === 402) return 'payment'
  return 'fail'
}

export class ApifyVerifierProvider implements VerifierProvider {
  readonly name = 'apify-verifier'

  private readonly maxWaitMs: number
  private readonly alerts: AlertSink
  private readonly campaignId: string | null
  private readonly baseUrl: string
  private readonly retryDelaysMs: number[]
  private readonly pollGraceMs: number
  private readonly perEmailTimeoutSecs: number

  constructor(
    private readonly token: string,
    private readonly logger: Logger,
    options: ApifyVerifierOptions = {},
  ) {
    this.maxWaitMs = options.maxWaitMs ?? 240_000
    this.alerts = options.alerts ?? new NullAlertSink()
    this.campaignId = options.campaignId ?? null
    this.baseUrl = options.baseUrl ?? APIFY_API_BASE
    this.retryDelaysMs = options.retryDelaysMs ?? [2_000, 8_000]
    this.pollGraceMs = options.pollGraceMs ?? 15_000
    this.perEmailTimeoutSecs = options.perEmailTimeoutSecs ?? 90
  }

  async available(): Promise<boolean> {
    return Boolean(this.token)
  }

  async verify(emails: string[]): Promise<VerifyResult[]> {
    const deduped = [...new Set(emails.map(e => e.trim().toLowerCase()).filter(Boolean))]
    if (!deduped.length) return []
    if (!this.token) {
      this.logger.warn('APIFY_API_KEY not set — nothing verified', { count: deduped.length })
      return deduped.map(e => unavailable(e, this.name, 'APIFY_API_KEY not set'))
    }

    // Decided here rather than submitted: the actor drops these without a row,
    // and a missing row has to keep meaning "something went wrong".
    const submit = deduped.filter(e => SYNTAX_RE.test(e))

    const started = Date.now()
    const found = new Map<string, ActorVerdict>()
    const missingWhy = new Map<string, string>()

    for (let i = 0; i < submit.length; i += MAX_EMAILS_PER_RUN) {
      const chunk = submit.slice(i, i + MAX_EMAILS_PER_RUN)
      const run = await this.runOnce(chunk)

      for (const item of run.items) {
        const key = (item.email ?? '').trim().toLowerCase()
        if (key) found.set(key, item)
      }

      if (run.fatal) {
        // Not transient and not per-address: the verifier is gone for the whole
        // run. Every remaining address is unavailable, and someone is told.
        const pending = submit.slice(i).filter(e => !found.has(e))
        for (const e of pending) missingWhy.set(e, run.fatal.message)
        await this.raiseCredentialAlert(run.fatal, pending.length)
        break
      }

      if (run.incomplete) {
        const missing = chunk.filter(e => !found.has(e))
        for (const e of missing) missingWhy.set(e, run.incomplete)
        if (missing.length) {
          this.logger.warn('verifier run did not answer every address', {
            reason: run.incomplete, missing: missing.length, of: chunk.length,
          })
        }
      }
    }

    const elapsed = Date.now() - started

    return deduped.map((email): VerifyResult => {
      if (!SYNTAX_RE.test(email)) {
        metrics.verifyChecks.inc({ provider: this.name, status: 'invalid' })
        return {
          email, status: 'invalid', is_catch_all: false, is_disposable: false,
          is_role: false, provider: this.name, latency_ms: 0, cost_cents: 0,
          detail: 'malformed address — not submitted',
        }
      }

      const item = found.get(email)
      if (!item) {
        return unavailable(email, this.name,
          missingWhy.get(email) ?? 'verifier run returned no row for this address')
      }

      const status = toVerifyStatus(item)
      metrics.verifyChecks.inc({ provider: this.name, status })

      return {
        email,
        status,
        is_catch_all:  isCatchAllVerdict(item),
        is_disposable: item.is_disposable === true,
        is_role:       item.is_role_based === true,
        provider:      this.name,
        latency_ms:    elapsed,
        cost_cents:    status === 'unknown' ? 0 : APIFY_VERIFY_COST_CENTS,
        detail:        describe(item),
      }
    })
  }

  private async runOnce(chunk: string[]): Promise<RunOutcome> {
    const runTimeoutSecs = Math.max(30, Math.ceil(this.maxWaitMs / 1000))
    // A ceiling on what one run may charge, at twice the expected spend, so a
    // misbehaving actor cannot bill past the batch it was given.
    const maxChargeUsd = Math.max(0.01, chunk.length * EVENT_PRICE_USD * 2).toFixed(4)

    const start = await this.call('POST',
      `${this.baseUrl}/acts/${EMAIL_VERIFIER_ACTOR_ID}/runs` +
      `?timeout=${runTimeoutSecs}&memory=512&maxTotalChargeUsd=${maxChargeUsd}`,
      {
        emails: chunk,
        concurrency: Math.min(10, chunk.length),
        timeoutSecs: this.perEmailTimeoutSecs,
        skipInvalidSyntax: true,
      })

    if (!start.ok) {
      return { items: [], fatal: start.fatal, incomplete: `verifier run did not start: ${start.message}` }
    }

    let run = (start.body as { data?: RunData }).data
    if (!run?.id || !run.defaultDatasetId) {
      return { items: [], incomplete: 'verifier run started without an id' }
    }

    const deadline = Date.now() + this.maxWaitMs + this.pollGraceMs
    while (!TERMINAL_RUN_STATES.has(run.status)) {
      const remainingSecs = Math.floor((deadline - Date.now()) / 1000)
      if (remainingSecs <= 0) break
      const wait = Math.min(MAX_WAIT_FOR_FINISH_SECS, remainingSecs)

      const poll = await this.call('GET', `${this.baseUrl}/actor-runs/${run.id}?waitForFinish=${wait}`)
      if (!poll.ok) {
        if (poll.fatal) return { items: [], fatal: poll.fatal }
        break
      }
      const next = (poll.body as { data?: RunData }).data
      if (!next?.status) break
      run = { ...run, ...next }
    }

    let incomplete: string | undefined
    if (!TERMINAL_RUN_STATES.has(run.status)) {
      incomplete = `verifier run ${run.id} did not finish within ${runTimeoutSecs}s`
      // Best effort. Addresses it already charged for are still read below.
      await this.call('POST', `${this.baseUrl}/actor-runs/${run.id}/abort`)
    } else if (run.status !== 'SUCCEEDED') {
      incomplete = `verifier run ${run.id} ended ${run.status}`
    }

    const items = await this.call('GET',
      `${this.baseUrl}/datasets/${run.defaultDatasetId}/items?clean=true&format=json`)
    if (!items.ok) {
      return { items: [], fatal: items.fatal, incomplete: `could not read verifier results: ${items.message}` }
    }

    return { items: Array.isArray(items.body) ? items.body as ActorVerdict[] : [], incomplete }
  }

  private async call(method: 'GET' | 'POST', url: string, body?: unknown): Promise<CallResult> {
    let last = 'request failed'

    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      if (attempt > 0) await new Promise(r => setTimeout(r, this.retryDelaysMs[attempt - 1]))

      let res: Awaited<ReturnType<typeof httpFetch>>
      try {
        res = await httpFetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch (err) {
        last = (err as Error).message
        // A POST that failed in transit may still have started a run; retrying
        // it could start and bill a second one.
        if (method === 'POST') return { ok: false, message: last }
        continue
      }

      if (res.ok) {
        try {
          return { ok: true, body: await res.json() }
        } catch (err) {
          last = `unreadable response: ${(err as Error).message}`
          continue
        }
      }

      const error = await res.json()
        .then(b => (b as { error?: { type?: string } })?.error ?? {})
        .catch(() => ({} as { type?: string }))
      const type = error.type ?? ''
      const message = `HTTP ${res.status}${type ? ` ${type}` : ''}`

      const kind = classifyError(res.status, type)
      if (kind === 'retry') { last = message; continue }
      if (kind === 'fail') return { ok: false, message }

      return {
        ok: false,
        message,
        fatal: {
          kind,
          httpStatus: res.status,
          message: kind === 'payment'
            ? `Apify refused to run the verifier (${message})`
            : `Apify rejected APIFY_API_KEY (${message})`,
        },
      }
    }

    return { ok: false, message: last }
  }

  private async raiseCredentialAlert(fatal: Fatal, pending: number): Promise<void> {
    const payment = fatal.kind === 'payment'
    await this.alerts.raise({
      kind: payment ? ALERT_VERIFIER_PAYMENT : ALERT_VERIFIER_AUTH,
      severity: 'error',
      campaignId: this.campaignId,
      message: payment
        ? `Apify refused to run the email verifier (HTTP ${fatal.httpStatus}) — the account is ` +
          'out of prepaid usage or at its monthly limit. Addresses stay unverified and cannot ' +
          'reach a sendable tier until it is resolved.'
        : `Apify rejected our credentials (HTTP ${fatal.httpStatus}). Nothing can be verified ` +
          'until APIFY_API_KEY is corrected.',
      detail: { http_status: fatal.httpStatus, error: fatal.message, addresses_pending: pending },
    })
  }
}

/** Unknown because the verifier could not answer. Costs nothing, and parks the lead. */
function unavailable(email: string, provider: string, detail: string): VerifyResult {
  metrics.verifyChecks.inc({ provider, status: 'unknown' })
  return {
    email, status: 'unknown', is_catch_all: false, is_disposable: false,
    is_role: false, provider, latency_ms: 0, cost_cents: 0, detail, unavailable: true,
  }
}
