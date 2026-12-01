-- ==============================================================================
-- HackhIt — Real Campus Leaderboard & Arena Match Statistics Migration
-- Version: 20260405000000
-- Description:
--   1. Adds optional public username column to public.profiles (never fabricated).
--   2. Creates Arena match, participant, and Elo rating history tables with RLS.
--   3. Implements server-side Elo calculation (K=32, initial 1200 ONLY upon first
--      verified completed match; unranked students remain NULL / unrated).
--   4. Creates security_invoker aggregation view `public.campus_leaderboard_view`
--      and `public.get_campus_leaderboard` RPC function.
--   5. Adds indexes for fast leaderboard aggregation and search.
-- Safe and repeatable: Idempotent operations, zero mock/seed data inserted.
-- ==============================================================================

-- 1. OPTIONAL PUBLIC USERNAME ON PROFILES
-- ------------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_username_format'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_username_format CHECK (
        username IS NULL OR (
          char_length(trim(username)) >= 2
          AND char_length(trim(username)) <= 32
          AND username ~ '^[A-Za-z0-9_.-]+$'
        )
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_unique
  ON public.profiles (lower(username))
  WHERE username IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_university_lower
  ON public.profiles (lower(university))
  WHERE university IS NOT NULL;

-- 2. ARENA MATCHES TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.arena_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_mode text NOT NULL CHECK (
    game_mode IN (
      'syntax-racer',
      'bug-hunter',
      'algo-duel',
      'sql-detective',
      'css-battle',
      'terminal-typer'
    )
  ),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'in_progress', 'completed', 'cancelled', 'abandoned')
  ),
  is_draw boolean NOT NULL DEFAULT false,
  winner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_arena_matches_completed_validity CHECK (
    status <> 'completed'
    OR (
      completed_at IS NOT NULL
      AND (
        (is_draw = true AND winner_id IS NULL)
        OR (is_draw = false AND winner_id IS NOT NULL)
      )
    )
  )
);

ALTER TABLE public.arena_matches ENABLE ROW LEVEL SECURITY;

-- 3. ARENA MATCH PARTICIPANTS TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.arena_match_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.arena_matches(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  outcome text CHECK (outcome IN ('win', 'loss', 'draw')),
  score integer NOT NULL DEFAULT 0,
  solve_time_ms integer CHECK (solve_time_ms IS NULL OR solve_time_ms >= 0),
  rating_before integer,
  rating_after integer,
  rating_delta integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_arena_match_player UNIQUE (match_id, player_id)
);

ALTER TABLE public.arena_match_participants ENABLE ROW LEVEL SECURITY;

-- 4. ELO RATING HISTORY TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.arena_elo_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  match_id uuid NOT NULL REFERENCES public.arena_matches(id) ON DELETE CASCADE,
  rating_before integer NOT NULL,
  rating_after integer NOT NULL,
  rating_delta integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_elo_history_player_match UNIQUE (player_id, match_id)
);

ALTER TABLE public.arena_elo_history ENABLE ROW LEVEL SECURITY;

-- 5. RLS POLICIES (NO CLIENT-SIDE FABRICATION OF COMPLETED MATCHES OR RATINGS)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Completed arena matches are publicly viewable" ON public.arena_matches;
CREATE POLICY "Completed arena matches are publicly viewable"
  ON public.arena_matches FOR SELECT
  USING (
    status = 'completed'
    OR (
      auth.uid() IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.arena_match_participants mp
        WHERE mp.match_id = arena_matches.id
          AND mp.player_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Completed match participants are publicly viewable" ON public.arena_match_participants;
CREATE POLICY "Completed match participants are publicly viewable"
  ON public.arena_match_participants FOR SELECT
  USING (
    auth.uid() = player_id
    OR EXISTS (
      SELECT 1 FROM public.arena_matches m
      WHERE m.id = arena_match_participants.match_id
        AND m.status = 'completed'
    )
  );

DROP POLICY IF EXISTS "Elo history for completed matches is publicly viewable" ON public.arena_elo_history;
CREATE POLICY "Elo history for completed matches is publicly viewable"
  ON public.arena_elo_history FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.arena_matches m
      WHERE m.id = arena_elo_history.match_id
        AND m.status = 'completed'
    )
  );

-- Note: No client INSERT/UPDATE/DELETE policies are granted on arena_matches,
-- arena_match_participants, or arena_elo_history so ratings and match results
-- can only be recorded by trusted backend/service-role logic.

-- 6. PERFORMANCE INDEXES
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_arena_matches_status_completed_at
  ON public.arena_matches (status, completed_at DESC)
  WHERE status = 'completed';

