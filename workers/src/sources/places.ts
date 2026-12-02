// Google Places API (New) — the official route, in place of the gosom scraper.
//
// What changes, and why it is worth paying for:
//
//   * **Pagination is authoritative.** `nextPageToken` is Google telling us
//     there is more; its absence is Google telling us there is not. The scraper
//     had no equivalent — a thin result was indistinguishable from a blocked
//     one, which is how a 48-query statewide run returned 8 rows and looked
//     like a niche with no businesses in it.
//   * **No residential proxy, no exit-IP roulette.** Results are keyed to the
//     query, not to where the request appears to come from, so the whole class
//     of "the scrape ran from Córdoba and quietly returned the wrong city" is
//     gone.
//   * **`types` instead of one category string.** The niche filter was written
//     against Place types and had to be loosened to a keyword match to cope
//     with the scraper's single free-text category. It can be strict again.
//
// Why the New API and not the legacy one: legacy Places cannot be enabled on a
// Cloud project created after March 2025, and discovery moved to a fresh
// project on 2026-09-14 after the old one started refusing every request.
//
// One Text Search request now returns everything the row needs — website,
// phone, address components, types — so there is no Place Details call per
// business. The legacy client bought one per result, which made a 20-result
// page cost ~37¢; it is one request now.

import { httpFetch } from '../net.js'
import type { Logger } from '../logger.js'
import type { MapsBusiness } from './maps.js'

const SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText'

/**
 * The response fields we pay for.
 *
 * Billing is by the most expensive field in the mask, and `websiteUri`,
 * `nationalPhoneNumber`, `rating` and `userRatingCount` put this request in the
 * Enterprise tier. That is still far cheaper than the Details call per result it
 * replaces. `types` and `addressComponents` are what the niche and geo filters
 * run on; without them a "Wellness New York" run returns Troy MI and the nail
 * bar next door.
 */
const FIELD_MASK = [
  'places.id', 'places.displayName', 'places.formattedAddress',
  'places.addressComponents', 'places.types', 'places.businessStatus',
  'places.nationalPhoneNumber', 'places.websiteUri', 'places.googleMapsUri',
  'places.location', 'places.rating', 'places.userRatingCount',
  'nextPageToken',
].join(',')

/** Google's list price for Text Search Enterprise, in cents per request. */
export const TEXT_SEARCH_CENTS = 3.5

/**
 * A short wait before asking for the next page. The legacy API refused a token
 * used too soon; kept as cheap insurance rather than a measured requirement.
 */
const PAGE_TOKEN_DELAY_MS = 2100

/** Text Search returns at most 3 pages of 20. */
const MAX_PAGES = 3
const PAGE_SIZE = 20

interface NewPlace {
  id?: string
  displayName?: { text?: string }
  formattedAddress?: string
  addressComponents?: Array<{ longText?: string; shortText?: string; types?: string[] }>
  types?: string[]
  businessStatus?: string
  nationalPhoneNumber?: string
  websiteUri?: string
  googleMapsUri?: string
  location?: { latitude?: number; longitude?: number }
  rating?: number
  userRatingCount?: number
}

interface SearchTextResponse {
  places?: NewPlace[]
  nextPageToken?: string
}

/**
 * An error Google will give again on retry — a bad key, a disabled API, an IP
 * or billing refusal, a malformed request. Retrying these four times only
 * delays the report by half a minute.
 */
class PlacesRefusal extends Error {}

async function withRetry<T>(
  fn: () => Promise<T>, logger: Logger, label: string, maxRetries = 4, baseDelay = 2000,
): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      if (err instanceof PlacesRefusal) throw err
      const msg = (err as Error).message ?? ''
      if (attempt < maxRetries) {
        const wait = baseDelay * 2 ** attempt + Math.random() * 500
        logger.warn(`${label} failed, retrying`, { attempt: attempt + 1, err: msg, waitMs: Math.round(wait) })
        await new Promise(r => setTimeout(r, wait))
      }
    }
  }
  throw lastErr
}

function componentFacts(place: NewPlace): {
  street: string; city: string; state: string; postalCode: string; country: string
} {
  const get = (type: string, short = false) => {
    const c = (place.addressComponents ?? []).find(x => (x.types ?? []).includes(type))
    return (short ? c?.shortText : c?.longText) ?? ''
  }
  const streetNumber = get('street_number')
  const route = get('route')
  return {
    street: [streetNumber, route].filter(Boolean).join(' '),
    city: get('locality') || get('postal_town') || get('sublocality') ||
          get('administrative_area_level_3'),
    state: get('administrative_area_level_1', true),
    postalCode: get('postal_code'),
    country: get('country', true),
  }
}

