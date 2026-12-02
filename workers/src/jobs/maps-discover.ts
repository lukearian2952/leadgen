// maps:discover — turn a niche + location into filtered `leads` rows.
//
// Replaces v1's step1. Two filters still apply, for the same reasons:
//   * geo — Google returns out-of-region matches on thin queries ("Wellness New
//     York" produced Troy MI and Grand Bahama in v1)
//   * category — free-text matching pulls in gyms and nail bars for "med spa"
//
// Drop counts per reason go to job_runs so a thin campaign is diagnosable
// rather than mysterious.

import type { Task } from 'graphile-worker'
import { wrapTask, jobKey, type JobContext } from './wrap.js'
import type { TaskDeps } from './index.js'
import { type MapsBusiness } from '../sources/maps.js'
import { PlacesSource } from '../sources/places.js'
import { resolveLocationScope, checkInScope } from '../lib/geo.js'
import { resolveNicheFilter, checkNicheTypes, nicheQueryVariants } from '../lib/niche-types.js'
import { extractDomain, isJunkDomain } from '../lib/identity.js'
import { normaliseName } from '../lib/normalise.js'
import { expandLocationSmart, hasCuratedCities, LLM_CITY_COUNT } from '../lib/locations.js'
import { isUnlimitedTarget } from '../lib/targets.js'
import { recordSourceCost } from './crawl-site.js'
import { SUPPORTED_STATES } from '../sources/registry/index.js'
import { PgAlertSink, ALERT_NO_REGISTRY_COVERAGE } from '../verify/alerts.js'
import { httpFetch } from '../net.js'
import type { Logger } from '../logger.js'

interface Payload {
  campaignId: string
  niche: string
  location: string
  targetCount: number
  /**
   * Adopt a scraper job that has already run instead of starting a new one.
   *
   * gosom keeps completed jobs and their CSVs. When our wait expires the job
   * fails, but the scrape underneath usually finishes moments later — the wrap
   * run timed out at 20 minutes and its job was `ok` with 182 rows shortly
   * after. Re-scraping to recover that is 20 more minutes of proxy traffic for
   * data already sitting on disk.
   */
  existingJobId?: string
  /**
   * Which slice of the expanded city list this job covers.
   *
   * A 1,000-business national run needs ~400 queries, and gosom falls over
   * past a few dozen at once — 48 concurrent queries produced 71 `target
   * closed` and 8 rows. So discovery is batched: each job takes
   * `MAPS_MAX_QUERIES` worth of cities and, when it finishes under target,
   * enqueues the next batch. Sequential by construction, because two
   * concurrent batches would recreate the overload this exists to avoid.
   */
  batchIndex?: number
  [key: string]: unknown
}

// Moved to lib/normalise.ts in Phase 3 so registry matching uses the identical
// function — two near-identical normalisers would quietly depress every trigram
// similarity score. Re-exported here for existing importers.
export { normaliseName } from '../lib/normalise.js'

