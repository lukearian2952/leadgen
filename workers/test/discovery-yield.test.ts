import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  LOCATION_MAP, expandLocation, subAreaQueries, hasCuratedCities,
} from '../src/lib/locations.js'
import { resolveLocationScope, checkInScope, haversineMiles } from '../src/lib/geo.js'
import {
  maxQueries, mapsDepth, attributeToCities, cityLabelName,
  MAPS_DEPTH_DEFAULT, MAPS_DEPTH_MAX,
} from '../src/jobs/maps-discover.js'
import { nicheQueryVariants } from '../src/lib/niche-types.js'
import { UNLIMITED_TARGET, isUnlimitedTarget } from '../src/lib/targets.js'
import {
  defaultBudgetBytes, BYTES_PER_BUSINESS_BUDGET, UNLIMITED_DEFAULT_BUDGET_BYTES,
} from '../src/proxy/budget.js'
import { shouldRunSerp, registryCovers } from '../src/jobs/registry-match.js'
import type { MapsBusiness } from '../src/sources/maps.js'

/**
 * Every metro geo.ts knows a centre for. Read out of the source rather than
 * exported, so the guard covers keys added later without anyone remembering
 * to update this list.
 */
const METRO_CENTRE_KEYS: string[] = (() => {
  const src = readFileSync(
    fileURLToPath(new URL('../src/lib/geo.ts', import.meta.url)), 'utf8')
  const block = src.slice(src.indexOf('const METRO_CENTRE'))
  return [...block.slice(0, block.indexOf('\n}')).matchAll(/^\s*'([^']+)':/gm)]
    .map(m => m[1])
})()

/** Minimal MapsBusiness — only the fields these paths read. */
function biz(partial: Partial<MapsBusiness>): MapsBusiness {
  return {
    name: '', category: '', website: '', phone: '', address: '', street: '',
    city: '', state: '', postalCode: '', country: 'US', placeId: '',
    latitude: null, longitude: null, rating: null, reviewCount: 0,
    emails: [], owner: '', link: '', ...partial,
  }
}

describe('metro expansion is sized to the metro', () => {
  it('gives Los Angeles more than one batch of cities', () => {
    // The bug: 'los angeles' held 10 cities, perBatch is 36, so
    // `moreBatches = 36 < 10` was false and a target of 500 got exactly one
    // batch of 10 queries. Discovery has to be able to continue.
    const cities = expandLocation('Los Angeles')
    const perBatch = Math.floor(maxQueries({}) / nicheQueryVariants('med spa').length)
    expect(cities.length).toBeGreaterThan(perBatch)
  })

  it('does not let a major metro be out-searched by a suburb of one', () => {
    // Long Island had 30 towns and Los Angeles had 10, so the smaller market
    // was searched three times harder. That is the whole defect, as an assert.
    expect(expandLocation('Los Angeles').length)
      .toBeGreaterThan(expandLocation('Long Island').length)
  })

  it('states every city, because Glendale is in three of them', () => {
    for (const [metro, cities] of Object.entries(LOCATION_MAP)) {
      // Canadian metros are the one list keyed to a province, not a state code.
      if (metro === 'ontario') continue
      for (const city of cities) {
        expect(city, `${metro}: ${city}`).toMatch(/\s[A-Z]{2}$/)
      }
    }
  })

  it('has no duplicate queries inside a metro', () => {
    for (const [metro, cities] of Object.entries(LOCATION_MAP)) {
      const lower = cities.map(c => c.toLowerCase())
      expect(new Set(lower).size, metro).toBe(cities.length)
    }
  })
})

