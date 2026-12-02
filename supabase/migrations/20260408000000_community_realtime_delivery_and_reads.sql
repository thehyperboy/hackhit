-- ==============================================================================
-- HackhIt — Phase 10, Step 10.3: Real-Time Messaging, Delivery & Read Receipts
-- Version: 20260408000000
-- Prerequisites:
--   - 20260406000000_community_inbox.sql
--   - 20260407000000_community_group_conversations.sql
-- Description:
--   1. Adds `last_delivered_at` and `updated_at` on `public.conversation_participants`
--      so delivery vs read states are tracked accurately per participant without
--      marking messages delivered/read merely because they were inserted.
--   2. Updates `handle_new_inbox_message()` so incoming messages notify participants'
--      filtered Realtime subscriptions (`conversation_participants.updated_at`)
--      without altering any recipient's `last_delivered_at` or `last_read_at`.
--   3. Protects monotonic read/delivery timestamps in `protect_participant_role()`.
--   4. Adds RPCs:
--      - `acknowledge_conversation_delivered(p_conversation_id uuid)`
--      - `acknowledge_inbox_delivery(p_conversation_ids uuid[])`
--      - `get_conversation_receipts(p_conversation_id uuid)`
--      - Updated `mark_conversation_read(p_conversation_id uuid)`
--   5. Adds strict `realtime.messages` RLS policies so only authenticated
--      conversation participants can subscribe to or broadcast ephemeral typing
--      on `'conversation:<id>'`, and only authenticated users can join `'presence:campus'`.
-- Safe and repeatable: Idempotent operations, preserves all existing data/RLS.
-- ==============================================================================

-- 1. EXTEND CONVERSATION PARTICIPANTS FOR DELIVERY TRACKING & REALTIME SYNC
-- ------------------------------------------------------------------------------
ALTER TABLE public.conversation_participants
  ADD COLUMN IF NOT EXISTS last_delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_conversation_participants_user_updated
  ON public.conversation_participants (user_id, updated_at DESC);

