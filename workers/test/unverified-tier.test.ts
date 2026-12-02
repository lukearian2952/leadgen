// The unverified-tier monitor.
//
// 20 of 201 Tier C rows had been given a terminal tier without any verifier
// ever running on them. `email_status` was `unknown` — the absence of a verdict,
// not a statement about a mailbox — and they were counted as unmailable in every
// yield figure the project quoted. Re-running them converted 10 of 20 to
// sendable, 8 to Tier A.
//
// Nothing was watching: the watchdog re-queues `pending_verify`, and these had
// been quietly finalised instead. This monitor exists so the next occurrence is
// an alert rather than a discovery.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ALERT_UNVERIFIED_TIERED } from '../src/verify/alerts.js'

const src = readFileSync(
  fileURLToPath(new URL('../src/jobs/reconcile.ts', import.meta.url)), 'utf8')

/** The predicate the SQL encodes, as a decision rule. */
const isSuspect = (tier: string, paidChecks: number, verifySvcChecks: number) =>
  ['A', 'B', 'C'].includes(tier) && paidChecks + verifySvcChecks === 0

describe('what counts as unverified', () => {
  it('flags a tiered row nothing checked', () => {
    expect(isSuspect('C', 0, 0)).toBe(true)
    expect(isSuspect('A', 0, 0)).toBe(true)
    expect(isSuspect('B', 0, 0)).toBe(true)
  })

  it('does not flag a row a verifier actually judged', () => {
    expect(isSuspect('C', 7, 0)).toBe(false)
    // hybrid topology moves the other counter.
    expect(isSuspect('C', 0, 3)).toBe(false)
  })

  it('never flags `rejected`', () => {
    // A lead with no candidate addresses is rejected *before* verification, by
    // design. Counting it would fire the alert on every campaign, and an alert
    // that always fires is not a monitor.
    expect(isSuspect('rejected', 0, 0)).toBe(false)
  })
})

describe('the check is wired into finalisation', () => {
  it('runs at the moment a tier stops being provisional', () => {
    const finalise = src.indexOf('// ── finished ──')
    const check = src.indexOf("and l.tier in ('Gold','Meh','Risky')")
    expect(finalise).toBeGreaterThan(0)
    expect(check).toBeGreaterThan(finalise)
  })

  it('counts both verifier topologies, not just the paid one', () => {
    expect(src).toContain("coalesce((j.detail->>'paid_verifier_checks')::int, 0)")
    expect(src).toContain("coalesce((j.detail->>'verify_svc_checks')::int, 0)")
  })

  it('still counts runs recorded before the Verifalia swap', () => {
    // job_runs from before 2026-09-13 carry the paid count as verifalia_checks.
    // Dropping that key would flag every one of those leads as never verified.
    expect(src).toContain("coalesce((j.detail->>'verifalia_checks')::int, 0)")
  })

  it('excludes rejected in the SQL, not only in intent', () => {
    expect(src).not.toMatch(/l\.tier in \('A','B','C','rejected'\)/)
  })

  it('raises the alert and records the count on the run', () => {
    expect(src).toContain(`kind: ALERT_UNVERIFIED_TIERED`)
    expect(src).toContain('unverified_tiered: unverifiedCount')
  })

  it('is a warning, not an error — the run worked, the number is unsafe', () => {
    const at = src.indexOf('kind: ALERT_UNVERIFIED_TIERED')
    expect(src.slice(at, at + 200)).toContain("severity: 'warning'")
  })

  it('the alert kind is the stable string the UI matches on', () => {
    expect(ALERT_UNVERIFIED_TIERED).toBe('tiered_rows_unverified')
  })
})

describe('an unavailable verifier never re-tiers a lead', () => {
  // The 2026-08-26 incident: Verifalia ran out of credits mid-run and every
  // remaining candidate came back `unknown`, which at a glance is
  // indistinguishable from "we checked and could not tell". Tiering on that
  // would have written Ass over verdicts already paid for.
  const enrich = readFileSync(
    new URL('../src/jobs/enrich-lead.ts', import.meta.url), 'utf8')

  it('parks the lead instead of assigning a tier', () => {
    const guard = enrich.indexOf('outcome.results.some(r => r.unavailable)')
    const tier = enrich.indexOf('const tier = assignTier({')
    expect(guard).toBeGreaterThan(0)
    // The guard has to come first, and return, or it decides nothing.
    expect(tier).toBeGreaterThan(guard)
    expect(enrich.slice(guard, tier)).toContain('pending_verify = true')
    expect(enrich.slice(guard, tier)).toMatch(/\breturn\b/)
  })

  it('leaves the existing tier column alone', () => {
    const guard = enrich.indexOf('outcome.results.some(r => r.unavailable)')
    const block = enrich.slice(guard, guard + 1200)
    // The parking update touches pending_verify, verify_attempts and evidence.
    // It must not write `tier`, or the outage overwrites the verdict.
    expect(block).not.toMatch(/set[\s\S]{0,200}\btier\s*=/)
  })
})