describe('metro scope rejects the next region over', () => {
  const la = resolveLocationScope('Los Angeles')

  it('resolves a centre and a radius, not just a state', () => {
    expect(la.stateCodes).toEqual(['CA'])
    expect(la.centre).toBeDefined()
    expect(la.radiusMiles).toBeGreaterThan(0)
  })

  it('still resolves the metro when the state is spelled out too', () => {
    // "Los Angeles, CA" hit the trailing-state-code branch and returned before
    // the metro tables were consulted, so it was scoped to all of California.
    const withCode = resolveLocationScope('Los Angeles, CA')
    expect(withCode.centre).toBeDefined()
    expect(withCode.radiusMiles).toBe(la.radiusMiles)
  })

  it('drops Stockton from a Los Angeles run', () => {
    // A real lead from the real run: valid CA, 300 miles away, kept.
    const reason = checkInScope(
      { state: 'CA', country: 'US', formattedAddress: 'Stockton, CA',
        latitude: 37.958, longitude: -121.291 }, la)
    expect(reason).toMatch(/^outside_metro:\d+mi$/)
  })

  it('keeps the suburbs an operator means by "Los Angeles"', () => {
    for (const [city, lat, lon] of [
      ['Long Beach', 33.770, -118.194], ['Pasadena', 34.148, -118.145],
      ['Santa Monica', 34.019, -118.491], ['Newport Beach', 33.619, -117.929],
    ] as Array<[string, number, number]>) {
      expect(checkInScope(
        { state: 'CA', country: 'US', formattedAddress: city, latitude: lat, longitude: lon },
        la), city).toBeNull()
    }
  })

  it('reaches Montauk on a Long Island run', () => {
    // The South Fork is 64 miles from the middle of the island; a radius tuned
    // by eye cut it off.
    expect(checkInScope(
      { state: 'NY', country: 'US', formattedAddress: 'Montauk, NY',
        latitude: 41.036, longitude: -71.954 },
      resolveLocationScope('Long Island, NY'))).toBeNull()
  })

  it('fails open when the row has no coordinates', () => {
    // Every filter in geo.ts fails open on missing data. A source that does not
    // publish lat/lon must not silently empty the export.
    expect(checkInScope(
      { state: 'CA', country: 'US', formattedAddress: 'somewhere' }, la)).toBeNull()
  })

  it('reports the state mismatch in preference to the distance', () => {
    expect(checkInScope(
      { state: 'NV', country: 'US', formattedAddress: 'Las Vegas, NV',
        latitude: 36.170, longitude: -115.140 }, la)).toBe('state_mismatch:NV')
  })

  it('leaves a national run unbounded', () => {
    const us = resolveLocationScope('United States')
    expect(us.centre).toBeUndefined()
    expect(checkInScope(
      { state: 'CA', country: 'US', formattedAddress: '', latitude: 37.9, longitude: -121.2 },
      us)).toBeNull()
  })

  it('measures distance correctly', () => {
    // LA → NYC, ~2,450 miles.
    expect(haversineMiles(34.052, -118.244, 40.713, -74.006)).toBeGreaterThan(2400)
    expect(haversineMiles(34.052, -118.244, 40.713, -74.006)).toBeLessThan(2500)
    expect(haversineMiles(34.052, -118.244, 34.052, -118.244)).toBe(0)
  })
})

describe('scrape depth follows demand', () => {
  it('keeps the old default when nothing is known', () => {
    expect(mapsDepth({})).toBe(MAPS_DEPTH_DEFAULT)
  })

  it('never goes below the old default', () => {
    // A 10-lead run must not scrape shallower than the pipeline always has.
    expect(mapsDepth({}, 1)).toBe(MAPS_DEPTH_DEFAULT)
  })

  it('holds the default until a city must yield more than five pages', () => {
    // Depth was never the bottleneck — depth 10 runs averaged fewer rows per
    // query than depth 5 ones — so this must not quietly raise the floor and
    // spend residential bytes on a hypothesis the data contradicts.
    expect(mapsDepth({}, 50)).toBe(MAPS_DEPTH_DEFAULT)   // 3 pages
    expect(mapsDepth({}, 100)).toBe(MAPS_DEPTH_DEFAULT)  // 5 pages
  })

  it('digs deeper only when the per-city share genuinely needs it', () => {
    expect(mapsDepth({}, 140)).toBeGreaterThan(MAPS_DEPTH_DEFAULT)  // 7 pages
    expect(mapsDepth({}, 10_000)).toBe(MAPS_DEPTH_MAX)
  })

  it('lets the operator override it outright', () => {
    expect(mapsDepth({ MAPS_DEPTH: '7' }, 500)).toBe(7)
  })
})

