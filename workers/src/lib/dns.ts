// Ported from v1 `_shared/dns.ts`. DNS-over-HTTPS with two resolvers and a
// process-wide memo: many leads in a campaign share a domain.
//
// `null` (both resolvers failed) is NOT a rejection. A resolver outage must not
// silently empty an export, so the caller decides.

import { httpFetch } from '../net.js'

// Gate rule 3: the website domain must actually accept mail.
//
// Deno.resolveDns is not dependable inside the Supabase edge runtime, so this
// goes over DNS-over-HTTPS instead — plain fetch, works anywhere, and lets us
// fall back to a second resolver when the first is flaky.

const DOH_ENDPOINTS = [
  (name: string) => `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=MX`,
  (name: string) => `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=MX`,
]

interface DohAnswer { type?: number; data?: string }
interface DohResponse { Status?: number; Answer?: DohAnswer[] }

/**
 * Process-wide memo. Many leads in a campaign share a domain (chains, franchise
 * sites), and a single edge invocation checks a whole batch.
 */
const mxCache = new Map<string, boolean>()

async function queryMx(domain: string): Promise<boolean | null> {
  for (const build of DOH_ENDPOINTS) {
    try {
      const res = await httpFetch(build(domain), {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(6000),
      })
      if (!res.ok) continue
      const json = await res.json() as DohResponse
      // NXDOMAIN (3) is a definitive "no".
      if (json.Status === 3) return false
      if (json.Status !== 0) continue
      const hasMx = (json.Answer ?? []).some(a => a.type === 15 && !!a.data)
      return hasMx
    } catch { /* try the next resolver */ }
  }
  return null   // both resolvers failed — caller decides
}

/**
 * Returns true/false when the lookup succeeded, or null when every resolver
 * failed. Null must not be treated as a rejection: a resolver outage would
 * otherwise wipe out an entire campaign's export.
 */
export async function hasMx(domain: string): Promise<boolean | null> {
  const d = (domain ?? '').toLowerCase().trim()
  if (!d || !d.includes('.')) return false
  if (mxCache.has(d)) return mxCache.get(d)!

  const result = await queryMx(d)
  if (result !== null) mxCache.set(d, result)
  return result
}

/** Resolve MX for many domains with bounded concurrency. */
export async function hasMxBatch(
  domains: string[], concurrency = 8,
): Promise<Map<string, boolean | null>> {
  const unique = [...new Set(domains.filter(Boolean).map(d => d.toLowerCase()))]
  const out = new Map<string, boolean | null>()
  let cursor = 0

  async function worker() {
    while (cursor < unique.length) {
      const domain = unique[cursor++]
      out.set(domain, await hasMx(domain))
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, unique.length) }, worker),
  )
  return out
}

// ---------------------------------------------------------------------------
// Who runs this domain's mail?
//
// Needed because a verifier's verdict is only as good as the receiving server's
// willingness to answer honestly, and Exchange Online is not willing. A tenant
// with Directory-Based Edge Blocking off — the default for most small
// businesses — accepts every recipient at the edge and returns a delivery
// failure by mail hours later. Any SMTP-probing verifier therefore sees "250
// OK" for a mailbox that does not exist, and reports it Deliverable.
//
// This is a property of the recipient's hosting, not of our verifier, so no
// change of provider fixes it. Knowing *which* domains are affected is what
// lets the tier rules demand a second, independent piece of evidence there.

const MX_HOST_CACHE = new Map<string, string[]>()

/** MX hostnames for a domain, lowercased, best-priority first. `[]` if none. */
export async function mxHosts(domain: string): Promise<string[]> {
  const d = (domain ?? '').toLowerCase().trim()
  if (!d || !d.includes('.')) return []
  const cached = MX_HOST_CACHE.get(d)
  if (cached) return cached

  for (const build of DOH_ENDPOINTS) {
    try {
      const res = await httpFetch(build(d), {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(6000),
      })
      if (!res.ok) continue
      const json = await res.json() as DohResponse
      if (json.Status !== 0) continue
      // DoH returns "10 aspmx.l.google.com." — priority, then host, then a
      // trailing dot that would break every comparison downstream.
      const hosts = (json.Answer ?? [])
        .filter(a => a.type === 15 && !!a.data)
        .map(a => (a.data ?? '').trim().split(/\s+/).pop() ?? '')
        .map(h => h.replace(/\.$/, '').toLowerCase())
        .filter(Boolean)
      MX_HOST_CACHE.set(d, hosts)
      return hosts
    } catch { /* try the next resolver */ }
  }
  return []
}

/**
 * Does this domain receive its mail through Microsoft 365?
 *
 * Matched on the MX host rather than a domain list, because the tenant's own
 * domain tells you nothing — `beautybyjitka.com` is Exchange Online and reads
 * like anything else. Every M365 tenant's MX resolves under
 * `mail.protection.outlook.com`; the other two forms cover Microsoft's older
 * and consumer-facing endpoints.
 */
export function isMicrosoftMx(hosts: readonly string[]): boolean {
  return hosts.some(h =>
    h.endsWith('.mail.protection.outlook.com') ||
    h.endsWith('.outlook.com') ||
    h.endsWith('.hotmail.com'))
}

/** Convenience: resolve and classify in one call. */
export async function isMicrosoftHosted(domain: string): Promise<boolean> {
  return isMicrosoftMx(await mxHosts(domain))
}