export function makeMapsDiscoverTask(deps: TaskDeps): Task {
  const { config, db } = deps

  return wrapTask<Payload>({ stage: 'maps:discover', db }, async (payload, ctx) => {
    const { campaignId, niche, location, targetCount, existingJobId } = payload
    const source = new PlacesSource(config.googlePlacesApiKey, ctx.logger)
    if (!source.configured) {
      throw new Error(
        'GOOGLE_PLACES_API_KEY is not set. Discovery now runs on the official ' +
        'Places API and cannot fall back to the scraper.')
    }

    const scope = resolveLocationScope(location)
    const nicheFilter = resolveNicheFilter(niche)

    // A state or province expands to its ten most populous cities, each queried
    // separately. One "med spa in California" query returns twenty results for
    // the whole state; ten city queries return up to sixty each, and the
    // pagination below tells us when a city is genuinely exhausted.
    const expanded = await expandLocationSmart(location, config.anthropicApiKey, LLM_CITY_COUNT)
    const cities = expanded.cities

    // A location with no curated city list runs on generic sub-areas. That is
    // far better than the single query it used to get, and still worth saying
    // out loud: it is the difference between a metro someone has mapped and one
    // nobody has, and it shows up later as a thin run with no obvious cause.
    if (expanded.source === 'fallback') {
      ctx.logger.warn('no curated city list and no model answer — using generic sub-areas', {
        location, queries: cities.length,
      })
    } else if (expanded.source === 'llm') {
      ctx.logger.info('expanded location with the model', { location, cities })
    }

    ctx.logger.info('maps discovery starting', {
      cities: cities.length, expansion: expanded.source,
      curated: hasCuratedCities(location), targetCount,
      scope: `${scope.stateCodes.join('/') || 'any'} in ${scope.countryCodes.join('/') || 'any'} (${scope.source})`,
      nicheFilter: nicheFilter.active ? nicheFilter.matchedKeyword : 'disabled',
    })

    // ── say so when nothing can name these owners ────────────────────────────
    //
    // Raised before the scrape rather than after it, so the operator learns the
    // ceiling while the run is still cheap to cancel. Only for a single-state
    // scope: a national run spans covered and uncovered states both, and
    // flagging it would be noise.
    //
    // Reads `payload.batchIndex` rather than the `batchIndex` const below,
    // which is not declared until the query set — and this belongs before the
    // scrape, not after it.
    if ((payload.batchIndex ?? 0) === 0 && scope.stateCodes.length
        && !scope.stateCodes.some(st => (SUPPORTED_STATES as readonly string[]).includes(st))) {
      await new PgAlertSink(db, ctx.logger).raise({
        kind: ALERT_NO_REGISTRY_COVERAGE,
        severity: 'warning',
        campaignId,
        message:
          `No business registry is available for ${scope.stateCodes.join('/')}. ` +
          `Owner names for this run can only come from each business's own ` +
          `website, so expect a materially lower share of leads to be named ` +
          `than in NY, FL, CO, OR or CT.`,
        detail: {
          requested: location,
          states: scope.stateCodes,
          supported: [...SUPPORTED_STATES],
          named_rate_covered_states: { FL: 0.66, NY: 0.48, CO: 0.45 },
          named_rate_uncovered_states: { CA: 0.15, IL: 0.14, NC: 0.10 },
        },
      })
    }

    // No proxy, no exit-IP check. The Places API is keyed rather than
    // localised by exit IP, so the whole residential path — proxy rotation, the
    // byte meter, the Córdoba exit that quietly returned the wrong country —
    // does not apply to discovery any more. `proxy-meter` still fronts the
    // crawl and SERP stages, which do still scrape.

    // ── query set ─────────────────────────────────────────────────────────────
    //
    // cities x phrasings, capped. The cap is not cosmetic: the 48-query
    // statewide "vehicle wrap shop / New York" run came back with 8 rows total
    // while a 2-query probe of the same niche in the same cities returned 9 at
    // the same moment — gosom logged 71 `target closed`, 49 `unexpected page
    // type` and a run of 403/502s, i.e. it fell over under the load rather than
    // finding nothing. Fewer, denser queries beat more, thinner ones.
    const variants = nicheQueryVariants(niche)
    const perBatch = Math.max(1, Math.floor(maxQueries() / variants.length))
    const batchIndex = payload.batchIndex ?? 0

    // Cities already scraped for this campaign are never scraped again — not on
    // a retry, not on a resumed run. Every retry before this change re-bought
    // rows already in the database at full residential price.
    const { rows: doneRows } = await db.query<{ city: string }>(
      `select city from discovery_city_runs
        where campaign_id = $1 and status = 'ok'`, [campaignId])
    // Compared on the city name alone, not the label. Labels gained a state
    // code ("Compton" → "Compton CA"), and a campaign paused before that change
    // would otherwise fail to recognise its own completed cities and re-buy
    // every one of them at full residential price.
    const alreadyDone = new Set(doneRows.map(r => cityLabelName(r.city)))

    const slice = cities.slice(batchIndex * perBatch, (batchIndex + 1) * perBatch)
    const batchCities = slice.filter(c => !alreadyDone.has(cityLabelName(c)))
    const moreBatches = (batchIndex + 1) * perBatch < cities.length

    if (slice.length !== batchCities.length) {
      ctx.logger.info('skipping cities already scraped for this campaign', {
        batchIndex, skipped: slice.length - batchCities.length, remaining: batchCities.length,
      })
    }

    if (!batchCities.length) {
      // Every city in this slice was already done. That is not the end of
      // discovery — the next slice may be untouched — so advance rather than
      // finishing, or a resumed run would stop at its first cached batch.
      if (moreBatches) {
        await ctx.helpers.addJob('maps:discover',
          { ...payload, batchIndex: batchIndex + 1 },
          { jobKey: jobKey(`maps:discover:${batchIndex + 1}`, campaignId), maxAttempts: 2 })
        ctx.cost.detail = { batchIndex, allCached: true, advancedTo: batchIndex + 1 }
        ctx.logger.info('batch fully cached — advancing', { batchIndex })
        return
      }
      ctx.logger.info('no cities left — discovery finished', { batchIndex })
      ctx.cost.detail = { batchIndex, exhausted: true }
      await finishDiscovery(ctx, db, campaignId)
      return
    }

    const queries: string[] = []
    for (const city of batchCities) {
      for (const variant of variants) queries.push(`${variant} in ${city}`)
    }

    // What this batch is still allowed to find.
    //
    // `targetCount` used to be applied per batch — `kept.length >= targetCount`
    // against this batch's own tally — so a 500-lead run could keep 500 in
    // batch 0 and another 500 in batch 1. Counting what the campaign already
    // holds makes the target mean what it says, and gives the depth heuristic
    // below something real to size itself against.
    const { rows: [held] } = await db.query<{ n: string }>(
      `select count(*)::text n from leads where campaign_id = $1`, [campaignId])
    const alreadyHeld = Number(held?.n ?? 0)
    const unlimited = isUnlimitedTarget(targetCount)
    // Infinity, not a big number: it flows through the `kept.length >= remaining`
    // break below and makes it dead code without a second branch there.
    const remaining = unlimited ? Infinity : Math.max(0, targetCount - alreadyHeld)
    // An unlimited run has no per-city share to compute, so depth falls back to
    // its default rather than being driven by a target that does not exist.
    const perCityTarget = unlimited
      ? undefined
      : Math.ceil(remaining / Math.max(1, batchCities.length))
    // ── the scrape ────────────────────────────────────────────────────────────
    //
    // One query per city per phrasing, each paginated to exhaustion. The
    // pagination contract is the reason this replaced the scraper: a city that
    // stops returning `next_page_token` is a city we have actually finished,
    // and a city that keeps returning one is a city worth a narrower query.
    // The scraper could report neither, so a thin result and a blocked one
    // looked identical.
    const raw: MapsBusiness[] = []
    let textSearchCalls = 0
    let detailCalls = 0
    let placesCostCents = 0
    let truncatedCities = 0
    let queryErrors = 0

    for (const query of queries) {
      if (raw.length >= remaining) break
      try {
        const outcome = await source.search(query, {
          max: unlimited ? undefined : Math.max(0, remaining - raw.length),
        })
        raw.push(...outcome.businesses)
        textSearchCalls += outcome.textSearchCalls
        detailCalls += outcome.detailCalls
        placesCostCents += outcome.costCents
        if (outcome.truncated) truncatedCities++

        ctx.logger.info('city done', {
          query, found: outcome.businesses.length, pages: outcome.pages,
          // The operator's signal that this city has more to give than one
          // query can reach.
          moreAvailable: outcome.truncated, status: outcome.status,
        })
      } catch (err) {
        // One bad city must not lose the batch. A key or billing problem will
        // fail every city and surface as a job error below; a single
        // INVALID_REQUEST is just that city.
        queryErrors++
        ctx.logger.warn('city query failed', { query, err: (err as Error).message })
      }
    }

    if (queryErrors === queries.length && queries.length > 0) {
      throw new Error(
        `every Places query failed (${queryErrors}/${queries.length}) — check ` +
        `GOOGLE_PLACES_API_KEY, that Places API (New) is enabled on its project, ` +
        `its IP and API restrictions, and the project's billing`)
    }

    // No proxy bytes and no model tokens: the official API is a plain keyed
    // request, which is most of why it replaced the residential scrape.
    await recordSourceCost(db, campaignId, 'google_places', 'maps',
      textSearchCalls + detailCalls, {}, 0, 0, placesCostCents)

    ctx.logger.info('places discovery complete', {
      returned: raw.length, queries: queries.length, queryErrors,
      textSearchCalls, detailCalls, costCents: Math.round(placesCostCents),
      citiesWithMoreAvailable: truncatedCities,
    })

    // ── filter ────────────────────────────────────────────────────────────────
    const drops: Record<string, number> = {}
    const drop = (reason: string) => {
      const family = reason.split(':')[0]
      drops[family] = (drops[family] ?? 0) + 1
    }

    // Batches overlap: neighbouring cities return the same businesses, and
    // without this the second batch re-inserts them as fresh leads and pays to
    // crawl and verify each one again.
    const { rows: existingRows } = await db.query<{ place_id: string }>(
      `select place_id from leads where campaign_id = $1 and place_id <> ''`, [campaignId])
    const seenPlace = new Set<string>(existingRows.map(r => r.place_id))
    const seenKey = new Set<string>()
    const kept: MapsBusiness[] = []

    for (const b of raw) {
      if (kept.length >= remaining) break

      const dedupeKey = b.placeId || `${normaliseName(b.name)}|${b.phone}`
      if (!dedupeKey.trim()) { drop('no_identity'); continue }
      if (seenPlace.has(dedupeKey) || seenKey.has(dedupeKey)) { drop('duplicate'); continue }
      seenPlace.add(dedupeKey); seenKey.add(dedupeKey)

      const scopeReason = checkInScope({
        state: b.state, country: b.country, formattedAddress: b.address,
        // Without these the metro radius cannot be applied and a business 340
        // miles outside the requested metro passes on its state alone.
        latitude: b.latitude, longitude: b.longitude,
      }, scope)
      if (scopeReason) { drop(scopeReason); continue }

      // The Places API returns the real `types` array, so the filter runs on the
      // vocabulary it was written against. The scraper gave one free-text
      // category, which forced a keyword fallback that let gyms and nail bars
      // through on a substring match; that fallback is kept only for a row that
      // somehow arrives without types.
      const types = b.placeTypes?.length ? b.placeTypes : [b.category]
      const typeReason = checkNicheTypes(types, nicheFilter)
      if (typeReason && nicheFilter.active) {
        if (b.placeTypes?.length) { drop(typeReason); continue }
        const catText = b.category.toLowerCase()
        const keywordHit = [...nicheFilter.allowed].some(t => catText.includes(t.replace(/_/g, ' ')))
          || catText.includes(nicheFilter.matchedKeyword)
          || nicheFilter.hints.some(h => catText.includes(h))
        if (!keywordHit) { drop(typeReason); continue }
      }

      kept.push(b)
    }

    // ── persist ───────────────────────────────────────────────────────────────
    let inserted = 0
    for (const b of kept) {
      const domain = b.website ? extractDomain(b.website) : ''
      const usableDomain = domain && !isJunkDomain(domain) ? domain : ''

      const { rows } = await db.query<{ id: string }>(
        `insert into businesses
           (domain, name, name_norm, phone, website, street, city, state, postal_code,
            country, category, place_id, latitude, longitude, rating, review_count,
            sources, evidence, last_seen_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                 array['google_maps'], $17, now())
         on conflict (domain) where domain is not null and domain <> ''
         do update set last_seen_at = now(),
                       review_count = excluded.review_count,
                       rating = excluded.rating
         returning id`,
        [usableDomain || null, b.name, normaliseName(b.name), b.phone, b.website,
         b.street, b.city, b.state, b.postalCode, b.country, b.category, b.placeId,
         b.latitude, b.longitude, b.rating, b.reviewCount,
         JSON.stringify({ maps_link: b.link, address: b.address })],
      ).catch(async () => {
        // No domain, so `businesses_domain_uniq` does not apply — but
        // `businesses_name_phone_uniq` does, and a plain insert here aborted the
        // whole discovery batch the first time two domain-less businesses shared
        // a name and phone. That is not rare: chains list the same head-office
        // number against several branches.
        //
        // The ON CONFLICT predicate has to repeat the partial index's WHERE
        // clause exactly, or Postgres cannot match it to the index.
        const conflict = await db.query<{ id: string }>(
          `insert into businesses
             (domain, name, name_norm, phone, website, street, city, state, postal_code,
              country, category, place_id, latitude, longitude, rating, review_count,
              sources, evidence)
           values (null,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
                   array['google_maps'], $16)
           on conflict (name_norm, phone)
             where (domain is null or domain = '') and phone <> ''
             do update set last_seen_at = now()
           returning id`,
          [b.name, normaliseName(b.name), b.phone, b.website, b.street, b.city, b.state,
           b.postalCode, b.country, b.category, b.placeId, b.latitude, b.longitude,
           b.rating, b.reviewCount, JSON.stringify({ maps_link: b.link })],
        ).catch(() => ({ rows: [] as Array<{ id: string }> }))

        // No phone either: no unique index covers this row, so a plain insert
        // is safe and a duplicate is acceptable — there is nothing to key on.
        if (conflict.rows.length) return conflict
        return db.query<{ id: string }>(
          `insert into businesses
             (domain, name, name_norm, phone, website, street, city, state, postal_code,
              country, category, place_id, latitude, longitude, rating, review_count,
              sources, evidence)
           values (null,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
                   array['google_maps'], $16)
           returning id`,
          [b.name, normaliseName(b.name), b.phone, b.website, b.street, b.city, b.state,
           b.postalCode, b.country, b.category, b.placeId, b.latitude, b.longitude,
           b.rating, b.reviewCount, JSON.stringify({ maps_link: b.link })],
        )
      })

      const businessId = rows[0]?.id ?? null

      const { rows: leadRows } = await db.query<{ id: string }>(
        `insert into leads
           (campaign_id, business_id, business_name, phone, website, place_id, city, state,
            country, formatted_address, category, email, sources, evidence)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,array['google_maps'],$13)
         returning id`,
        [campaignId, businessId, b.name, b.phone, b.website, b.placeId, b.city, b.state,
         b.country, b.address, b.category,
         b.emails[0] ?? '',
         JSON.stringify({
           maps_link: b.link,
           place_types: b.placeTypes ?? [],
           maps_emails: b.emails,
           maps_owner: b.owner || undefined,
           category: b.category,
           review_count: b.reviewCount,
         })],
      )
      inserted++

      // Chain: one crawl job per lead that has a usable website.
      if (usableDomain) {
        await ctx.helpers.addJob('crawl:site',
          { campaignId, leadId: leadRows[0].id, website: b.website, domain: usableDomain,
            businessName: b.name },
          { jobKey: jobKey('crawl:site', campaignId, leadRows[0].id), maxAttempts: 3 })
      } else {
        await db.query(
          `update leads set crawl_done = true, enrich_done = true,
                            tier = 'Ass', reject_reason = $2 where id = $1`,
          [leadRows[0].id, b.website ? 'junk_domain' : 'no_website'])
      }
    }

    const dropped = Object.values(drops).reduce((a, b) => a + b, 0)

    // ── per-city bookkeeping ──────────────────────────────────────────────────
    //
    // Restored unchanged from the scraper path, and it matters more now, not
    // less: `discovery_city_runs` is what stops a resumed campaign re-buying
    // cities it has already paid Google for. A batch total cannot say which
    // city produced nothing, and the run that motivated this had searched
    // Compton, Inglewood and eight more and produced results in none of them.
    const byCity = attributeToCities(raw, kept, batchCities)
    for (const city of batchCities) {
      const tally = byCity.get(city) ?? { returned: 0, kept: 0 }
      await db.query(
        `insert into discovery_city_runs
           (campaign_id, city, queries, status, rows_returned, kept, batch_index)
         values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (campaign_id, city) do update
           set status = excluded.status, rows_returned = excluded.rows_returned,
               kept = excluded.kept, ran_at = now()`,
        [campaignId, city, variants.map(v => `${v} in ${city}`),
         tally.returned ? 'ok' : 'empty', tally.returned, tally.kept, batchIndex])
    }
    const unattributed = raw.length - [...byCity.values()].reduce((a, t) => a + t.returned, 0)

    // Discovery's spend is per-request now rather than per-byte, and it was
    // already recorded against `google_places` above. The residential budget
    // that used to bound an unlimited run no longer applies to this stage.
    const overBudget = false

    // Campaign totals, not batch totals — step1_done accumulates across batches.
    const { rows: [totals] } = await db.query<{ total: string }>(
      `select count(*)::text total from leads where campaign_id = $1`, [campaignId])
    const campaignTotal = Number(totals?.total ?? 0)

    ctx.cost.detail = {
      batchIndex, cities: batchCities.length, queries: queries.length,
      returned: raw.length, kept: inserted, dropped, drops,
      campaignTotal,
      textSearchCalls, detailCalls, placesCostCents: Math.round(placesCostCents),
      // Cities where Google still had more than Text Search would hand over.
      // The signal to run a narrower niche phrasing rather than assume the city
      // is exhausted.
      citiesWithMoreAvailable: truncatedCities,
      queryErrors,
      // Rows whose city is not one this batch searched. A high share means the
      // scraper is not honouring the query's location — the LA run put 10 of
      // its 12 leads in cities it had never asked about — and that is invisible
      // in the totals, which look like an ordinary thin scrape.
      unattributed,
      unlimited,
      remaining: unlimited ? null : remaining,
      perCityTarget: perCityTarget ?? null,
      overBudget,
      cents_per_business: inserted ? Number((placesCostCents / inserted).toFixed(2)) : null,
    }
    ctx.logger.info('maps discovery batch complete', ctx.cost.detail)

    await db.query(
      `update campaigns
          set step1_done = $2,
              stat_dropped_step1 = coalesce(stat_dropped_step1,0) + $3,
              current_step = 2
        where id = $1`,
      [campaignId, campaignTotal, dropped])

    // ── next batch, or finish ────────────────────────────────────────────────
    //
    // Sequential: the next batch is only queued once this one is written. Two
    // concurrent 36-query scrapes would recreate exactly the overload the batch
    // size exists to avoid.
    const wantsMore = unlimited ? !overBudget : campaignTotal < targetCount
    if (moreBatches && wantsMore) {
      await ctx.helpers.addJob('maps:discover',
        { ...payload, batchIndex: batchIndex + 1 },
        { jobKey: jobKey(`maps:discover:${batchIndex + 1}`, campaignId), maxAttempts: 2 })
      ctx.logger.info('queued next discovery batch', {
        next: batchIndex + 1, campaignTotal, targetCount: unlimited ? 'unlimited' : targetCount,
      })
    } else {
      ctx.logger.info('discovery finished', {
        reason: !moreBatches ? 'cities exhausted'
          : overBudget ? 'residential budget spent'
          : 'target reached',
        campaignTotal, targetCount: unlimited ? 'unlimited' : targetCount,
      })
    }

    await finishDiscovery(ctx, db, campaignId)
  })
}

