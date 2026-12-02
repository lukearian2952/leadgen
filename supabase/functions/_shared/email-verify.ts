// Batch email verification through the BounceVerify Apify actor.
//
// Replaced `verifalia.ts`. The exported surface is deliberately the same:
// `VerifiedEntry` still carries a Verifalia-style `classification`
// (Deliverable / Risky / Unknown / Undeliverable) and a `status` detail,
// because gate.ts, finalize.ts and the `email_verifalia_status` column all read
// those words. Translating once, here, is safer than teaching three readers a
// new vocabulary.
//
// Carried over from the old client, both load-bearing:
//
//  1. A failure is reported to the caller, never swallowed. Saving unverified
//     addresses is what produced the 6.4% bounce rate. Any address without a
//     verdict makes the outcome `incomplete`, and owner-lookup parks those rows
//     as pending_verify for the watchdog.
//  2. Catch-all is carried in `status`. The actor reports it as `risky` plus an
//     `is_catch_all` flag; that is written as `ServerIsCatchAll`, the string the
//     gate's /catch.?all/ check matches.
//
// The actor answers with no row at all for an input it rejects (bad syntax, a
// case-variant duplicate), which Verifalia never did — hence the dedupe and the
// local syntax decision before anything is submitted.

const APIFY_BASE = 'https://api.apify.com/v2'

/** bounceverify/bounceverify-email-verifier. */
const ACTOR_ID = 'j4YDbwiXnPFzYeF5w'

const MAX_EMAILS_PER_RUN = 5000
const EVENT_PRICE_USD = 0.00089
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'])
const SYNTAX_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface VerifiedEntry {
  classification: string
  /** Detail, e.g. ServerIsCatchAll, or the actor's reason text. */
  status: string
}

export interface VerifyOutcome {
  results: Map<string, VerifiedEntry>
  /** True when at least one address did not resolve — callers must not trust gaps. */
  incomplete: boolean
  error: string | null
}

interface ActorVerdict {
  email?: string
  status?: string
  is_catch_all?: boolean
  is_disposable?: boolean
  is_spamtrap?: boolean
  reason?: string
}

interface RunData {
  id: string
  status: string
  defaultDatasetId: string
}

/** Actor verdict → the Verifalia vocabulary the gate is written against. */
export function toEntry(verdict: ActorVerdict): VerifiedEntry {
  const status = (verdict.status ?? '').trim().toLowerCase()
  const catchAll = verdict.is_catch_all === true || /catch.?all/.test(status)

  let classification: string
  if (verdict.is_spamtrap === true || status === 'invalid') {
    classification = 'Undeliverable'
  } else if (status === 'valid' && !catchAll && verdict.is_disposable !== true) {
    classification = 'Deliverable'
  } else if (status === 'valid' || status === 'risky' || status === 'disposable' || catchAll) {
    classification = 'Risky'
  } else {
    classification = 'Unknown'
  }

  return {
    classification,
    status: catchAll ? 'ServerIsCatchAll' : (verdict.reason ?? status),
  }
}

async function apiError(res: Response): Promise<string> {
  const body = await res.json().catch(() => null) as { error?: { type?: string } } | null
  return `HTTP ${res.status}${body?.error?.type ? ` ${body.error.type}` : ''}`
}

/**
 * Verify a set of addresses.
 *
 * @param maxWaitMs wall-clock budget for one actor run. Exceeding it aborts the
 *        run and returns `incomplete: true` rather than throwing, so the caller
 *        can park the affected rows as pending_verify for the watchdog to retry.
 */