-- 2. MONOTONIC TIMESTAMP & ROLE PROTECTION TRIGGER
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_participant_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
     AND current_setting('app.allow_role_change', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Only group administration actions can change participant roles';
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.joined_at IS DISTINCT FROM OLD.joined_at THEN
    RAISE EXCEPTION 'Participant identity and join timestamp cannot be altered';
  END IF;

  -- Keep read and delivery watermarks monotonic so history cannot be unread/spoofed backwards
  IF OLD.last_read_at IS NOT NULL AND NEW.last_read_at < OLD.last_read_at THEN
    NEW.last_read_at := OLD.last_read_at;
  END IF;

  IF OLD.last_delivered_at IS NOT NULL AND (
    NEW.last_delivered_at IS NULL OR NEW.last_delivered_at < OLD.last_delivered_at
  ) THEN
    NEW.last_delivered_at := OLD.last_delivered_at;
  END IF;

  NEW.updated_at := COALESCE(NEW.updated_at, now());
  RETURN NEW;
END;
$$;

-- 3. MESSAGE INSERT TRIGGER: PRESERVE RECIPIENT UNREAD/DELIVERY STATE & NOTIFY
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_inbox_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.conversations
  SET
    last_message_at = NEW.created_at,
    last_message_preview = left(regexp_replace(trim(NEW.content), E'\\s+', ' ', 'g'), 140),
    updated_at = NEW.created_at
  WHERE id = NEW.conversation_id;

  -- Only the sender's own watermarks advance on send.
  -- Recipients MUST NOT be marked delivered or read merely because a message was sent.
  UPDATE public.conversation_participants
  SET
    last_read_at = GREATEST(last_read_at, NEW.created_at),
    last_delivered_at = GREATEST(COALESCE(last_delivered_at, joined_at), NEW.created_at),
    updated_at = NEW.created_at
  WHERE conversation_id = NEW.conversation_id
    AND user_id = NEW.sender_id;

  -- Touch recipients' `updated_at` so their user-scoped `conversation_participants`
  -- Realtime filter receives live inbox unread notifications without touching
  -- `last_delivered_at` or `last_read_at`.
  UPDATE public.conversation_participants
  SET updated_at = NEW.created_at
  WHERE conversation_id = NEW.conversation_id
    AND user_id <> NEW.sender_id;

  RETURN NEW;
END;
$$;

-- 4. DELIVERY & READ RECEIPT RPCS (STRICTLY SCOPED TO auth.uid())
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acknowledge_conversation_delivered(
  p_conversation_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_conversation_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.conversation_participants
  SET
    last_delivered_at = GREATEST(COALESCE(last_delivered_at, joined_at), now()),
    updated_at = now()
  WHERE conversation_id = p_conversation_id
    AND user_id = v_me;
END;
$$;

REVOKE ALL ON FUNCTION public.acknowledge_conversation_delivered(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.acknowledge_conversation_delivered(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.acknowledge_inbox_delivery(
  p_conversation_ids uuid[] DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.conversation_participants
  SET
    last_delivered_at = GREATEST(COALESCE(last_delivered_at, joined_at), now()),
    updated_at = now()
  WHERE user_id = v_me
    AND (
      p_conversation_ids IS NULL
      OR conversation_id = ANY(p_conversation_ids)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.acknowledge_inbox_delivery(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.acknowledge_inbox_delivery(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_conversation_read(p_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_now timestamptz := now();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.conversation_participants
  SET
    last_delivered_at = GREATEST(COALESCE(last_delivered_at, joined_at), v_now),
    last_read_at = GREATEST(last_read_at, v_now),
    updated_at = v_now
  WHERE conversation_id = p_conversation_id
    AND user_id = v_me;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_conversation_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_conversation_read(uuid) TO authenticated;

-- 5. PER-PARTICIPANT RECEIPTS RPC FOR ACTIVE CONVERSATION (DIRECT & GROUP)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_conversation_receipts(p_conversation_id uuid)
RETURNS TABLE (
  user_id uuid,
  full_name text,
  avatar_url text,
  last_delivered_at timestamptz,
  last_read_at timestamptz,
  joined_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_conversation_participant(p_conversation_id, auth.uid()) THEN
    RAISE EXCEPTION 'Only conversation participants can read message delivery receipts';
  END IF;

  RETURN QUERY
  SELECT
    p.id AS user_id,
    p.full_name,
    p.avatar_url,
    cp.last_delivered_at,
    cp.last_read_at,
    cp.joined_at
  FROM public.conversation_participants cp
  INNER JOIN public.profiles p
    ON p.id = cp.user_id
  WHERE cp.conversation_id = p_conversation_id
  ORDER BY cp.joined_at ASC, p.full_name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_conversation_receipts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_conversation_receipts(uuid) TO authenticated;

-- 6. REALTIME AUTHORIZATION RLS ON `realtime.messages` (PRIVATE CHANNELS)
-- ------------------------------------------------------------------------------
-- Protects private Broadcast (typing indicators) and Presence channels so:
--   - Only authenticated users can join/track presence on `'presence:campus'`
--   - Only actual conversation participants can listen/broadcast on `'conversation:<id>'`
-- Note: Do NOT alter table ownership/RLS on `realtime.messages` itself (already enabled).
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NOT NULL THEN
    BEGIN
      DROP POLICY IF EXISTS "HackhIt authenticated campus presence read" ON realtime.messages;
      CREATE POLICY "HackhIt authenticated campus presence read"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          auth.uid() IS NOT NULL
          AND realtime.topic() = 'presence:campus'
          AND extension = 'presence'
        );

      DROP POLICY IF EXISTS "HackhIt authenticated campus presence write" ON realtime.messages;
      CREATE POLICY "HackhIt authenticated campus presence write"
        ON realtime.messages
        FOR INSERT
        TO authenticated
        WITH CHECK (
          auth.uid() IS NOT NULL
          AND realtime.topic() = 'presence:campus'
          AND extension = 'presence'
        );

      DROP POLICY IF EXISTS "HackhIt participants conversation realtime read" ON realtime.messages;
      CREATE POLICY "HackhIt participants conversation realtime read"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          auth.uid() IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.conversation_participants cp
            WHERE cp.user_id = auth.uid()
              AND ('conversation:' || cp.conversation_id::text) = realtime.topic()
          )
        );

      DROP POLICY IF EXISTS "HackhIt participants conversation realtime write" ON realtime.messages;
      CREATE POLICY "HackhIt participants conversation realtime write"
        ON realtime.messages
        FOR INSERT
        TO authenticated
        WITH CHECK (
          auth.uid() IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.conversation_participants cp
            WHERE cp.user_id = auth.uid()
              AND ('conversation:' || cp.conversation_id::text) = realtime.topic()
          )
        );
    EXCEPTION
      WHEN insufficient_privilege OR undefined_table THEN
        RAISE NOTICE 'Skipping realtime.messages policies due to environment privileges';
    END;
  END IF;
END $$;

-- 7. ENSURE TABLES ARE REGISTERED IN SUPABASE_REALTIME PUBLICATION
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.conversations;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_participants;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

-- 8. REFRESH POSTGREST SCHEMA CACHE
-- ------------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';