/**
 * Seed the reconcile loop.
 *
 * Called from every exit path, including the empty-batch one — a campaign whose
 * discovery produced nothing still has to reach a terminal state rather than
 * sit in `running` forever, which is the v1 failure this whole architecture
 * exists to avoid.
 */
async function finishDiscovery(
  ctx: JobContext, db: TaskDeps['db'], campaignId: string,
): Promise<void> {
  await ctx.helpers.addJob('campaign:reconcile', { campaignId },
    { jobKey: jobKey('campaign:reconcile', campaignId), runAt: new Date(Date.now() + 60_000) })
}

/**
 * The city part of a query label — "Santa Monica CA" → "santa monica".
 *
 * Labels carry a state code so the query is unambiguous; the business rows
 * gosom returns never do.
 */
export function cityLabelName(label: string): string {
  return label.replace(/\s+[A-Z]{2}$/, '').trim().toLowerCase()
}

export interface CityTally { returned: number; kept: number }

/**
 * Split a batch's results across the cities that were searched.
 *
 * gosom's CSV does not say which query produced a row, so attribution is by
 * the business's own city. That is imperfect in one direction and useful
 * because of it: a neighbourhood query ("Sherman Oaks CA") whose results
 * Google labels "Los Angeles" lands in neither bucket, and the leftover is
 * reported as `unattributed`. A batch where most rows are unattributed is a
 * batch whose results came from somewhere other than where it searched —
 * exactly the failure that produced Stockton leads for a Los Angeles run, and
 * exactly what a per-batch total cannot show.
 */