export async function verifyEmails(
  emails: string[],
  apiKey: string,
  maxWaitMs = 90_000,
): Promise<VerifyOutcome> {
  const results = new Map<string, VerifiedEntry>()
  const deduped = [...new Set(emails.map(e => e.trim().toLowerCase()).filter(Boolean))]
  if (!deduped.length) return { results, incomplete: false, error: null }

  // The actor skips these silently; decide them here so a gap means a failure.
  for (const e of deduped.filter(e => !SYNTAX_RE.test(e))) {
    results.set(e, { classification: 'Undeliverable', status: 'MalformedAddress' })
  }
  const submit = deduped.filter(e => SYNTAX_RE.test(e))

  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
  const runTimeoutSecs = Math.max(30, Math.ceil(maxWaitMs / 1000))
  let incomplete = false
  let error: string | null = null

  for (let i = 0; i < submit.length; i += MAX_EMAILS_PER_RUN) {
    const chunk = submit.slice(i, i + MAX_EMAILS_PER_RUN)
    const maxChargeUsd = Math.max(0.01, chunk.length * EVENT_PRICE_USD * 2).toFixed(4)

    try {
      const startRes = await fetch(
        `${APIFY_BASE}/acts/${ACTOR_ID}/runs?timeout=${runTimeoutSecs}&memory=512&maxTotalChargeUsd=${maxChargeUsd}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            emails: chunk, concurrency: Math.min(10, chunk.length), skipInvalidSyntax: true,
          }),
        },
      )
      if (!startRes.ok) {
        incomplete = true
        error = error ?? `verifier run did not start: ${await apiError(startRes)}`
        continue
      }

      let run = (await startRes.json() as { data: RunData }).data
      // Past the run's own timeout, so a timed-out run is observed and read.
      const deadline = Date.now() + maxWaitMs + 10_000

      while (!TERMINAL.has(run.status)) {
        const remainingSecs = Math.floor((deadline - Date.now()) / 1000)
        if (remainingSecs <= 0) break
        const pollRes = await fetch(
          `${APIFY_BASE}/actor-runs/${run.id}?waitForFinish=${Math.min(50, remainingSecs)}`,
          { headers },
        )
        if (!pollRes.ok) {
          error = error ?? `verifier poll ${await apiError(pollRes)}`
          break
        }
        run = { ...run, ...(await pollRes.json() as { data: RunData }).data }
      }

      if (!TERMINAL.has(run.status)) {
        incomplete = true
        error = error ?? 'verifier run timed out'
        await fetch(`${APIFY_BASE}/actor-runs/${run.id}/abort`, { method: 'POST', headers })
          .catch(() => {})
      } else if (run.status !== 'SUCCEEDED') {
        incomplete = true
        error = error ?? `verifier run ended ${run.status}`
      }

      const itemsRes = await fetch(
        `${APIFY_BASE}/datasets/${run.defaultDatasetId}/items?clean=true&format=json`,
        { headers },
      )
      if (!itemsRes.ok) {
        incomplete = true
        error = error ?? `verifier results ${await apiError(itemsRes)}`
        continue
      }

      for (const item of await itemsRes.json() as ActorVerdict[]) {
        const key = (item.email ?? '').trim().toLowerCase()
        if (key) results.set(key, toEntry(item))
      }

      // A run that came back short means some addresses have no verdict.
      if (chunk.some(e => !results.has(e))) incomplete = true
    } catch (err) {
      incomplete = true
      error = error ?? (err as Error).message
    }
  }

  return { results, incomplete, error }
}

/**
 * A domain is catch-all when a guaranteed-nonexistent mailbox on it verifies as
 * anything other than Undeliverable. Guessing owner addresses on such a domain
 * produces confident-looking garbage, so the gate refuses to.
 */
export function probeSaysCatchAll(entry: VerifiedEntry | undefined): boolean {
  if (!entry) return true   // no verdict on the probe -> assume the worst
  if (/catch.?all/i.test(entry.status)) return true
  return entry.classification !== 'Undeliverable'
}

export function isCatchAllEntry(entry: VerifiedEntry | undefined): boolean {
  return !!entry && /catch.?all/i.test(entry.status)
}

/** The gate's email rule: exactly Deliverable, and never a catch-all verdict. */
export function isStrictlyDeliverable(entry: VerifiedEntry | undefined): boolean {
  if (!entry) return false
  if (isCatchAllEntry(entry)) return false
  return entry.classification === 'Deliverable'
}