describe('per-city attribution', () => {
  const cities = ['Santa Monica CA', 'Compton CA', 'Sherman Oaks CA']

  it('strips the state code from a query label', () => {
    expect(cityLabelName('Santa Monica CA')).toBe('santa monica')
    expect(cityLabelName('Los Angeles CA')).toBe('los angeles')
  })

  it('counts each city separately instead of stamping the batch total', () => {
    const a = biz({ name: 'A', city: 'Santa Monica' })
    const b = biz({ name: 'B', city: 'Santa Monica' })
    const c = biz({ name: 'C', city: 'Compton' })
    const tally = attributeToCities([a, b, c], [a, c], cities)

    expect(tally.get('Santa Monica CA')).toEqual({ returned: 2, kept: 1 })
    expect(tally.get('Compton CA')).toEqual({ returned: 1, kept: 1 })
    // A city that produced nothing must read as nothing, not as the batch total.
    expect(tally.get('Sherman Oaks CA')).toEqual({ returned: 0, kept: 0 })
  })

  it('leaves results from unsearched cities unattributed', () => {
    // The Los Angeles run put 10 of its 12 leads in cities it never searched.
    // Those must not be credited to a city that in fact returned nothing.
    const stockton = biz({ name: 'RenewMD', city: 'Stockton' })
    const tally = attributeToCities([stockton], [stockton], cities)
    const attributed = [...tally.values()].reduce((n, t) => n + t.returned, 0)
    expect(attributed).toBe(0)
  })
})

describe('SERP is enabled where no registry can name the owner', () => {
  it('stays off for a brick-and-mortar niche inside a registry state', () => {
    // The original measurement — 2 usable names across 254 businesses — was
    // taken here, and it still holds here.
    for (const state of ['NY', 'FL', 'CO', 'OR', 'CT']) {
      expect(shouldRunSerp('med spa', state), state).toBe(false)
      expect(registryCovers(state), state).toBe(true)
    }
  })

  it('turns on for the same niche where there is no registry', () => {
    // CA names 15% of businesses against NY's 48%, and the site crawl is the
    // only source left. `serpWouldHelp` still limits the spend to leads that
    // have no name at all.
    for (const state of ['CA', 'IL', 'NC', 'AZ', 'TX']) {
      expect(shouldRunSerp('med spa', state), state).toBe(true)
      expect(registryCovers(state), state).toBe(false)
    }
  })

  it('treats an unknown state as uncovered', () => {
    // No registry can be selected for it either.
    expect(shouldRunSerp('med spa', '')).toBe(true)
  })

  it('accepts a spelled-out state name', () => {
    expect(registryCovers('New York')).toBe(true)
    expect(registryCovers('Florida')).toBe(true)
  })

  it('stays on for the online/SaaS case regardless of state', () => {
    expect(shouldRunSerp('practice management SaaS', 'NY')).toBe(true)
  })
})

describe('no location collapses to a single query', () => {
  it('gives every metro with a centre a real city list', () => {
    // The regression that produced this test: `expandLocation` fell back to
    // `[location]` for anything not in LOCATION_MAP, so "Med Spas / San Jose"
    // and "Med Spas / Fresno" each ran ONE query, found 32 against a target of
    // 500, and completed looking like exhausted niches.
    for (const metro of METRO_CENTRE_KEYS) {
      expect(expandLocation(metro).length, metro).toBeGreaterThan(1)
    }
  })

  it('never returns one query, even for a place no table knows', () => {
    for (const l of ['Santa Barbara', 'Boise', 'Some Unknown Town', 'Oakland']) {
      expect(expandLocation(l).length, l).toBeGreaterThan(1)
    }
  })

  it('keeps a trailing state code on every generated sub-area', () => {
    const qs = subAreaQueries('Fresno CA')
    expect(qs).toContain('Fresno CA')
    expect(qs).toContain('Downtown Fresno CA')
    for (const q of qs) expect(q, q).toMatch(/ CA$/)
  })

  it('marks curated and generic locations apart', () => {
    expect(hasCuratedCities('Los Angeles')).toBe(true)
    expect(hasCuratedCities('Some Unknown Town')).toBe(false)
  })
})

