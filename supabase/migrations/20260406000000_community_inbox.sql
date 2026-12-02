-- ==============================================================================
-- HackhIt — Phase 10, Step 10.1: Community Direct Messaging Inbox Migration
-- Version: 20260406000000
-- Description:
--   1. Creates `public.conversations` (supporting 'direct' and 'group' types),
--      `public.conversation_participants`, and `public.messages`.
--   2. Enforces strict Row-Level Security (RLS) so ONLY authenticated
--      conversation participants can read/send messages; prevents arbitrary
--      self-joining, sender impersonation, and public exposure.
--   3. Adds canonical `direct_pair_key` + `get_or_create_direct_conversation`
--      RPC to guarantee unique 1:1 conversations without race conditions.
--   4. Adds `get_my_inbox_conversations` and `mark_conversation_read` RPCs,
--      message preview/unread trigger, performance indexes, and Realtime pub.
-- Safe and repeatable: Idempotent operations, preserves all existing tables/data.
-- ==============================================================================

-- 1. CONVERSATIONS TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL DEFAULT 'direct' CHECK (type IN ('direct', 'group')),
  title text,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  direct_pair_key text UNIQUE,
  last_message_at timestamptz,
  last_message_preview text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_direct_pair_key_for_type CHECK (
    (type = 'direct' AND direct_pair_key IS NOT NULL)
    OR (type = 'group' AND direct_pair_key IS NULL)
  )
);

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

-- 2. CONVERSATION PARTICIPANTS TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  last_read_at timestamptz NOT NULL DEFAULT now(),
  joined_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_conversation_participant UNIQUE (conversation_id, user_id)
);

ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;

-- 3. MESSAGES TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (
    char_length(trim(content)) > 0
    AND char_length(content) <= 4000
  ),
  client_nonce text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

-- 4. PERFORMANCE & IDEMPOTENCY INDEXES
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_conversations_last_message_at
  ON public.conversations (last_message_at DESC NULLS LAST, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversation_participants_user
  ON public.conversation_participants (user_id, conversation_id);

CREATE INDEX IF NOT EXISTS idx_conversation_participants_conv
  ON public.conversation_participants (conversation_id, user_id);

CREATE INDEX IF NOT EXISTS idx_messages_conv_created
  ON public.messages (conversation_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_messages_sender
  ON public.messages (sender_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_idempotency
  ON public.messages (conversation_id, sender_id, client_nonce)
  WHERE client_nonce IS NOT NULL;

-- 5. SECURITY HELPER (AVOIDS RECURSIVE RLS ON CONVERSATION_PARTICIPANTS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_conversation_participant(
  p_conversation_id uuid,
  p_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_user_id IS NULL OR p_conversation_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.conversation_participants cp
      WHERE cp.conversation_id = p_conversation_id
        AND cp.user_id = p_user_id
    )
  END;
$$;

-- 6. ROW-LEVEL SECURITY POLICIES
-- ------------------------------------------------------------------------------
-- Conversations: Only authenticated participants may read or update
DROP POLICY IF EXISTS "Participants can view their conversations" ON public.conversations;
CREATE POLICY "Participants can view their conversations"
  ON public.conversations FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND public.is_conversation_participant(id, auth.uid())
  );

DROP POLICY IF EXISTS "Participants can update their conversations" ON public.conversations;
CREATE POLICY "Participants can update their conversations"
  ON public.conversations FOR UPDATE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND public.is_conversation_participant(id, auth.uid())
  )
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND public.is_conversation_participant(id, auth.uid())
  );

-- Note: Direct client INSERT on conversations & conversation_participants is intentionally
-- omitted; 1:1 conversations are created exclusively via `get_or_create_direct_conversation`
-- so users can never add themselves to arbitrary private conversations.

-- Conversation Participants: Only participants of a conversation can read its roster
DROP POLICY IF EXISTS "Participants can view conversation roster" ON public.conversation_participants;
CREATE POLICY "Participants can view conversation roster"
  ON public.conversation_participants FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND public.is_conversation_participant(conversation_id, auth.uid())
  );

-- Conversation Participants: Users can only update their own read pointer (last_read_at)
DROP POLICY IF EXISTS "Participants can update own read state" ON public.conversation_participants;
CREATE POLICY "Participants can update own read state"
  ON public.conversation_participants FOR UPDATE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND public.is_conversation_participant(conversation_id, auth.uid())
  )
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND public.is_conversation_participant(conversation_id, auth.uid())
  );

-- Messages: Only authenticated participants can read messages in their conversations
DROP POLICY IF EXISTS "Participants can read conversation messages" ON public.messages;
CREATE POLICY "Participants can read conversation messages"
  ON public.messages FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND public.is_conversation_participant(conversation_id, auth.uid())
  );

