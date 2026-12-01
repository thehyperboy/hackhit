/**
 * HackhIt — Real Campus Leaderboard Service Layer
 *
 * Fetches genuine student profiles and database-aggregated Arena match statistics
 * from Supabase. Never fabricates players, Elo ratings, wins/losses, or badges.
 *
 * Behavior when Arena match tables are not yet deployed:
 * - Falls back cleanly to `public.profiles` so real registered students are shown
 *   with honest `Unranked` / `Not rated` status and zero invented statistics.
 */

import { getSupabase, isSupabaseConfigured } from './supabase'

export type LeaderboardFilter = 'all' | 'mru' | 'top'

export type ArenaSchemaStatus = 'ready' | 'profiles_only'

export interface LeaderboardEntry {
  playerId: string
  rank: number | null
  fullName: string
  username: string | null
  avatarUrl: string | null
  university: string | null
  completedMatches: number
  wins: number
  losses: number
  draws: number
  winRate: number | null
  currentElo: number | null
  highestElo: number | null
  currentStreak: number
  isRanked: boolean
  badge: string | null
  lastMatchAt: string | null
  createdAt: string
}

export interface LeaderboardLoadResult {
  entries: LeaderboardEntry[]
  totalRegisteredCount: number
  rankedCount: number
  unrankedCount: number
  completedMatchesCount: number
  schemaStatus: ArenaSchemaStatus
  error: string | null
}

interface RpcLeaderboardRow {
  player_id: string
  full_name: string | null
  username?: string | null
  avatar_url: string | null
  university: string | null
  completed_matches: number | null
  wins: number | null
  losses: number | null
  draws: number | null
  win_rate: number | string | null
  current_elo: number | null
  highest_elo: number | null
  current_streak: number | null
  is_ranked: boolean | null
  competitive_rank: number | null
  badge: string | null
  last_match_at: string | null
  created_at: string | null
}

interface ProfileRow {
  id: string
  full_name: string | null
  avatar_url: string | null
  university: string | null
  created_at: string | null
}

/**
 * Calculates win percentage from verified completed matches without division errors.
 * Returns null when a player has zero completed matches.
 */
export function calculateWinRate(wins: number, completedMatches: number): number | null {
  if (!Number.isFinite(completedMatches) || completedMatches <= 0) {
    return null
  }
  const safeWins = Math.max(0, Math.min(wins, completedMatches))
  return Math.round((safeWins / completedMatches) * 1000) / 10
}

/**
 * Deterministic comparator for leaderboard entries:
 * 1. Ranked players always precede unranked players.
 * 2. Ranked players sort by currentElo DESC, wins DESC, winRate DESC,
 *    completedMatches DESC, fullName ASC, playerId ASC.
 * 3. Unranked players sort deterministically by fullName ASC, playerId ASC.
 */
export function compareLeaderboardEntries(a: LeaderboardEntry, b: LeaderboardEntry): number {
  if (a.isRanked !== b.isRanked) {
    return a.isRanked ? -1 : 1
  }

  if (a.isRanked && b.isRanked) {
    const eloDiff = (b.currentElo ?? -Infinity) - (a.currentElo ?? -Infinity)
    if (eloDiff !== 0) return eloDiff

    const winsDiff = b.wins - a.wins
    if (winsDiff !== 0) return winsDiff

    const winRateDiff = (b.winRate ?? 0) - (a.winRate ?? 0)
    if (winRateDiff !== 0) return winRateDiff

    const matchesDiff = b.completedMatches - a.completedMatches
    if (matchesDiff !== 0) return matchesDiff
  }

  const nameDiff = a.fullName.localeCompare(b.fullName, undefined, { sensitivity: 'base' })
  if (nameDiff !== 0) return nameDiff

  return a.playerId.localeCompare(b.playerId)
}

/**
 * Filters and searches leaderboard entries using real profile and Arena fields.
 * - 'all': all registered students (ranked first, then unranked)
 * - 'mru': students whose profile university matches Malla Reddy University
 * - 'top': top 3 eligible ranked players only (never includes unranked players)
 */
