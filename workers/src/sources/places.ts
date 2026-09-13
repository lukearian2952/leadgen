// Google Places API — the official route, in place of the gosom scraper.
//
// What changes, and why it is worth paying for:
//
//   * **Pagination is authoritative.** `next_page_token` is Google telling us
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
// The cost is real and per-request: Text Search and Place Details are billed
// separately, so `estimateCents` is reported through the same spend ledger as
// every other source.

import { httpFetch } from '../net.js'
import type { Logger } from '../logger.js'
import type { MapsBusiness } from './maps.js'

const BASE = 'https://maps.googleapis.com/maps/api/place'

/**
 * Place Details fields, kept to exactly what the filters and the row need.
 *
 * Billing is per field *group*, so an unused field is not free. `types` and
 * `address_components` are what the niche and geo filters run on; without them
 * a "Wellness New York" run returns Troy MI and the nail bar next door.
 */
const DETAIL_FIELDS = [
  'name', 'formatted_phone_number', 'website', 'url',
  'formatted_address', 'address_components', 'types',
  'business_status', 'user_ratings_total', 'rating', 'geometry/location',
].join(',')

/** Google's published list prices, in cents per request. */
export const TEXT_SEARCH_CENTS = 3.2
export const PLACE_DETAILS_CENTS = 1.7

/**
 * Google issues the next page token before the page is queryable. Asking too
 * soon returns INVALID_REQUEST rather than an error worth retrying, so this is
 * a required wait and not a politeness delay.
 */
const PAGE_TOKEN_DELAY_MS = 2100

/** Text Search returns at most 3 pages of 20. */
const MAX_PAGES = 3

interface TextSearchResult {
  place_id?: string
  name?: string
  formatted_address?: string
  types?: string[]
  business_status?: string
  user_ratings_total?: number
  rating?: number
  geometry?: { location?: { lat?: number; lng?: number } }
}

interface TextSearchResponse {
  status: string
  results?: TextSearchResult[]
  next_page_token?: string
  error_message?: string
}

interface PlaceDetails {
  name?: string
  formatted_phone_number?: string
  website?: string
  url?: string
  formatted_address?: string
  address_components?: Array<{ long_name?: string; short_name?: string; types?: string[] }>
  types?: string[]
  business_status?: string
  user_ratings_total?: number
  rating?: number
  geometry?: { location?: { lat?: number; lng?: number } }
}

/**
 * A status that will not improve on retry.
 *
 * `ZERO_RESULTS` is an answer, not a failure — a city with no med spas is a
 * fact about the city. Retrying it burns quota to be told the same thing.
 */
const TERMINAL = new Set(['OK', 'ZERO_RESULTS', 'NOT_FOUND'])

async function withRetry<T>(
  fn: () => Promise<T>, logger: Logger, label: string, maxRetries = 4, baseDelay = 2000,
): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      const msg = (err as Error).message ?? ''
      // A key problem is not transient and retrying it four times just delays
      // the report by half a minute.
      if (msg.includes('REQUEST_DENIED') || msg.includes('INVALID_REQUEST')) throw err
      if (attempt < maxRetries) {
        const wait = baseDelay * 2 ** attempt + Math.random() * 500
        logger.warn(`${label} failed, retrying`, { attempt: attempt + 1, err: msg, waitMs: Math.round(wait) })
        await new Promise(r => setTimeout(r, wait))
      }
    }
  }
  throw lastErr
}

