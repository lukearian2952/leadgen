// Places Text Search (New API) pagination and refusals.
//
// The first Places campaign (2026-09-13, wellness centers / Texas) failed all
// 36 cities: page 1 answered, page 2 was refused because the request carried
// the page token without the query, and because a refused page threw, each
// city's page 1 was discarded with it. The client moved to the New API on
// 2026-09-14; the two lessons still apply and are pinned here.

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

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  }) as unknown as Awaited<ReturnType<typeof httpFetch>>
}

function page(prefix: string, n: number, nextPageToken?: string) {
  return {
    places: Array.from({ length: n }, (_, i) => ({
      id: `${prefix}${i}`, displayName: { text: `${prefix} ${i}` },
      businessStatus: 'OPERATIONAL', types: ['spa'],
    })),
    ...(nextPageToken ? { nextPageToken } : {}),
  }
}

interface Sent { body: Record<string, unknown>; headers: Record<string, string> }

/** Answers each search request with `answer(body)`, recording what was sent. */
function google(answer: (body: Record<string, unknown>) => { body: unknown; status?: number }) {
  const sent: Sent[] = []
  fetchMock.mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    sent.push({ body, headers: init?.headers as Record<string, string> })
    const r = answer(body)
    return respond(r.body, r.status)
  })
  return sent
}

beforeEach(() => { fetchMock.mockReset() })

describe('Places Text Search (New API)', () => {
  it('sends the query along with the page token, and the key in a header', async () => {
    const sent = google(b => ({ body: b.pageToken ? page('b', 2) : page('a', 3, 'TOKEN') }))

    const outcome = await new PlacesSource('key', silent).search('wellness centers in Frisco')

    expect(sent).toHaveLength(2)
    expect(sent[1].body.pageToken).toBe('TOKEN')
    expect(sent[1].body.textQuery).toBe('wellness centers in Frisco')
    expect(sent[0].headers['X-Goog-Api-Key']).toBe('key')
    expect(sent[0].headers['X-Goog-FieldMask']).toContain('places.websiteUri')
    expect(outcome.businesses).toHaveLength(5)
    expect(outcome.pages).toBe(2)
    expect(outcome.detailCalls).toBe(0)
  }, 10_000)

  it('maps the New API place shape onto a business row', async () => {
    google(() => ({ body: { places: [{
      id: 'p1', displayName: { text: 'Wrap Kings' }, businessStatus: 'OPERATIONAL',
      types: ['car_repair', 'point_of_interest'], websiteUri: 'https://wrapkings.com/',
      nationalPhoneNumber: '(512) 555-0100', googleMapsUri: 'https://maps.google.com/?cid=1',
      formattedAddress: '1 Main St, Austin, TX 78701, USA',
      location: { latitude: 30.26, longitude: -97.74 }, rating: 4.8, userRatingCount: 120,
      addressComponents: [
        { longText: '1', shortText: '1', types: ['street_number'] },
        { longText: 'Main Street', shortText: 'Main St', types: ['route'] },
        { longText: 'Austin', shortText: 'Austin', types: ['locality', 'political'] },
        { longText: 'Texas', shortText: 'TX', types: ['administrative_area_level_1'] },
        { longText: '78701', shortText: '78701', types: ['postal_code'] },
        { longText: 'United States', shortText: 'US', types: ['country'] },
      ],
    }] } }))

    const [b] = (await new PlacesSource('key', silent).search('wraps in Austin')).businesses

    expect(b).toMatchObject({
      name: 'Wrap Kings', placeId: 'p1', website: 'https://wrapkings.com/',
      phone: '(512) 555-0100', street: '1 Main Street', city: 'Austin', state: 'TX',
      postalCode: '78701', country: 'US', latitude: 30.26, longitude: -97.74,
      rating: 4.8, reviewCount: 120, category: 'car_repair',
      link: 'https://maps.google.com/?cid=1',
    })
  })

  it('drops closed businesses and treats an empty body as zero results', async () => {
    google(() => ({ body: { places: [
      { id: 'open', businessStatus: 'OPERATIONAL' },
      { id: 'shut', businessStatus: 'CLOSED_PERMANENTLY' },
    ] } }))
    const outcome = await new PlacesSource('key', silent).search('wraps in Waco')
    expect(outcome.businesses.map(b => b.placeId)).toEqual(['open'])

    google(() => ({ body: {} }))
    const empty = await new PlacesSource('key', silent).search('wraps in Nowhere')
    expect(empty.businesses).toHaveLength(0)
    expect(empty.status).toBe('ZERO_RESULTS')
  })

  it('keeps page 1 when a later page is refused', async () => {
    google(b => (b.pageToken
      ? { status: 400, body: { error: { status: 'INVALID_ARGUMENT', message: 'bad token' } } }
      : { body: page('a', 4, 'TOKEN') }))

    const outcome = await new PlacesSource('key', silent).search('wellness centers in Irving')

    // Throwing here used to discard these four, and with them the whole city.
    expect(outcome.businesses).toHaveLength(4)
    expect(outcome.truncated).toBe(true)
    // A refused page is not a billed search.
    expect(outcome.textSearchCalls).toBe(1)
  }, 10_000)

  it('fails the city at once, without retrying, when the key is refused', async () => {
    const sent = google(() => ({
      status: 403,
      body: { error: { status: 'PERMISSION_DENIED', message: 'API_KEY_IP_ADDRESS_BLOCKED' } },
    }))

    await expect(new PlacesSource('key', silent).search('wellness centers in Waco'))
      .rejects.toThrow(/PERMISSION_DENIED/)
    expect(sent).toHaveLength(1)
  })
})
