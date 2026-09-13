// Ported from v1 `supabase/functions/_shared/geo.ts`.
// The Deno/Anthropic fallback is dropped — Phase 2 resolves scope statically and
// the model call belongs in the enrich worker, not in a geo helper.

// Resolving "is this business actually in the place the user asked for?"
//
// The old pipeline trusted the search query — it asked Google for "med spa in
// Hicksville" and assumed everything that came back was in New York. Google's
// Text Search happily returns out-of-region matches on thin queries, which is
// how a "Wellness New York" run ended up with Troy MI, East Bay CA, Grand
// Bahama and several Canadian businesses. Gate rule 4 checks the address the
// Place Details endpoint actually returns instead.

export interface LocationScope {
  /** Accepted administrative_area_level_1 short codes, e.g. ['NY']. Empty = any. */
  stateCodes: string[]
  /** Accepted country short codes, e.g. ['US']. Empty = any. */
  countryCodes: string[]
  /** How the scope was determined — logged so a bad scope is debuggable. */
  source: 'static' | 'ai' | 'unscoped'
  /**
   * Metro centre, when the location named one.
   *
   * State is far too coarse a filter for a metro request. A "med spa / Los
   * Angeles" run kept a business in **Stockton** — 340 miles away, and
   * perfectly valid `CA`, so `checkInScope` had nothing to object to. Only two
   * of that run's twelve leads were in a city it had actually searched.
   *
   * Distance is the check that catches this, and it is available: gosom
   * returns lat/lon on every row. A city whitelist would not work — Google
   * reports a Sherman Oaks business as "Los Angeles" about half the time.
   */
  centre?: { lat: number; lon: number }
  /** Miles from `centre` a result may sit. Only meaningful with `centre`. */
  radiusMiles?: number
}

const US_STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
  colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS',
  missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK',
  oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI',
  wyoming: 'WY', 'district of columbia': 'DC', 'washington dc': 'DC',
}

const CA_PROVINCES: Record<string, string> = {
  alberta: 'AB', 'british columbia': 'BC', manitoba: 'MB', 'new brunswick': 'NB',
  'newfoundland and labrador': 'NL', 'nova scotia': 'NS', ontario: 'ON',
  'prince edward island': 'PE', quebec: 'QC', saskatchewan: 'SK',
}

const US_CODES = new Set(Object.values(US_STATES))
const CA_CODES = new Set(Object.values(CA_PROVINCES))

/**
 * Well-known sub-state regions. A user typing "Long Island, NY" or "Hampton
 * Roads" means a specific state even though the phrase names no state.
 */
const REGION_STATE: Record<string, string> = {
  'long island': 'NY', 'hudson valley': 'NY', 'westchester': 'NY',
  'nyc': 'NY', 'new york city': 'NY', 'brooklyn': 'NY', 'queens': 'NY',
  'manhattan': 'NY', 'bronx': 'NY', 'staten island': 'NY', 'upstate new york': 'NY',
  'bay area': 'CA', 'east bay': 'CA', 'south bay': 'CA', 'silicon valley': 'CA',
  'socal': 'CA', 'southern california': 'CA', 'northern california': 'CA',
  'orange county': 'CA', 'inland empire': 'CA', 'san fernando valley': 'CA',
  'hampton roads': 'VA', 'northern virginia': 'VA', 'nova': 'VA',
  'dfw': 'TX', 'dallas fort worth': 'TX', 'rio grande valley': 'TX',
  'south florida': 'FL', 'central florida': 'FL', 'tampa bay': 'FL',
  'treasure coast': 'FL', 'space coast': 'FL', 'panhandle': 'FL',
  'chicagoland': 'IL', 'twin cities': 'MN', 'puget sound': 'WA',
  'front range': 'CO', 'triangle': 'NC', 'research triangle': 'NC',
  'lowcountry': 'SC', 'the berkshires': 'MA', 'cape cod': 'MA',
  'jersey shore': 'NJ', 'main line': 'PA', 'lehigh valley': 'PA',
}