describe('a city name is not its state', () => {
  it('does not expand Kansas City to the state of Kansas', () => {
    // "kansas city".includes("kansas") was true, so this ran Wichita and
    // Topeka — a different metro, and the wrong state: Kansas City is mostly
    // in Missouri.
    const cities = expandLocation('Kansas City')
    expect(cities.some(c => /Wichita|Topeka/.test(c))).toBe(false)
    expect(cities.some(c => /Overland Park KS/.test(c))).toBe(true)
    expect(cities[0]).toMatch(/Kansas City MO/)
  })

  it('does not expand Indianapolis to the state of Indiana', () => {
    const cities = expandLocation('Indianapolis')
    expect(cities.some(c => /Fort Wayne|Evansville/.test(c))).toBe(false)
    expect(cities.some(c => /Carmel IN/.test(c))).toBe(true)
  })

  it('still resolves a location that genuinely is a state', () => {
    expect(expandLocation('new york state').length).toBeGreaterThan(20)
    expect(expandLocation('California').length).toBeGreaterThan(20)
  })
})

describe('metros that straddle a state line', () => {
  it('scopes to every state its own city list uses', () => {
    // Scoping DC to ['DC'] threw away Bethesda and Arlington — most of the
    // metro — after paying to scrape them.
    for (const [metro, expected] of [
      ['Washington DC', ['DC', 'MD', 'VA']],
      ['Kansas City', ['MO', 'KS']],
      ['Charlotte', ['NC', 'SC']],
      ['Philadelphia', ['PA', 'NJ']],
      ['Portland', ['OR', 'WA']],
    ] as Array<[string, string[]]>) {
      expect(resolveLocationScope(metro).stateCodes.sort(), metro).toEqual(expected.sort())
    }
  })

  it('never lists a city its own scope would reject', () => {
    // The structural check: the two tables must agree, whoever edits them next.
    for (const [metro, cities] of Object.entries(LOCATION_MAP)) {
      const scope = resolveLocationScope(metro)
      if (!scope.stateCodes.length) continue
      for (const city of cities) {
        const m = city.match(/\s([A-Z]{2})$/)
        if (m) expect(scope.stateCodes, `${metro}: ${city}`).toContain(m[1])
      }
    }
  })
})

describe('unlimited target', () => {
  it('reads 0, null and undefined as "no target"', () => {
    expect(isUnlimitedTarget(UNLIMITED_TARGET)).toBe(true)
    expect(isUnlimitedTarget(0)).toBe(true)
    expect(isUnlimitedTarget(null)).toBe(true)
    expect(isUnlimitedTarget(undefined)).toBe(true)
  })

  it('leaves a real target alone', () => {
    for (const n of [1, 10, 500, 10_000]) expect(isUnlimitedTarget(n), String(n)).toBe(false)
  })

  it('does not price an unlimited run as a single business', () => {
    // `Math.max(1, targetCount) * 2MB` read the sentinel as one business and
    // produced a 2 MB budget — which the first page of the first scrape would
    // exhaust, so an unlimited campaign would have stopped immediately.
    expect(defaultBudgetBytes(UNLIMITED_TARGET)).toBe(UNLIMITED_DEFAULT_BUDGET_BYTES)
    expect(defaultBudgetBytes(UNLIMITED_TARGET)).toBeGreaterThan(1e9)
  })

  it('still sizes a normal budget from the target', () => {
    expect(defaultBudgetBytes(1000)).toBe(1000 * BYTES_PER_BUSINESS_BUDGET)
  })
})