export function attributeToCities(
  raw: MapsBusiness[], kept: MapsBusiness[], batchCities: string[],
): Map<string, CityTally> {
  const byName = new Map<string, string>()
  const tallies = new Map<string, CityTally>()
  for (const label of batchCities) {
    byName.set(cityLabelName(label), label)
    tallies.set(label, { returned: 0, kept: 0 })
  }

  const keptSet = new Set<MapsBusiness>(kept)
  for (const b of raw) {
    const label = byName.get((b.city ?? '').trim().toLowerCase())
    if (!label) continue
    const tally = tallies.get(label)!
    tally.returned++
    if (keptSet.has(b)) tally.kept++
  }
  return tallies
}

/**
 * Ceiling on queries per discovery job.
 *
 * gosom degrades badly past a few dozen concurrent Maps searches — the
 * statewide wrap run logged 71 `target closed` and a run of 403/502s and
 * returned 8 rows, while 2 queries against the same cities returned 9. Capping
 * trades breadth for a scrape that actually completes.
 */
export function maxQueries(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.MAPS_MAX_QUERIES ?? '')
  return Number.isFinite(n) && n > 0 ? n : 36
}

/** Floor, ceiling and per-query allowance for the discovery wait. */
export const MAPS_WAIT_MIN_MS = 20 * 60_000
export const MAPS_WAIT_MAX_MS = 45 * 60_000
export const MAPS_WAIT_PER_QUERY_MS = 30_000