-- Messages: Only authenticated participants can send messages as themselves
DROP POLICY IF EXISTS "Participants can send messages as themselves" ON public.messages;
CREATE POLICY "Participants can send messages as themselves"
  ON public.messages FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = sender_id
    AND public.is_conversation_participant(conversation_id, auth.uid())
  );

-- 7. TRIGGERS FOR CONVERSATION METADATA & TIMESTAMPS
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

  -- Mark sender's own read pointer up to the message timestamp
  UPDATE public.conversation_participants
  SET last_read_at = GREATEST(last_read_at, NEW.created_at)
  WHERE conversation_id = NEW.conversation_id
    AND user_id = NEW.sender_id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_messages_after_insert ON public.messages;
CREATE TRIGGER tr_messages_after_insert
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_inbox_message();

-- 8. RPC: CREATE OR GET A 1:1 DIRECT CONVERSATION ATOMICALLY
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_or_create_direct_conversation(p_other_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_pair_key text;
  v_conv_id uuid;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required to start a conversation';
  END IF;

  IF p_other_user_id IS NULL THEN
    RAISE EXCEPTION 'Target student ID is required';
  END IF;

  IF p_other_user_id = v_me THEN
    RAISE EXCEPTION 'Cannot start a direct conversation with yourself';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_me) THEN
    RAISE EXCEPTION 'Current user profile not initialized';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_other_user_id) THEN
    RAISE EXCEPTION 'Target student profile does not exist';
  END IF;

  v_pair_key := CASE
    WHEN v_me::text < p_other_user_id::text
      THEN v_me::text || ':' || p_other_user_id::text
    ELSE p_other_user_id::text || ':' || v_me::text
  END;

  -- Serialize concurrent 1:1 creation for the same pair
  PERFORM pg_advisory_xact_lock(hashtext('direct_conv:' || v_pair_key));

  SELECT id INTO v_conv_id
  FROM public.conversations
  WHERE direct_pair_key = v_pair_key
  LIMIT 1;

  IF v_conv_id IS NULL THEN
    INSERT INTO public.conversations (type, created_by, direct_pair_key)
    VALUES ('direct', v_me, v_pair_key)
    RETURNING id INTO v_conv_id;

    INSERT INTO public.conversation_participants (conversation_id, user_id, role)
    VALUES
      (v_conv_id, v_me, 'member'),
      (v_conv_id, p_other_user_id, 'member')
    ON CONFLICT (conversation_id, user_id) DO NOTHING;
  END IF;

  RETURN v_conv_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_or_create_direct_conversation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_or_create_direct_conversation(uuid) TO authenticated;

-- 9. RPC: MARK CONVERSATION AS READ
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_conversation_read(p_conversation_id uuid)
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
  SET last_read_at = now()
  WHERE conversation_id = p_conversation_id
    AND user_id = v_me;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_conversation_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_conversation_read(uuid) TO authenticated;

-- 10. RPC: FETCH INBOX CONVERSATIONS WITH OTHER PARTICIPANT & UNREAD COUNTS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_inbox_conversations()
RETURNS TABLE (
  conversation_id uuid,
  type text,
  title text,
  last_message_at timestamptz,
  last_message_preview text,
  created_at timestamptz,
  last_read_at timestamptz,
  unread_count integer,
  other_user_id uuid,
  other_full_name text,
  other_avatar_url text,
  other_university text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    c.id AS conversation_id,
    c.type,
    c.title,
    c.last_message_at,
    c.last_message_preview,
    c.created_at,
    my_cp.last_read_at,
    (
      SELECT COUNT(*)::integer
      FROM public.messages m
      WHERE m.conversation_id = c.id
        AND m.sender_id <> auth.uid()
        AND m.created_at > my_cp.last_read_at
    ) AS unread_count,
    peer.id AS other_user_id,
    peer.full_name AS other_full_name,
    peer.avatar_url AS other_avatar_url,
    peer.university AS other_university
  FROM public.conversations c
  INNER JOIN public.conversation_participants my_cp
    ON my_cp.conversation_id = c.id
    AND my_cp.user_id = auth.uid()
  LEFT JOIN LATERAL (
    SELECT p.id, p.full_name, p.avatar_url, p.university
    FROM public.conversation_participants other_cp
    INNER JOIN public.profiles p
      ON p.id = other_cp.user_id
    WHERE other_cp.conversation_id = c.id
      AND other_cp.user_id <> auth.uid()
    ORDER BY other_cp.joined_at ASC
    LIMIT 1
  ) peer ON c.type = 'direct'
  ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id ASC;
$$;

REVOKE ALL ON FUNCTION public.get_my_inbox_conversations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_inbox_conversations() TO authenticated;

-- 11. ENABLE SUPABASE REALTIME PUBLICATION (IF AVAILABLE)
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

-- 12. REFRESH POSTGREST SCHEMA CACHE
-- ------------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';