function componentFacts(details: PlaceDetails): {
  street: string; city: string; state: string; postalCode: string; country: string
} {
  const get = (type: string, short = false) => {
    const c = (details.address_components ?? []).find(x => (x.types ?? []).includes(type))
    return (short ? c?.short_name : c?.long_name) ?? ''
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
   * True when the last page still carried a `next_page_token` — i.e. the city
   * has more businesses than Text Search will return for this query, so a
   * thinner query would find more of them.
   */
  truncated: boolean
  textSearchCalls: number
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

  private async textSearch(query: string, pageToken?: string): Promise<TextSearchResponse> {
    return withRetry(async () => {
      // The query goes on every request, page tokens included. Sent alone, a
      // page token is refused with INVALID_REQUEST however long we wait —
      // measured 2026-09-13 at 3, 6 and 12 seconds — while query + pagetoken
      // returns the next 20 with no overlap. This used to send the token alone,
      // on the belief that both together repeat page 1; that was never run
      // against the live API, and it failed every city of the first campaign.
      const params = new URLSearchParams({ key: this.apiKey, query })
      if (pageToken) params.set('pagetoken', pageToken)

      const res = await httpFetch(`${BASE}/textsearch/json?${params}`, {
        signal: AbortSignal.timeout(20_000),
      })
      if (!res.ok) throw new Error(`Places text search HTTP ${res.status}`)
      const data = await res.json() as TextSearchResponse
      if (!TERMINAL.has(data.status)) {
        throw new Error(`${data.status}: ${data.error_message ?? ''}`)
      }
      return data
    }, this.logger, 'places:textsearch')
  }

  private async details(placeId: string): Promise<PlaceDetails | null> {
    try {
      return await withRetry(async () => {
        const params = new URLSearchParams({
          place_id: placeId, fields: DETAIL_FIELDS, key: this.apiKey,
        })
        const res = await httpFetch(`${BASE}/details/json?${params}`, {
          signal: AbortSignal.timeout(15_000),
        })
        if (!res.ok) throw new Error(`Place details HTTP ${res.status}`)
        const data = await res.json() as { status: string; result?: PlaceDetails; error_message?: string }
        if (!TERMINAL.has(data.status)) {
          throw new Error(`${data.status}: ${data.error_message ?? ''}`)
        }
        return data.result ?? null
      }, this.logger, 'places:details', 3, 1500)
    } catch (err) {
      // One unreachable detail record must not abandon the city. The row is
      // dropped rather than inserted half-built, because a lead with no website
      // and no address cannot be filtered or enriched anyway.
      this.logger.warn('place details failed — dropping this result', {
        placeId, err: (err as Error).message,
      })
      return null
    }
  }

  /**
   * Every business Google will return for one query.
   *
   * Pagination is the whole contract: keep asking while a `next_page_token`
   * comes back, stop the moment one does not. No token is Google saying that
   * is all there is for this query in this city — not a hint to search harder.
   */
  async search(query: string, opts: { max?: number } = {}): Promise<SearchOutcome> {
    const max = opts.max ?? Infinity
    const businesses: MapsBusiness[] = []
    let pageToken: string | undefined
    let pages = 0
    let textSearchCalls = 0
    let detailCalls = 0
    let truncated = false
    let status = 'OK'

    while (pages < MAX_PAGES) {
      if (pageToken) await new Promise(r => setTimeout(r, PAGE_TOKEN_DELAY_MS))

      let page: TextSearchResponse
      try {
        page = await this.textSearch(query, pageToken)
      } catch (err) {
        // Page 1 failing is the city failing, and the caller reports that. A
        // later page failing is not: the businesses already fetched are real
        // and their details were paid for. Throwing here discarded all of them,
        // which is how 36 cities returned nothing when only page 2 was refused.
        if (!pageToken) throw err
        truncated = true
        this.logger.warn('places: a later page failed — keeping the pages already fetched', {
          query, pages, kept: businesses.length, err: (err as Error).message,
        })
        break
      }
      textSearchCalls++
      pages++
      status = page.status

      if (page.status === 'ZERO_RESULTS') break

      for (const result of page.results ?? []) {
        if (businesses.length >= max) break
        const placeId = result.place_id
        if (!placeId) continue

        // Closed businesses are dropped before their detail record is bought:
        // Text Search already carries `business_status`, so paying for the
        // details of a permanently closed shop is spend with no possible use.
        if (result.business_status && result.business_status !== 'OPERATIONAL') continue

        const d = await this.details(placeId)
        detailCalls++
        if (!d) continue
        if (d.business_status && d.business_status !== 'OPERATIONAL') continue

        const facts = componentFacts(d)
        const loc = d.geometry?.location ?? result.geometry?.location

        businesses.push({
          name: d.name ?? result.name ?? '',
          category: (d.types ?? result.types ?? [])[0] ?? '',
          website: d.website ?? '',
          phone: d.formatted_phone_number ?? '',
          address: d.formatted_address ?? result.formatted_address ?? '',
          street: facts.street,
          city: facts.city,
          state: facts.state,
          postalCode: facts.postalCode,
          country: facts.country,
          placeId,
          latitude: loc?.lat ?? null,
          longitude: loc?.lng ?? null,
          rating: d.rating ?? result.rating ?? null,
          reviewCount: d.user_ratings_total ?? result.user_ratings_total ?? 0,
          // The Places API returns no email and no owner. Both were always
          // unverified hints from the scraper anyway; the crawl finds addresses
          // properly and `registry:match` finds owners properly.
          emails: [],
          owner: '',
          link: d.url ?? '',
          // Carried through so the niche filter can run on the full type list
          // rather than the single category string the scraper used to give.
          placeTypes: d.types ?? result.types ?? [],
        })
      }

      pageToken = page.next_page_token
      if (!pageToken) break
      if (businesses.length >= max) { truncated = true; break }
      if (pages >= MAX_PAGES) { truncated = true; break }
    }

    return {
      businesses,
      pages,
      truncated,
      textSearchCalls,
      detailCalls,
      status,
      costCents: textSearchCalls * TEXT_SEARCH_CENTS + detailCalls * PLACE_DETAILS_CENTS,
    }
  }
}