export interface SearchOutcome {
  businesses: MapsBusiness[]
  /** Pages actually fetched. 3 means Google had more than it would hand over. */
  pages: number
  /**
   * True when the last page still carried a `nextPageToken` — i.e. the city
   * has more businesses than Text Search will return for this query, so a
   * thinner query would find more of them.
   */
  truncated: boolean
  textSearchCalls: number
  /** Always 0 on the New API; kept so the job's ledger shape is unchanged. */
  detailCalls: number
  costCents: number
  status: string
}

export class PlacesSource {
  constructor(
    private readonly apiKey: string,
    private readonly logger: Logger,
  ) {}

  get configured(): boolean { return Boolean(this.apiKey) }

  private async textSearch(query: string, pageToken?: string): Promise<SearchTextResponse> {
    return withRetry(async () => {
      // The query goes on every request, page tokens included — Google requires
      // every other parameter of a paged request to match the first one.
      const body: Record<string, unknown> = { textQuery: query, pageSize: PAGE_SIZE }
      if (pageToken) body.pageToken = pageToken

      const res = await httpFetch(SEARCH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.apiKey,
          'X-Goog-FieldMask': FIELD_MASK,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as {
          error?: { status?: string; message?: string }
        }
        const msg = `${data.error?.status ?? `HTTP ${res.status}`}: ${data.error?.message ?? ''}`
        // 429 and 5xx are worth another try; every other 4xx is a refusal that
        // will read the same next time.
        if (res.status === 429 || res.status >= 500) throw new Error(msg)
        throw new PlacesRefusal(msg)
      }
      return await res.json() as SearchTextResponse
    }, this.logger, 'places:textsearch')
  }

  /**
   * Every business Google will return for one query.
   *
   * Pagination is the whole contract: keep asking while a `nextPageToken`
   * comes back, stop the moment one does not. No token is Google saying that
   * is all there is for this query in this city — not a hint to search harder.
   */
  async search(query: string, opts: { max?: number } = {}): Promise<SearchOutcome> {
    const max = opts.max ?? Infinity
    const businesses: MapsBusiness[] = []
    let pageToken: string | undefined
    let pages = 0
    let textSearchCalls = 0
    let truncated = false
    let status = 'OK'

    while (pages < MAX_PAGES) {
      if (pageToken) await new Promise(r => setTimeout(r, PAGE_TOKEN_DELAY_MS))

      let page: SearchTextResponse
      try {
        page = await this.textSearch(query, pageToken)
      } catch (err) {
        // Page 1 failing is the city failing, and the caller reports that. A
        // later page failing is not: the businesses already fetched are real
        // and were paid for. Throwing here discarded all of them, which is how
        // 36 cities returned nothing when only page 2 was refused.
        if (!pageToken) throw err
        truncated = true
        this.logger.warn('places: a later page failed — keeping the pages already fetched', {
          query, pages, kept: businesses.length, err: (err as Error).message,
        })
        break
      }
      textSearchCalls++
      pages++

      const results = page.places ?? []
      // The New API answers a query with no matches with an empty body rather
      // than a ZERO_RESULTS status.
      status = results.length ? 'OK' : 'ZERO_RESULTS'
      if (!results.length) break

      for (const p of results) {
        if (businesses.length >= max) break
        if (!p.id) continue
        if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') continue

        const facts = componentFacts(p)
        const types = p.types ?? []

        businesses.push({
          name: p.displayName?.text ?? '',
          category: types[0] ?? '',
          website: p.websiteUri ?? '',
          phone: p.nationalPhoneNumber ?? '',
          address: p.formattedAddress ?? '',
          street: facts.street,
          city: facts.city,
          state: facts.state,
          postalCode: facts.postalCode,
          country: facts.country,
          placeId: p.id,
          latitude: p.location?.latitude ?? null,
          longitude: p.location?.longitude ?? null,
          rating: p.rating ?? null,
          reviewCount: p.userRatingCount ?? 0,
          // The Places API returns no email and no owner. Both were always
          // unverified hints from the scraper anyway; the crawl finds addresses
          // properly and `registry:match` finds owners properly.
          emails: [],
          owner: '',
          link: p.googleMapsUri ?? '',
          // Carried through so the niche filter can run on the full type list
          // rather than the single category string the scraper used to give.
          placeTypes: types,
        })
      }

      pageToken = page.nextPageToken
      if (!pageToken) break
      if (businesses.length >= max) { truncated = true; break }
      if (pages >= MAX_PAGES) { truncated = true; break }
    }

    return {
      businesses,
      pages,
      truncated,
      textSearchCalls,
      detailCalls: 0,
      status,
      costCents: textSearchCalls * TEXT_SEARCH_CENTS,
    }
  }
}