/** Metro names that are unambiguous enough to pin a state. */
const METRO_STATE: Record<string, string> = {
  'san francisco': 'CA', 'los angeles': 'CA', 'san diego': 'CA',
  'sacramento': 'CA', 'san jose': 'CA', chicago: 'IL', houston: 'TX',
  austin: 'TX', 'san antonio': 'TX', dallas: 'TX', phoenix: 'AZ',
  denver: 'CO', seattle: 'WA', miami: 'FL', orlando: 'FL', tampa: 'FL',
  jacksonville: 'FL', atlanta: 'GA', boston: 'MA', 'las vegas': 'NV',
  portland: 'OR', minneapolis: 'MN', nashville: 'TN', memphis: 'TN',
  charlotte: 'NC', raleigh: 'NC', detroit: 'MI', philadelphia: 'PA',
  pittsburgh: 'PA', baltimore: 'MD', richmond: 'VA', 'virginia beach': 'VA',
  'salt lake city': 'UT', 'kansas city': 'MO', 'st louis': 'MO',
  'saint louis': 'MO', cleveland: 'OH', columbus: 'OH', cincinnati: 'OH',
  indianapolis: 'IN', milwaukee: 'WI', 'new orleans': 'LA', albuquerque: 'NM',
  'oklahoma city': 'OK', tulsa: 'OK', omaha: 'NE', boise: 'ID',
  'toronto': 'ON', 'vancouver': 'BC', 'montreal': 'QC', 'calgary': 'AB',
}

/**
 * Metro centroids and how far each one reasonably extends, in miles.
 *
 * The radius is the commute-shed an operator means by the metro's name, not
 * the city limit: someone asking for "Los Angeles" wants Long Beach and
 * Pasadena, and does not want Bakersfield. Erring wide is deliberate — this
 * filter exists to catch results that are in the wrong *region*, and a
 * borderline suburb costs one lead while an over-tight radius costs a run.
 */
const METRO_CENTRE: Record<string, { lat: number; lon: number; miles: number }> = {
  'los angeles':    { lat: 34.052, lon: -118.244, miles: 55 },
  'orange county':  { lat: 33.717, lon: -117.831, miles: 35 },
  'san francisco':  { lat: 37.775, lon: -122.419, miles: 60 },
  'bay area':       { lat: 37.775, lon: -122.419, miles: 60 },
  'san diego':      { lat: 32.716, lon: -117.161, miles: 45 },
  'sacramento':     { lat: 38.582, lon: -121.494, miles: 45 },
  'new york city':  { lat: 40.713, lon:  -74.006, miles: 30 },
  'nyc':            { lat: 40.713, lon:  -74.006, miles: 30 },
  'long island':    { lat: 40.789, lon:  -73.135, miles: 80 },
  'nassau county':  { lat: 40.740, lon:  -73.590, miles: 25 },
  'suffolk county': { lat: 40.870, lon:  -72.900, miles: 60 },
  'westchester':    { lat: 41.033, lon:  -73.765, miles: 25 },
  'hudson valley':  { lat: 41.700, lon:  -73.930, miles: 55 },
  'chicago':        { lat: 41.878, lon:  -87.630, miles: 50 },
  'houston':        { lat: 29.760, lon:  -95.370, miles: 50 },
  'dallas':         { lat: 32.777, lon:  -96.797, miles: 55 },
  'austin':         { lat: 30.267, lon:  -97.743, miles: 40 },
  'san antonio':    { lat: 29.424, lon:  -98.494, miles: 40 },
  'phoenix':        { lat: 33.448, lon: -112.074, miles: 50 },
  'denver':         { lat: 39.739, lon: -104.990, miles: 45 },
  'seattle':        { lat: 47.606, lon: -122.332, miles: 45 },
  'portland':       { lat: 45.515, lon: -122.678, miles: 35 },
  'miami':          { lat: 25.762, lon:  -80.192, miles: 55 },
  'tampa':          { lat: 27.951, lon:  -82.457, miles: 45 },
  'orlando':        { lat: 28.538, lon:  -81.379, miles: 40 },
  'atlanta':        { lat: 33.749, lon:  -84.388, miles: 45 },
  'boston':         { lat: 42.360, lon:  -71.059, miles: 40 },
  'philadelphia':   { lat: 39.953, lon:  -75.165, miles: 40 },
  'las vegas':      { lat: 36.170, lon: -115.140, miles: 30 },
  'minneapolis':    { lat: 44.978, lon:  -93.265, miles: 40 },
  'detroit':        { lat: 42.331, lon:  -83.046, miles: 45 },
  'charlotte':      { lat: 35.227, lon:  -80.843, miles: 40 },
  'raleigh':        { lat: 35.780, lon:  -78.639, miles: 40 },
  'nashville':      { lat: 36.163, lon:  -86.781, miles: 45 },
  'baltimore':      { lat: 39.290, lon:  -76.612, miles: 35 },
  'washington dc':  { lat: 38.907, lon:  -77.037, miles: 35 },
  'hampton roads':  { lat: 36.851, lon:  -76.286, miles: 40 },
  'san jose':       { lat: 37.339, lon: -121.895, miles: 30 },
  'inland empire':  { lat: 34.000, lon: -117.400, miles: 50 },
  'fresno':         { lat: 36.738, lon: -119.787, miles: 45 },
  'bakersfield':    { lat: 35.373, lon: -119.019, miles: 45 },
  'kansas city':    { lat: 39.100, lon:  -94.579, miles: 35 },
  'indianapolis':   { lat: 39.768, lon:  -86.158, miles: 35 },
  'columbus':       { lat: 39.961, lon:  -82.999, miles: 35 },
  'milwaukee':      { lat: 43.039, lon:  -87.906, miles: 30 },
  'salt lake city': { lat: 40.761, lon: -111.891, miles: 45 },
  'omaha':          { lat: 41.257, lon:  -95.934, miles: 30 },
  'northern virginia': { lat: 38.880, lon: -77.180, miles: 35 },
}

