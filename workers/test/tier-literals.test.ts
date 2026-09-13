// Every tier the workers write must be one the database accepts.
//
// Migration 20260831000001 replaced A/B/C/rejected with Gold/Meh/Risky/Ass and
// a check constraint to match. One literal was missed — maps:discover marked
// website-less businesses `tier = 'rejected'` — and nothing noticed until the
// first campaign to reach that line. It threw mid-batch, after the batch's
// Places searches were paid for, and graphile's retry bought them all again:
// $77 of Google calls for 34 saved leads.
//
// The rename touched TypeScript and SQL-in-strings, and only the second is
// invisible to the type checker. So this reads the source for tier literals in
// SQL and holds them to the same list the tier type is built from.

import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ALL_TIERS } from '../src/verify/types.js'

const SRC = fileURLToPath(new URL('../src', import.meta.url))

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : []
  })
}

/** `tier = 'X'`, `tier in ('X','Y')`, `tier <> 'X'` — the forms SQL writes and filters take. */
function tierLiterals(source: string): string[] {
  const found: string[] = []
  for (const m of source.matchAll(/\btier\s*(?:=|<>|!=)\s*'([^']*)'/g)) found.push(m[1])
  for (const m of source.matchAll(/\btier\s+(?:not\s+)?in\s*\(([^)]*)\)/gi)) {
    for (const lit of m[1].matchAll(/'([^']*)'/g)) found.push(lit[1])
  }
  return found
}

describe('tier names in worker SQL', () => {
  it.each(files(SRC).map(f => [f.slice(SRC.length + 1), f]))('%s', (_rel, path) => {
    const bad = tierLiterals(readFileSync(path, 'utf8'))
      .filter(t => !(ALL_TIERS as readonly string[]).includes(t))
    expect(bad).toEqual([])
  })

  it('catches the literal that took down the first Places campaign', () => {
    expect(tierLiterals(`update leads set tier = 'rejected', reject_reason = $2`)).toEqual(['rejected'])
    expect(tierLiterals(`where l.tier in ('A','B','C')`)).toEqual(['A', 'B', 'C'])
  })
})