CREATE INDEX IF NOT EXISTS idx_arena_match_participants_player
  ON public.arena_match_participants (player_id, match_id);

CREATE INDEX IF NOT EXISTS idx_arena_match_participants_match
  ON public.arena_match_participants (match_id);

CREATE INDEX IF NOT EXISTS idx_arena_elo_history_player_recorded
  ON public.arena_elo_history (player_id, recorded_at DESC, id DESC);

-- 7. SERVER-SIDE ELO MATCH COMPLETION FUNCTION
-- ------------------------------------------------------------------------------
-- Records a verified completed 1v1 match and updates Elo ratings atomically.
-- Initial rating (1200) is assigned ONLY when a player participates in their first
-- verified completed match; unranked students never receive a default rating.
CREATE OR REPLACE FUNCTION public.record_arena_match_result(
  p_match_id uuid,
  p_winner_id uuid,
  p_is_draw boolean DEFAULT false,
  p_solve_time_by_player jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_match public.arena_matches%ROWTYPE;
  v_p1 uuid;
  v_p2 uuid;
  v_r1 integer;
  v_r2 integer;
  v_e1 numeric;
  v_s1 numeric;
  v_s2 numeric;
  v_delta1 integer;
  v_delta2 integer;
  v_k constant numeric := 32;
  v_now timestamptz := now();
  v_o1 text;
  v_o2 text;
  v_t1 integer;
  v_t2 integer;
BEGIN
  SELECT * INTO v_match
  FROM public.arena_matches
  WHERE id = p_match_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Match % does not exist', p_match_id;
  END IF;

  IF v_match.status = 'completed' THEN
    RAISE EXCEPTION 'Match % is already completed', p_match_id;
  END IF;

  IF v_match.status IN ('cancelled', 'abandoned') THEN
    RAISE EXCEPTION 'Cannot complete a % match', v_match.status;
  END IF;

  IF (SELECT count(*) FROM public.arena_match_participants WHERE match_id = p_match_id) <> 2 THEN
    RAISE EXCEPTION 'Match % requires exactly 2 participants', p_match_id;
  END IF;

  SELECT player_id
  INTO v_p1
  FROM public.arena_match_participants
  WHERE match_id = p_match_id
  ORDER BY created_at ASC, id ASC
  LIMIT 1;

  SELECT player_id
  INTO v_p2
  FROM public.arena_match_participants
  WHERE match_id = p_match_id
    AND player_id <> v_p1
  ORDER BY created_at ASC, id ASC
  LIMIT 1;

  IF v_p1 IS NULL OR v_p2 IS NULL THEN
    RAISE EXCEPTION 'Match % requires exactly 2 distinct participants', p_match_id;
  END IF;

  IF NOT p_is_draw AND (p_winner_id IS NULL OR p_winner_id NOT IN (v_p1, v_p2)) THEN
    RAISE EXCEPTION 'Winner must be one of the match participants unless is_draw = true';
  END IF;

  -- Fetch current Elo from latest verified history, or initialize at 1200 on first completed match
  SELECT rating_after INTO v_r1
  FROM public.arena_elo_history
  WHERE player_id = v_p1
  ORDER BY recorded_at DESC, id DESC
  LIMIT 1;
  v_r1 := COALESCE(v_r1, 1200);

  SELECT rating_after INTO v_r2
  FROM public.arena_elo_history
  WHERE player_id = v_p2
  ORDER BY recorded_at DESC, id DESC
  LIMIT 1;
  v_r2 := COALESCE(v_r2, 1200);

  IF p_is_draw THEN
    v_s1 := 0.5;
    v_s2 := 0.5;
    v_o1 := 'draw';
    v_o2 := 'draw';
  ELSIF p_winner_id = v_p1 THEN
    v_s1 := 1.0;
    v_s2 := 0.0;
    v_o1 := 'win';
    v_o2 := 'loss';
  ELSE
    v_s1 := 0.0;
    v_s2 := 1.0;
    v_o1 := 'loss';
    v_o2 := 'win';
  END IF;

  v_e1 := 1.0 / (1.0 + power(10.0, (v_r2 - v_r1)::numeric / 400.0));
  v_delta1 := round(v_k * (v_s1 - v_e1))::integer;
  v_delta2 := -v_delta1;

  v_t1 := NULLIF(p_solve_time_by_player->>v_p1::text, '')::integer;
  v_t2 := NULLIF(p_solve_time_by_player->>v_p2::text, '')::integer;

  UPDATE public.arena_matches
  SET
    status = 'completed',
    is_draw = p_is_draw,
    winner_id = CASE WHEN p_is_draw THEN NULL ELSE p_winner_id END,
    completed_at = v_now
  WHERE id = p_match_id;

  UPDATE public.arena_match_participants
  SET
    outcome = v_o1,
    solve_time_ms = COALESCE(v_t1, solve_time_ms),
    rating_before = v_r1,
    rating_after = v_r1 + v_delta1,
    rating_delta = v_delta1
  WHERE match_id = p_match_id AND player_id = v_p1;

  UPDATE public.arena_match_participants
  SET
    outcome = v_o2,
    solve_time_ms = COALESCE(v_t2, solve_time_ms),
    rating_before = v_r2,
    rating_after = v_r2 + v_delta2,
    rating_delta = v_delta2
  WHERE match_id = p_match_id AND player_id = v_p2;

  INSERT INTO public.arena_elo_history (player_id, match_id, rating_before, rating_after, rating_delta, recorded_at)
  VALUES
    (v_p1, p_match_id, v_r1, v_r1 + v_delta1, v_delta1, v_now),
    (v_p2, p_match_id, v_r2, v_r2 + v_delta2, v_delta2, v_now);
END;
$$;

REVOKE ALL ON FUNCTION public.record_arena_match_result(uuid, uuid, boolean, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_arena_match_result(uuid, uuid, boolean, jsonb) TO service_role;

-- 8. PUBLIC CAMPUS LEADERBOARD AGGREGATION VIEW (SECURITY INVOKER)
-- ------------------------------------------------------------------------------
DROP VIEW IF EXISTS public.campus_leaderboard_view CASCADE;

CREATE VIEW public.campus_leaderboard_view
WITH (security_invoker = true)
AS
WITH completed_participant_matches AS (
  SELECT
    mp.player_id,
    mp.match_id,
    mp.outcome,
    mp.solve_time_ms,
    mp.rating_after,
    m.completed_at,
    row_number() OVER (
      PARTITION BY mp.player_id
      ORDER BY m.completed_at DESC, m.id DESC
    ) AS recency_rn
  FROM public.arena_match_participants mp
  INNER JOIN public.arena_matches m
    ON m.id = mp.match_id
  WHERE m.status = 'completed'
    AND m.completed_at IS NOT NULL
    AND mp.outcome IN ('win', 'loss', 'draw')
),
player_non_win_cutoff AS (
  SELECT
    player_id,
    MIN(recency_rn) AS first_non_win_rn
  FROM completed_participant_matches
  WHERE outcome <> 'win'
  GROUP BY player_id
),
player_match_agg AS (
  SELECT
    cpm.player_id,
    COUNT(*)::integer AS completed_matches,
    COUNT(*) FILTER (WHERE cpm.outcome = 'win')::integer AS wins,
    COUNT(*) FILTER (WHERE cpm.outcome = 'loss')::integer AS losses,
    COUNT(*) FILTER (WHERE cpm.outcome = 'draw')::integer AS draws,
    ROUND(
      (COUNT(*) FILTER (WHERE cpm.outcome = 'win')::numeric / NULLIF(COUNT(*)::numeric, 0)) * 100.0,
      1
    ) AS win_rate,
    COUNT(*) FILTER (
      WHERE cpm.outcome = 'win'
        AND cpm.recency_rn < COALESCE(pnw.first_non_win_rn, 2147483647)
    )::integer AS current_streak,
    AVG(cpm.solve_time_ms) FILTER (
      WHERE cpm.outcome = 'win' AND cpm.solve_time_ms IS NOT NULL
    ) AS avg_win_solve_time_ms,
    MAX(cpm.completed_at) AS last_match_at
  FROM completed_participant_matches cpm
  LEFT JOIN player_non_win_cutoff pnw
    ON pnw.player_id = cpm.player_id
  GROUP BY cpm.player_id
),
player_elo_agg AS (
  SELECT
    eh.player_id,
    (
      ARRAY_AGG(eh.rating_after ORDER BY eh.recorded_at DESC, eh.id DESC)
    )[1] AS current_elo,
    MAX(eh.rating_after)::integer AS highest_elo
  FROM public.arena_elo_history eh
  INNER JOIN public.arena_matches m
    ON m.id = eh.match_id
  WHERE m.status = 'completed'
  GROUP BY eh.player_id
),
base_players AS (
  SELECT
    p.id AS player_id,
    p.full_name,
    p.username,
    p.avatar_url,
    p.university,
    p.created_at,
    COALESCE(pma.completed_matches, 0) AS completed_matches,
    COALESCE(pma.wins, 0) AS wins,
    COALESCE(pma.losses, 0) AS losses,
    COALESCE(pma.draws, 0) AS draws,
    pma.win_rate,
    CASE
      WHEN COALESCE(pma.completed_matches, 0) > 0 THEN pea.current_elo
      ELSE NULL
    END AS current_elo,
    CASE
      WHEN COALESCE(pma.completed_matches, 0) > 0 THEN pea.highest_elo
      ELSE NULL
    END AS highest_elo,
    COALESCE(pma.current_streak, 0) AS current_streak,
    pma.avg_win_solve_time_ms,
    pma.last_match_at,
    (COALESCE(pma.completed_matches, 0) > 0 AND pea.current_elo IS NOT NULL) AS is_ranked
  FROM public.profiles p
  LEFT JOIN player_match_agg pma
    ON pma.player_id = p.id
  LEFT JOIN player_elo_agg pea
    ON pea.player_id = p.id
),
ranked_players AS (
  SELECT
    bp.*,
    CASE
      WHEN bp.is_ranked THEN
        ROW_NUMBER() OVER (
          PARTITION BY bp.is_ranked
          ORDER BY
            bp.current_elo DESC,
            bp.wins DESC,
            COALESCE(bp.win_rate, 0) DESC,
            bp.completed_matches DESC,
            lower(bp.full_name) ASC,
            bp.player_id ASC
        )::integer
      ELSE NULL
    END AS competitive_rank
  FROM base_players bp
)
SELECT
  rp.player_id,
  rp.full_name,
  rp.username,
  rp.avatar_url,
  rp.university,
  rp.completed_matches,
  rp.wins,
  rp.losses,
  rp.draws,
  rp.win_rate,
  rp.current_elo,
  rp.highest_elo,
  rp.current_streak,
  rp.is_ranked,
  rp.competitive_rank,
  CASE
    WHEN NOT rp.is_ranked THEN NULL
    WHEN rp.competitive_rank = 1 THEN 'Champion'
    WHEN rp.current_streak >= 3 THEN 'Winning Streak'
    WHEN rp.wins >= 3 AND rp.avg_win_solve_time_ms IS NOT NULL AND rp.avg_win_solve_time_ms <= 60000 THEN 'Speed Demon'
    ELSE NULL
  END AS badge,
  rp.last_match_at,
  rp.created_at
FROM ranked_players rp;

GRANT SELECT ON public.campus_leaderboard_view TO anon, authenticated;

-- 9. LEADERBOARD RPC WITH SERVER-SIDE FILTERING & SEARCH
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_campus_leaderboard(
  p_filter text DEFAULT 'all',
  p_search text DEFAULT ''
)
RETURNS TABLE (
  player_id uuid,
  full_name text,
  username text,
  avatar_url text,
  university text,
  completed_matches integer,
  wins integer,
  losses integer,
  draws integer,
  win_rate numeric,
  current_elo integer,
  highest_elo integer,
  current_streak integer,
  is_ranked boolean,
  competitive_rank integer,
  badge text,
  last_match_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    v.player_id,
    v.full_name,
    v.username,
    v.avatar_url,
    v.university,
    v.completed_matches,
    v.wins,
    v.losses,
    v.draws,
    v.win_rate,
    v.current_elo,
    v.highest_elo,
    v.current_streak,
    v.is_ranked,
    v.competitive_rank,
    v.badge,
    v.last_match_at,
    v.created_at
  FROM public.campus_leaderboard_view v
  WHERE
    (
      p_filter IS NULL
      OR p_filter = 'all'
      OR (p_filter = 'mru' AND lower(COALESCE(v.university, '')) LIKE '%malla reddy%')
      OR (p_filter = 'top' AND v.is_ranked = true)
    )
    AND (
      p_search IS NULL
      OR length(trim(p_search)) = 0
      OR lower(v.full_name) LIKE '%' || lower(trim(p_search)) || '%'
      OR lower(COALESCE(v.username, '')) LIKE '%' || lower(trim(p_search)) || '%'
      OR lower(COALESCE(v.university, '')) LIKE '%' || lower(trim(p_search)) || '%'
    )
  ORDER BY
    v.is_ranked DESC,
    v.competitive_rank ASC NULLS LAST,
    lower(v.full_name) ASC,
    v.player_id ASC
  LIMIT CASE WHEN p_filter = 'top' THEN 3 ELSE 500 END;
$$;

GRANT EXECUTE ON FUNCTION public.get_campus_leaderboard(text, text) TO anon, authenticated;

-- 10. REFRESH SCHEMA CACHE
-- ------------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';