/**
 * How long to wait for a scrape of `queryCount` cities.
 *
 * `MAPS_WAIT_MINUTES` overrides everything — including the ceiling — because an
 * operator setting it explicitly knows more than this heuristic does.
 */
export function mapsWaitMs(
  queryCount: number, env: NodeJS.ProcessEnv = process.env,
): number {
  const override = Number(env.MAPS_WAIT_MINUTES ?? '')
  if (Number.isFinite(override) && override > 0) return override * 60_000
  const scaled = queryCount * MAPS_WAIT_PER_QUERY_MS
  return Math.min(MAPS_WAIT_MAX_MS, Math.max(MAPS_WAIT_MIN_MS, scaled))
}

/** Proxy URLs handed to the scraper subprocess, which cannot use ProxyPool. */
/**
 * Proxy URLs for the scraper.
 *
 * Chromium — which is what gosom drives — does not accept credentials embedded
 * in a `--proxy-server` URL. Handing it `http://user:pass@host:port` produced
 * 498 ERR_PROXY_AUTH_UNSUPPORTED and "Upstream proxy rejected CONNECT: 522",
 * so Maps discovery never egressed residential at all.
 *
 * MAPS_PROXY_URL points at the local auth-forwarding hop (the `decodo-proxy`
 * container), which is credential-free from Chromium's side and attaches the
 * Decodo credentials upstream. The direct URLs remain the fallback for when
 * that container is not running, so this degrades to the old behaviour rather
 * than to no proxy at all.
 */