export function filterLeaderboardEntries(
  entries: LeaderboardEntry[],
  filter: LeaderboardFilter,
  searchQuery: string
): LeaderboardEntry[] {
  let list = [...entries].sort(compareLeaderboardEntries)

  if (filter === 'mru') {
    list = list.filter((entry) =>
      (entry.university || '').toLowerCase().includes('malla reddy')
    )
  } else if (filter === 'top') {
    list = list.filter((entry) => entry.isRanked).slice(0, 3)
  }

  const q = searchQuery.trim().toLowerCase()
  if (q) {
    list = list.filter((entry) => {
      const nameMatch = entry.fullName.toLowerCase().includes(q)
      const usernameMatch = (entry.username || '').toLowerCase().includes(q)
      const uniMatch = (entry.university || '').toLowerCase().includes(q)
      return nameMatch || usernameMatch || uniMatch
    })
  }

  return list
}

export function resolveBadgeStyle(badge: string | null): string {
  switch (badge) {
    case 'Champion':
      return 'bg-[#F5F04A] text-[#050505]'
    case 'Winning Streak':
      return 'bg-emerald-300 text-[#050505]'
    case 'Speed Demon':
      return 'bg-amber-300 text-[#050505]'
    default:
      return 'bg-[#E9E7D8] text-[#050505]/70'
  }
}

function isMissingDatabaseObjectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: string; message?: string; status?: number }
  const code = e.code || ''
  const msg = (e.message || '').toLowerCase()
  return (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    code === '42P01' ||
    code === '42883' ||
    e.status === 404 ||
    msg.includes('could not find the function') ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist')
  )
}

function mapRpcRow(row: RpcLeaderboardRow): LeaderboardEntry {
  const completedMatches = Math.max(0, Number(row.completed_matches ?? 0))
  const wins = Math.max(0, Number(row.wins ?? 0))
  const losses = Math.max(0, Number(row.losses ?? 0))
  const draws = Math.max(0, Number(row.draws ?? 0))
  const currentElo =
    row.current_elo !== null && row.current_elo !== undefined ? Number(row.current_elo) : null
  const highestElo =
    row.highest_elo !== null && row.highest_elo !== undefined ? Number(row.highest_elo) : null
  const isRanked = Boolean(row.is_ranked && completedMatches > 0 && currentElo !== null)
  const parsedWinRate =
    row.win_rate !== null && row.win_rate !== undefined
      ? Number(row.win_rate)
      : calculateWinRate(wins, completedMatches)

  return {
    playerId: row.player_id,
    rank: isRanked && row.competitive_rank !== null ? Number(row.competitive_rank) : null,
    fullName: (row.full_name || '').trim() || 'Registered Student',
    username: row.username ? row.username.trim() : null,
    avatarUrl: row.avatar_url || null,
    university: row.university ? row.university.trim() : null,
    completedMatches,
    wins,
    losses,
    draws,
    winRate: isRanked || completedMatches > 0 ? parsedWinRate : null,
    currentElo: isRanked ? currentElo : null,
    highestElo: isRanked ? highestElo : null,
    currentStreak: Math.max(0, Number(row.current_streak ?? 0)),
    isRanked,
    badge: isRanked && row.badge ? row.badge : null,
    lastMatchAt: row.last_match_at || null,
    createdAt: row.created_at || '',
  }
}

function mapProfileFallbackRow(row: ProfileRow): LeaderboardEntry {
  return {
    playerId: row.id,
    rank: null,
    fullName: (row.full_name || '').trim() || 'Registered Student',
    username: null,
    avatarUrl: row.avatar_url || null,
    university: row.university ? row.university.trim() : null,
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
    createdAt: row.created_at || '',
  }
}

/**
 * Fetches the real Campus Leaderboard from Supabase.
 * - Uses `get_campus_leaderboard` RPC (or `campus_leaderboard_view`) when Arena
 *   match tables exist in the database.
 * - Falls back to `public.profiles` when Arena match tables have not been migrated
 *   yet, returning real registered students marked strictly as unranked.
 */
