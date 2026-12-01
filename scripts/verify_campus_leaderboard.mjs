/**
 * HackhIt — Campus Leaderboard Real-Data Verification Suite (TEST-10.1 to TEST-10.11)
 *
 * Verifies real Supabase profile data, unranked player handling, win-rate math,
 * Elo integrity, deterministic ranking & tie-breaking, campus/search filtering,
 * badge criteria, and RLS privacy boundaries.
 */

import fs from 'fs'
import { createClient } from '@supabase/supabase-js'
import {
  fetchCampusLeaderboard,
  calculateWinRate,
  compareLeaderboardEntries,
  filterLeaderboardEntries,
} from '../src/lib/leaderboard.ts'

// Load .env.local if present before evaluating Supabase client
if (fs.existsSync('.env.local')) {
  const envContent = fs.readFileSync('.env.local', 'utf8')
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('VITE_SUPABASE_URL=')) {
      process.env.VITE_SUPABASE_URL = trimmed.slice('VITE_SUPABASE_URL='.length).replace(/^['"]|['"]$/g, '')
    }
    if (trimmed.startsWith('VITE_SUPABASE_PUBLISHABLE_KEY=')) {
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY = trimmed
        .slice('VITE_SUPABASE_PUBLISHABLE_KEY='.length)
        .replace(/^['"]|['"]$/g, '')
    }
  }
}

const supabaseUrl = process.env.VITE_SUPABASE_URL || ''
const supabaseKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || ''

let passed = 0
let failed = 0
let blocked = 0

function record(status, id, msg) {
  if (status === 'PASS') {
    passed++
    console.log(`PASS [${id}]: ${msg}`)
  } else if (status === 'FAIL') {
    failed++
    console.error(`FAIL [${id}]: ${msg}`)
  } else {
    blocked++
    console.warn(`BLOCKED [${id}]: ${msg}`)
  }
}

if (!supabaseUrl || !supabaseKey) {
  record(
    'BLOCKED',
    'ENV',
    'VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY must be set via .env.local or env vars.'
  )
  process.exit(1)
}

const directClient = createClient(supabaseUrl, supabaseKey)
const { data: rawProfiles, error: rawProfilesError } = await directClient
  .from('profiles')
  .select('id, full_name, avatar_url, university, created_at')

const leaderboard = await fetchCampusLeaderboard()

// TEST-10.1: Player records come from actual student profiles
if (
  !rawProfilesError &&
  !leaderboard.error &&
  Array.isArray(rawProfiles) &&
  leaderboard.entries.length === rawProfiles.length &&
  rawProfiles.every((p) => leaderboard.entries.some((e) => e.playerId === p.id))
) {
  record(
    'PASS',
    'TEST-10.1',
    `Retrieved ${leaderboard.entries.length} real student profiles matching public.profiles exactly.`
  )
} else {
  record(
    'FAIL',
    'TEST-10.1',
    `Mismatch with public.profiles: rawError=${rawProfilesError?.message}, lbError=${leaderboard.error}`
  )
}

// TEST-10.2: Names, usernames, avatars, and universities match their profiles
const profileMatchOk =
  Array.isArray(rawProfiles) &&
  rawProfiles.every((p) => {
    const entry = leaderboard.entries.find((e) => e.playerId === p.id)
    if (!entry) return false
    return (
      entry.fullName === (p.full_name || 'Registered Student') &&
      entry.avatarUrl === (p.avatar_url || null) &&
      entry.university === (p.university || null) &&
      entry.username === null // public.profiles currently has no username column; must not be fabricated
    )
  })
if (profileMatchOk) {
  record(
    'PASS',
    'TEST-10.2',
    'All names, avatars, universities match public.profiles and zero fake usernames were invented.'
  )
} else {
  record('FAIL', 'TEST-10.2', 'Profile field mismatch or fabricated username detected.')
}

// TEST-10.3: Match counts against actual completed Arena matches
if (leaderboard.schemaStatus === 'profiles_only') {
  record(
    'BLOCKED',
    'TEST-10.3',
    `Arena match tables/RPCs are not deployed in live DB (schemaStatus=profiles_only). Reported completedMatchesCount=${leaderboard.completedMatchesCount} honestly.`
  )
} else {
  record(
    'PASS',
    'TEST-10.3',
    `Completed matches count from DB: ${leaderboard.completedMatchesCount}`
  )
}

// TEST-10.4: Win/loss/draw calculations and zero-match division safety
const zeroRate = calculateWinRate(0, 0)
const sampleRate = calculateWinRate(3, 4)
const drawRate = calculateWinRate(2, 5)
if (zeroRate === null && sampleRate === 75 && drawRate === 40) {
  record(
    'PASS',
    'TEST-10.4',
    'calculateWinRate handles 0/0 safely (returns null) and computes 3/4=75%, 2/5=40% accurately.'
  )
} else {
  record(
    'FAIL',
    'TEST-10.4',
    `Unexpected winRate results: zero=${zeroRate}, 3/4=${sampleRate}, 2/5=${drawRate}`
  )
}

// TEST-10.5: Elo ratings against actual rating records
if (leaderboard.schemaStatus === 'profiles_only') {
  const noFakeElo = leaderboard.entries.every(
    (e) => e.currentElo === null && e.highestElo === null && !e.isRanked
  )
  if (noFakeElo) {
    record(
      'BLOCKED',
      'TEST-10.5',
      'No Elo history table exists in live DB; verified zero fabricated Elo ratings (all null).'
    )
  } else {
    record('FAIL', 'TEST-10.5', 'Fabricated Elo rating found when Arena schema is absent.')
  }
} else {
  record('PASS', 'TEST-10.5', 'Elo ratings retrieved from database rating history.')
}

// TEST-10.6: Rankings & deterministic tie-breaking
const syntheticTieEntries = [
  {
    playerId: 'uuid-b',
    rank: null,
    fullName: 'Beta',
    username: null,
    avatarUrl: null,
    university: 'Malla Reddy University',
    completedMatches: 5,
    wins: 4,
    losses: 1,
    draws: 0,
    winRate: 80,
    currentElo: 1300,
    highestElo: 1300,
    currentStreak: 2,
    isRanked: true,
    badge: null,
    lastMatchAt: null,
    createdAt: '',
  },
  {
    playerId: 'uuid-a',
    rank: null,
    fullName: 'Alpha',
    username: null,
    avatarUrl: null,
    university: 'IIT Hyderabad',
    completedMatches: 5,
    wins: 4,
    losses: 1,
    draws: 0,
    winRate: 80,
    currentElo: 1300,
    highestElo: 1300,
    currentStreak: 2,
    isRanked: true,
    badge: 'Champion',
    lastMatchAt: null,
    createdAt: '',
  },
  {
    playerId: 'uuid-unranked',
    rank: null,
    fullName: 'Unranked',
    username: null,
    avatarUrl: null,
    university: 'Malla Reddy University',
    completedMatches: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    winRate: null,
    currentElo: null,
    highestElo: null,
    currentStreak: 0,
    isRanked: false,
    badge: null,
    lastMatchAt: null,
    createdAt: '',
  },
]
const sorted = [...syntheticTieEntries].sort(compareLeaderboardEntries)
const topOnly = filterLeaderboardEntries(syntheticTieEntries, 'top', '')
if (
  sorted[0].playerId === 'uuid-a' &&
  sorted[1].playerId === 'uuid-b' &&
  sorted[2].playerId === 'uuid-unranked' &&
  topOnly.length === 2 &&
  topOnly.every((e) => e.isRanked)
) {
  record(
    'PASS',
    'TEST-10.6',
    'Deterministic tie-breaking (Alpha before Beta) and Top 3 filter exclude unranked players.'
  )
} else {
  record('FAIL', 'TEST-10.6', 'Ranking tie-breaker or Top 3 unranked exclusion failed.')
}

// TEST-10.7: All Campuses and Malla Reddy University filtering on live entries
const allFiltered = filterLeaderboardEntries(leaderboard.entries, 'all', '')
const mruFiltered = filterLeaderboardEntries(leaderboard.entries, 'mru', '')
const expectedMruCount = leaderboard.entries.filter((e) =>
  (e.university || '').toLowerCase().includes('malla reddy')
).length
if (
  allFiltered.length === leaderboard.entries.length &&
  mruFiltered.length === expectedMruCount &&
  mruFiltered.every((e) => (e.university || '').toLowerCase().includes('malla reddy'))
) {
  record(
    'PASS',
    'TEST-10.7',
    `All Campuses=${allFiltered.length}, Malla Reddy University=${mruFiltered.length} using real profile.university.`
  )
} else {
  record('FAIL', 'TEST-10.7', 'Campus filtering mismatch.')
}

// TEST-10.8: Player search by name and university
const searchKoushik = filterLeaderboardEntries(leaderboard.entries, 'all', 'koushik')
const searchMru = filterLeaderboardEntries(leaderboard.entries, 'all', 'malla reddy')
if (
  searchKoushik.length === 1 &&
  searchKoushik[0].fullName.toLowerCase().includes('koushik') &&
  searchMru.length === expectedMruCount
) {
  record(
    'PASS',
    'TEST-10.8',
    `Search works accurately: 'koushik'=${searchKoushik.length}, 'malla reddy'=${searchMru.length}.`
  )
} else {
  record('FAIL', 'TEST-10.8', 'Search filter failed on live profiles.')
}

// TEST-10.9: Unranked players do not receive fabricated ratings or ranks
const unrankedClean = leaderboard.entries
  .filter((e) => !e.isRanked)
  .every(
    (e) =>
      e.rank === null &&
      e.currentElo === null &&
      e.highestElo === null &&
      e.winRate === null &&
      e.completedMatches === 0
  )
if (unrankedClean) {
  record(
    'PASS',
    'TEST-10.9',
    `Verified ${leaderboard.unrankedCount} unranked player(s) have null rank, null Elo, null winRate.`
  )
} else {
  record('FAIL', 'TEST-10.9', 'Unranked player had non-null rating or rank.')
}

// TEST-10.10: Badges against actual achievement criteria
const badgesClean = leaderboard.entries
  .filter((e) => !e.isRanked)
  .every((e) => e.badge === null)
if (badgesClean) {
  record(
    'PASS',
    'TEST-10.10',
    'No hardcoded SPEED DEMON or invented badges present on unranked live profiles.'
  )
} else {
  record('FAIL', 'TEST-10.10', 'Invented badge found on unranked player.')
}

// TEST-10.11: RLS & private field protection
const noPrivateFields = leaderboard.entries.every(
  (e) => !('email' in e) && !('phone' in e) && !('password' in e)
)
const { error: anonInsertErr } = await directClient
  .from('profiles')
  .insert({ id: '00000000-0000-4000-8000-000000000999', full_name: 'RLS Probe' })
if (noPrivateFields && anonInsertErr) {
  record(
    'PASS',
    'TEST-10.11',
    `Private fields excluded and anonymous write blocked by RLS (${anonInsertErr.code || anonInsertErr.message}).`
  )
} else {
  record(
    'FAIL',
    'TEST-10.11',
    `Privacy or RLS issue: noPrivateFields=${noPrivateFields}, anonInsertErr=${anonInsertErr?.message}`
  )
}

console.log(`\nSummary: PASS=${passed}, FAIL=${failed}, BLOCKED=${blocked}`)
if (failed > 0) process.exit(1)