function residentialProxyUrls(config: TaskDeps['config']): string[] {
  // proxy-meter first. It attaches the real Decodo credentials upstream, so
  // the URL handed to gosom carries placeholder ones — gosom's internal
  // AuthProxy *requires* a user:pass in the URL and refuses to start without,
  // which is what broke the earlier credential-free forwarder.
  const meter = (process.env.MAPS_PROXY_METER_URL ?? '').trim()
  if (meter) {
    const u = new URL(meter)
    if (!u.username) { u.username = 'meter'; u.password = 'meter' }
    return [u.toString().replace(/\/$/, '')]
  }

  const forwarder = (process.env.MAPS_PROXY_URL ?? '').trim()
  if (forwarder) return [forwarder]

  const { username, password, host, country, rotatingPort, stickyPortMin } = config.decodo
  if (!username || !password || !host) return []
  const user = country ? `user-${username}-country-${country}` : username
  // A handful of distinct exits so one blocked IP does not stall the scrape.
  const ports = [rotatingPort, stickyPortMin, stickyPortMin + 1, stickyPortMin + 2]
  return ports.map(p => `http://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${p}`)
}

/**
 * Verify and log the proxy's exit IP before a scrape starts.
 *
 * Throws when the exit is outside the required country. That is deliberately
 * fatal: a scrape through the wrong geography does not fail, it succeeds with
 * the wrong data, and a campaign of Argentine med spas labelled "Long Island,
 * NY" is worse than no campaign at all.
 *
 * A lookup that cannot run at all is only a warning — failing the whole job
 * because an IP-geolocation service is down would trade a silent-data problem
 * for a loud-availability one.
 */