/**
 * Metros that straddle a state line.
 *
 * `scopeFromStatic` resolves a metro to the one state its *name* implies, and
 * `checkInScope` then rejects everything else. That is wrong for any metro
 * whose commute-shed crosses a border, and it silently threw away real leads:
 * a Washington DC run scoped to `DC` alone would drop every result in Bethesda
 * and Arlington, a Kansas City run scoped to `MO` drops all of Johnson County
 * — which is where most of the metro's businesses are — and a Charlotte run
 * scoped to `NC` drops Fort Mill and Rock Hill.
 *
 * The radius check is what actually bounds these runs geographically; the
 * state list only has to be wide enough not to fight it.
 */
const METRO_STATES: Record<string, string[]> = {
  'washington dc': ['DC', 'MD', 'VA'],
  'kansas city':   ['MO', 'KS'],
  'charlotte':     ['NC', 'SC'],
  'philadelphia':  ['PA', 'NJ'],
  'portland':      ['OR', 'WA'],
  'omaha':         ['NE', 'IA'],
  'chicago':       ['IL', 'IN'],
  'new york city': ['NY', 'NJ'],
  'nyc':           ['NY', 'NJ'],
  'memphis':       ['TN', 'MS', 'AR'],
  'cincinnati':    ['OH', 'KY'],
  'st louis':      ['MO', 'IL'],
  'boston':        ['MA', 'NH'],
}