export async function fetchCampusLeaderboard(options?: {
  signal?: AbortSignal
}): Promise<LeaderboardLoadResult> {
  if (!isSupabaseConfigured()) {
    return {
      entries: [],
      totalRegisteredCount: 0,
      rankedCount: 0,
      unrankedCount: 0,
      completedMatchesCount: 0,
      schemaStatus: 'profiles_only',
      error:
        'Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local to load the Campus Leaderboard.',
    }
  }

  try {
    const supabase = getSupabase()

    // 1. Prefer database-aggregated RPC when Arena migration is applied
    let rpcQuery = supabase.rpc('get_campus_leaderboard', {
      p_filter: 'all',
      p_search: '',
    })
    if (options?.signal) {
      rpcQuery = rpcQuery.abortSignal(options.signal)
    }

    const { data: rpcData, error: rpcError } = await rpcQuery

    if (!rpcError && Array.isArray(rpcData)) {
      const entries = (rpcData as RpcLeaderboardRow[])
        .map(mapRpcRow)
        .sort(compareLeaderboardEntries)

      // Recompute deterministic rank on ranked rows to guarantee consistency
      let rankCounter = 0
      const normalizedEntries = entries.map((entry) => {
        if (entry.isRanked) {
          rankCounter += 1
          return { ...entry, rank: entry.rank ?? rankCounter }
        }
        return { ...entry, rank: null }
      })

      let completedMatchesCount = 0
      try {
        const { count } = await supabase
          .from('arena_matches')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'completed')
        if (typeof count === 'number') {
          completedMatchesCount = count
        }
      } catch {
        // Non-fatal if count fails
      }

      const rankedCount = normalizedEntries.filter((e) => e.isRanked).length
      return {
        entries: normalizedEntries,
        totalRegisteredCount: normalizedEntries.length,
        rankedCount,
        unrankedCount: normalizedEntries.length - rankedCount,
        completedMatchesCount,
        schemaStatus: 'ready',
        error: null,
      }
    }

    if (rpcError && !isMissingDatabaseObjectError(rpcError)) {
      return {
        entries: [],
        totalRegisteredCount: 0,
        rankedCount: 0,
        unrankedCount: 0,
        completedMatchesCount: 0,
        schemaStatus: 'profiles_only',
        error: rpcError.message || 'Failed to load Campus Leaderboard from Supabase.',
      }
    }

    // 2. Fallback to `campus_leaderboard_view` if view exists without RPC
    let viewQuery = supabase.from('campus_leaderboard_view').select('*')
    if (options?.signal) {
      viewQuery = viewQuery.abortSignal(options.signal)
    }

    const { data: viewData, error: viewError } = await viewQuery
    if (!viewError && Array.isArray(viewData)) {
      const entries = (viewData as RpcLeaderboardRow[])
        .map(mapRpcRow)
        .sort(compareLeaderboardEntries)
      const rankedCount = entries.filter((e) => e.isRanked).length
      return {
        entries,
        totalRegisteredCount: entries.length,
        rankedCount,
        unrankedCount: entries.length - rankedCount,
        completedMatchesCount: 0,
        schemaStatus: 'ready',
        error: null,
      }
    }

    if (viewError && !isMissingDatabaseObjectError(viewError)) {
      return {
        entries: [],
        totalRegisteredCount: 0,
        rankedCount: 0,
        unrankedCount: 0,
        completedMatchesCount: 0,
        schemaStatus: 'profiles_only',
        error: viewError.message || 'Failed to load leaderboard view from Supabase.',
      }
    }

    // 3. Arena match schema not deployed yet: fetch real registered student profiles
    //    and mark every student honestly as Unranked (zero invented stats/Elo/badges).
    let profilesQuery = supabase
      .from('profiles')
      .select('id, full_name, avatar_url, university, created_at')
      .order('created_at', { ascending: true })

    if (options?.signal) {
      profilesQuery = profilesQuery.abortSignal(options.signal)
    }

    const { data: profileData, error: profileError } = await profilesQuery

    if (profileError) {
      return {
        entries: [],
        totalRegisteredCount: 0,
        rankedCount: 0,
        unrankedCount: 0,
        completedMatchesCount: 0,
        schemaStatus: 'profiles_only',
        error: profileError.message || 'Failed to load registered student profiles.',
      }
    }

    const entries = ((profileData || []) as ProfileRow[])
      .map(mapProfileFallbackRow)
      .sort(compareLeaderboardEntries)

    return {
      entries,
      totalRegisteredCount: entries.length,
      rankedCount: 0,
      unrankedCount: entries.length,
      completedMatchesCount: 0,
      schemaStatus: 'profiles_only',
      error: null,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      entries: [],
      totalRegisteredCount: 0,
      rankedCount: 0,
      unrankedCount: 0,
      completedMatchesCount: 0,
      schemaStatus: 'profiles_only',
      error: message,
    }
  }
}