export async function assertProxyExit(
  proxyUrl: string | undefined,
  logger: Pick<Logger, 'info' | 'warn'>,
): Promise<void> {
  const required = (process.env.MAPS_PROXY_REQUIRE_COUNTRY ?? '').trim().toUpperCase()
  if (!proxyUrl) {
    logger.warn('maps scrape has no proxy configured — egressing from the server IP')
    return
  }

  let info: { ip?: string; city?: string; region?: string; country?: string; org?: string }
  try {
    const { ProxyAgent } = await import('undici')
    const res = await fetchThroughProxy(proxyUrl, ProxyAgent)
    info = res
  } catch (err) {
    logger.warn('could not confirm proxy exit IP — proceeding unverified', {
      error: (err as Error).message,
    })
    return
  }

  logger.info('maps proxy exit IP', {
    ip: info.ip, city: info.city, region: info.region,
    country: info.country, org: info.org,
  })

  if (required && (info.country ?? '').toUpperCase() !== required) {
    throw new Error(
      `maps proxy exit is ${info.country ?? 'unknown'} (${info.ip ?? '?'}, ` +
      `${info.city ?? '?'}) but ${required} is required. Google localises by exit IP, ` +
      'so this scrape would return results for the wrong country. A sticky port ' +
      'holds its session until the TTL expires — switch DECODO_MAPS_STICKY_PORT ' +
      'to a port without a live session.')
  }
}

