// Places Text Search pagination, against the behaviour of the live API.
//
// The first Places campaign (2026-09-13, wellness centers / Texas) failed all
// 36 cities. Page 1 answered every time; page 2 was refused with
// INVALID_REQUEST, because the request carried the page token without the
// query — measured refused at 3, 6 and 12 seconds, and accepted at 2.1 s once
// the query rode along. And because a refused page threw, each city's page 1
// was discarded with it.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../src/net.js', () => ({
  httpFetch: vi.fn(),
  networkMode: () => 'test',
}))

import { httpFetch } from '../src/net.js'
import { PlacesSource } from '../src/sources/places.js'
import { Logger } from '../src/logger.js'

const silent = new Logger('error')
const fetchMock = vi.mocked(httpFetch)

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  }) as unknown as Awaited<ReturnType<typeof httpFetch>>
}

function page(prefix: string, n: number, nextToken?: string) {
  return {
    status: 'OK',
    results: Array.from({ length: n }, (_, i) => ({
      place_id: `${prefix}${i}`, name: `${prefix} ${i}`, business_status: 'OPERATIONAL',
    })),
    ...(nextToken ? { next_page_token: nextToken } : {}),
  }
}

/** Answers details with a minimal operational record; text search per `pages`. */
function google(pages: (params: URLSearchParams) => unknown) {
  const textSearches: URLSearchParams[] = []
  fetchMock.mockImplementation(async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/details/json')) {
      return json({ status: 'OK', result: { name: 'x', business_status: 'OPERATIONAL', types: ['spa'] } })
    }
    textSearches.push(url.searchParams)
    return json(pages(url.searchParams))
  })
  return textSearches
}

beforeEach(() => { fetchMock.mockReset() })

describe('Places Text Search pagination', () => {
  it('sends the query along with the page token', async () => {
    const calls = google(p => (p.get('pagetoken') ? page('b', 2) : page('a', 3, 'TOKEN')))

    const outcome = await new PlacesSource('key', silent).search('wellness centers in Frisco')

    expect(calls).toHaveLength(2)
    expect(calls[1].get('pagetoken')).toBe('TOKEN')
    // The request Google refuses is the token on its own.
    expect(calls[1].get('query')).toBe('wellness centers in Frisco')
    expect(outcome.businesses).toHaveLength(5)
    expect(outcome.pages).toBe(2)
  }, 10_000)

  it('keeps page 1 when a later page is refused', async () => {
    google(p => (p.get('pagetoken')
      ? { status: 'INVALID_REQUEST', error_message: '' }
      : page('a', 4, 'TOKEN')))

    const outcome = await new PlacesSource('key', silent).search('wellness centers in Irving')

    // Throwing here used to discard these four, and with them the whole city.
    expect(outcome.businesses).toHaveLength(4)
    expect(outcome.truncated).toBe(true)
    // A refused page is not a billed search.
    expect(outcome.textSearchCalls).toBe(1)
  }, 10_000)

  it('still fails the city when page 1 itself is refused', async () => {
    google(() => ({ status: 'REQUEST_DENIED', error_message: 'You must enable Billing' }))

    await expect(new PlacesSource('key', silent).search('wellness centers in Waco'))
      .rejects.toThrow(/REQUEST_DENIED/)
  })
})