/** Great-circle distance in miles. */
export function haversineMiles(
  aLat: number, aLon: number, bLat: number, bLon: number,
): number {
  const R = 3958.8
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(bLat - aLat)
  const dLon = toRad(bLon - aLon)
  const lat1 = toRad(aLat)
  const lat2 = toRad(bLat)
  const h = Math.sin(dLat / 2) ** 2
          + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * The metro a location names, if any.
 *
 * Run against the whole normalised string rather than only an exact match, so
 * "Los Angeles, CA" and "med spas in Los Angeles" both resolve. Keys are
 * checked longest-first: "orange county" must win over nothing, and
 * "washington dc" must not be beaten by a shorter key that happens to be a
 * substring of it.
 */
function metroCentreFor(norm: string): { lat: number; lon: number; miles: number } | undefined {
  const keys = Object.keys(METRO_CENTRE).sort((a, b) => b.length - a.length)
  for (const key of keys) {
    if (norm === key || norm.startsWith(`${key} `) || norm.endsWith(` ${key}`)
        || norm.includes(` ${key} `)) {
      return METRO_CENTRE[key]
    }
  }
  return undefined
}

function normalise(s: string): string {
  return s.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Best-effort static resolution. Returns null when nothing matches so the
 * caller can fall back to the model.
 */
function scopeFromStatic(location: string): LocationScope | null {
  const norm = norm_(location)

  // Trailing state code: "Long Island, NY" / "Austin TX"
  const codeMatch = norm.match(/(?:^|\s)([a-z]{2})$/)
  if (codeMatch) {
    const code = codeMatch[1].toUpperCase()
    if (US_CODES.has(code)) return { stateCodes: [code], countryCodes: ['US'], source: 'static' }
    if (CA_CODES.has(code)) return { stateCodes: [code], countryCodes: ['CA'], source: 'static' }
  }

  // Full state / province name anywhere in the string.
  for (const [name, code] of Object.entries(US_STATES)) {
    if (norm === name || norm.endsWith(` ${name}`) || norm.startsWith(`${name} `) || norm.includes(` ${name} `)) {
      return { stateCodes: [code], countryCodes: ['US'], source: 'static' }
    }
  }
  for (const [name, code] of Object.entries(CA_PROVINCES)) {
    if (norm === name || norm.endsWith(` ${name}`) || norm.includes(` ${name} `)) {
      return { stateCodes: [code], countryCodes: ['CA'], source: 'static' }
    }
  }

  for (const [region, code] of Object.entries(REGION_STATE)) {
    if (norm.includes(region)) {
      return {
        stateCodes: [code],
        countryCodes: [CA_CODES.has(code) ? 'CA' : 'US'],
        source: 'static',
      }
    }
  }

  for (const [metro, code] of Object.entries(METRO_STATE)) {
    if (norm === metro || norm.startsWith(`${metro} `) || norm.includes(` ${metro} `)) {
      return {
        stateCodes: [code],
        countryCodes: [CA_CODES.has(code) ? 'CA' : 'US'],
        source: 'static',
      }
    }
  }

  if (/\b(usa|united states|u s a|nationwide|america)\b/.test(norm)) {
    return { stateCodes: [], countryCodes: ['US'], source: 'static' }
  }
  if (/\bcanada\b/.test(norm)) {
    return { stateCodes: [], countryCodes: ['CA'], source: 'static' }
  }

  return null
}

// Named separately so the regex-heavy normalisation is easy to unit-check.
function norm_(s: string): string { return normalise(s) }

/**
 * Resolve the requested location to the set of states/countries a result is
 * allowed to sit in. Falls back to Claude for phrasings the static tables miss,
 * and finally to an unscoped result (which disables gate rule 4 rather than
 * rejecting everything — a scope we cannot determine must not silently empty
 * the export).
 */
/**
 * Resolve the requested location to the set of states/countries a result may
 * sit in. Static only: v1 fell back to a Haiku call here, but a geo helper that
 * can make a network request is a geo helper that can fail mid-gate. An
 * unresolvable location yields `unscoped`, which disables the filter rather
 * than silently emptying the export.
 */
export function resolveLocationScope(location: string): LocationScope {
  const scope = scopeFromStatic(location)
    ?? { stateCodes: [], countryCodes: [], source: 'unscoped' as const }

  // Attached after the fact rather than inside `scopeFromStatic`, because the
  // trailing-state-code branch returns before the metro tables are ever
  // consulted — "Los Angeles, CA" resolved to the whole of California, which is
  // exactly the scope that let Stockton through.
  const norm = normalise(location)
  const centre = metroCentreFor(norm)

  // Widen the state list before anything else: a cross-border metro needs it
  // whether or not a centre was found.
  const multi = metroStatesFor(norm)
  const stateCodes = multi ?? scope.stateCodes

  if (!centre) {
    return multi ? { ...scope, stateCodes, source: 'static' as const } : scope
  }

  return {
    ...scope,
    stateCodes,
    // A metro pins its state even when the phrasing did not.
    source: scope.source === 'unscoped' ? 'static' : scope.source,
    centre: { lat: centre.lat, lon: centre.lon },
    radiusMiles: centre.miles,
  }
}

/** The state list for a cross-border metro, longest key first. */
function metroStatesFor(norm: string): string[] | undefined {
  const keys = Object.keys(METRO_STATES).sort((a, b) => b.length - a.length)
  for (const key of keys) {
    if (norm === key || norm.startsWith(`${key} `) || norm.endsWith(` ${key}`)
        || norm.includes(` ${key} `)) {
      return METRO_STATES[key]
    }
  }
  return undefined
}

export interface AddressFacts {
  state: string
  country: string
  formattedAddress: string
  /** From the Maps row. Absent on sources that do not publish coordinates. */
  latitude?: number | null
  longitude?: number | null
}

interface AddressComponent {
  long_name?: string
  short_name?: string
  types?: string[]
}

/** Pull the state/country codes out of a Place Details address_components array. */
export function extractAddressFacts(
  components: AddressComponent[] | undefined,
  formattedAddress: string,
): AddressFacts {
  let state = ''
  let country = ''
  for (const c of components ?? []) {
    const types = c.types ?? []
    if (types.includes('administrative_area_level_1')) state = (c.short_name ?? '').toUpperCase()
    if (types.includes('country')) country = (c.short_name ?? '').toUpperCase()
  }
  return { state, country, formattedAddress: formattedAddress ?? '' }
}

/** Gate rule 4. Returns null when in scope, or a reject reason when not. */
export function checkInScope(facts: AddressFacts, scope: LocationScope): string | null {
  if (scope.source === 'unscoped') return null

  if (scope.countryCodes.length) {
    if (!facts.country) return 'no_country_on_place'
    if (!scope.countryCodes.includes(facts.country)) {
      return `country_mismatch:${facts.country}`
    }
  }
  if (scope.stateCodes.length) {
    if (!facts.state) return 'no_state_on_place'
    if (!scope.stateCodes.includes(facts.state)) {
      return `state_mismatch:${facts.state}`
    }
  }

  // Metro radius. Deliberately last: a row that already failed on state should
  // report that, which is the more actionable reason.
  //
  // A row with no coordinates is **not** rejected here. Every filter in this
  // file fails open on missing data — the alternative is that one source
  // without lat/lon silently empties an export — and the state check above has
  // already done the coarse work.
  if (scope.centre && scope.radiusMiles) {
    const { latitude: lat, longitude: lon } = facts
    if (typeof lat === 'number' && typeof lon === 'number'
        && Number.isFinite(lat) && Number.isFinite(lon)) {
      const miles = haversineMiles(scope.centre.lat, scope.centre.lon, lat, lon)
      if (miles > scope.radiusMiles) {
        return `outside_metro:${Math.round(miles)}mi`
      }
    }
  }
  return null
}

/**
 * Country-code TLDs that contradict the requested country. A US campaign
 * turning up .co.uk / .ca / .au domains was one of the reported symptoms, and
 * it usually means Google matched a same-named business abroad.
 */
const CC_TLD_COUNTRY: Record<string, string> = {
  uk: 'GB', gb: 'GB', ca: 'CA', au: 'AU', nz: 'NZ', ie: 'IE', in: 'IN',
  de: 'DE', fr: 'FR', es: 'ES', it: 'IT', nl: 'NL', se: 'SE', no: 'NO',
  dk: 'DK', fi: 'FI', pl: 'PL', pt: 'PT', br: 'BR', mx: 'MX', za: 'ZA',
  ph: 'PH', sg: 'SG', my: 'MY', ae: 'AE', ch: 'CH', at: 'AT', be: 'BE',
  bs: 'BS', jm: 'JM', bb: 'BB', tt: 'TT',
}

/** Returns a reject reason when a domain's ccTLD contradicts the scope. */
export function checkDomainCountry(domain: string, scope: LocationScope): string | null {
  if (!domain || !scope.countryCodes.length) return null
  const tld = domain.split('.').pop()?.toLowerCase() ?? ''
  const implied = CC_TLD_COUNTRY[tld]
  if (implied && !scope.countryCodes.includes(implied)) {
    return `domain_cctld_mismatch:.${tld}`
  }
  return null
}