async function fetchThroughProxy(
  proxyUrl: string, ProxyAgent: typeof import('undici').ProxyAgent,
): Promise<Record<string, string>> {
  const agent = new ProxyAgent(proxyUrl)
  try {
    const { fetch: undiciFetch } = await import('undici')
    const res = await undiciFetch('https://ipinfo.io/json', {
      dispatcher: agent,
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new Error(`ipinfo HTTP ${res.status}`)
    return await res.json() as Record<string, string>
  } finally {
    await agent.close().catch(() => {})
  }
}

/**
 * Scroll depth per query.
 *
 * Was 10 — ten pages of scrolling per city. The filters keep roughly three
 * businesses per query, so most of those pages were fetched, rendered and
 * discarded. Residential bytes scale with depth almost linearly, so this is
 * the largest single lever on cost after blocking.
 */
export function mapsDepth(
  env: NodeJS.ProcessEnv = process.env, perCityTarget?: number,
): number {
  const n = Number(env.MAPS_DEPTH ?? '')
  if (Number.isFinite(n) && n > 0) return n

  // gosom's `depth` is how many result pages it scrolls per query, and a page
  // is roughly 20 businesses.
  //
  // Depth is **not** the yield bottleneck, and the fleet's own numbers say so:
  // the national car-wrap batches ran at depth 10 and averaged 2.3–6.4 rows a
  // query, while the Long Island runs at depth 5 averaged 4.5–8.6. Doubling it
  // bought nothing, because these scrapes return far less than depth already
  // allows — the constraint is how many businesses Google will surface for the
  // query, not how far we scroll.
  //
  // So this scales rather than raises: a run whose per-city share genuinely
  // exceeds what five pages hold gets the pages it needs, and every ordinary
  // run keeps the depth it has always had. Raising the floor on the strength of
  // a hypothesis the data contradicts would just spend residential bytes.
  if (!perCityTarget || !Number.isFinite(perCityTarget)) return MAPS_DEPTH_DEFAULT
  const pages = Math.ceil(perCityTarget / MAPS_ROWS_PER_PAGE)
  return Math.min(MAPS_DEPTH_MAX, Math.max(MAPS_DEPTH_DEFAULT, pages))
}

/** Depth when nothing better is known — the historical default. */
export const MAPS_DEPTH_DEFAULT = 5
/** Past this the scrape costs more in bytes and stall risk than it returns. */
export const MAPS_DEPTH_MAX = 20
/** Businesses gosom returns per page of scroll, measured. */
export const MAPS_ROWS_PER_PAGE = 20

interface MeterReading {
  totalBytes: number
  blocked: number
  topHosts: Array<{ host: string; mb: number; n: number }>
}

function meterBase(): string {
  return (process.env.MAPS_PROXY_METER_URL ?? '').trim().replace(/\/$/, '')
}

/** Zero the meter so a batch's reading belongs to that batch alone. */
async function resetMeter(logger: Pick<Logger, 'warn'>): Promise<void> {
  const base = meterBase()
  if (!base) return
  try {
    await httpFetch(new URL('/meter/reset', base), {
      method: 'POST', signal: AbortSignal.timeout(10_000),
    })
  } catch (err) {
    // Losing the measurement must not lose the scrape.
    logger.warn('could not reset proxy meter', { err: (err as Error).message })
  }
}

async function readMeter(logger: Pick<Logger, 'warn'>): Promise<MeterReading | null> {
  const base = meterBase()
  if (!base) return null
  try {
    const res = await httpFetch(new URL('/metrics', base), {
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    return await res.json() as MeterReading
  } catch (err) {
    logger.warn('could not read proxy meter', { err: (err as Error).message })
    return null
  }
}

/**
 * Whether to let gosom crawl each business's website for email addresses.
 *
 * **Off by default.** Measured on a 117-business batch, this flag pulled ~40 MB
 * of *residential* traffic fetching business homepages and their site-builder
 * assets — and it is duplicate work: `crawl:site` already visits every one of
 * those sites, datacenter-first, extracts the same addresses, and reads the
 * page text for owner names besides. The only thing lost is `maps_emails`,
 * which fed the published-address set that `crawl_emails` also feeds.
 *
 * Residential bytes are the dominant variable cost in this fleet; paying them
 * to duplicate a datacenter fetch is the worst trade available.
 */
export function mapsEmailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.MAPS_SCRAPER_EMAIL ?? '').trim().toLowerCase() === 'true'
}
