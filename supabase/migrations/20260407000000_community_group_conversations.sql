-- ==============================================================================
-- HackhIt — Phase 10, Step 10.2: Group Conversations & Management Migration
-- Version: 20260407000000
-- Prerequisites: 20260406000000_community_inbox.sql
-- Description:
--   1. Reuses `public.conversations`, `public.conversation_participants`, and
--      `public.messages`; adds `avatar_url` to `public.conversations` for group icons.
--   2. Adds strict role-protection & admin helpers (`is_group_admin`,
--      `can_read_conversation_message`, `protect_participant_role`).
--   3. Enforces pre-join message isolation for groups (`messages.created_at >= cp.joined_at`),
--      admin-only group edits/member changes, and prevents non-members or self-promotion.
--   4. Adds atomic RPCs:
--      - `create_group_conversation`
--      - `rename_group_conversation`
--      - `update_group_avatar`
--      - `get_group_members`
--      - `add_group_members`
--      - `remove_group_member`
--      - `transfer_group_admin`
--      - `leave_group_conversation`
--      - Updated `get_my_inbox_conversations` returning group metadata & pre-join-safe previews.
-- Safe and repeatable: Idempotent operations, preserves all existing 1:1 chats/messages.
-- ==============================================================================

-- 1. EXTEND CONVERSATIONS WITH GROUP AVATAR URL
-- ------------------------------------------------------------------------------
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS avatar_url text;

-- 2. SECURITY HELPERS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_group_admin(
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
      FROM public.conversations c
      INNER JOIN public.conversation_participants cp
        ON cp.conversation_id = c.id
      WHERE c.id = p_conversation_id
        AND c.type = 'group'
        AND cp.user_id = p_user_id
        AND cp.role = 'admin'
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.can_read_conversation_message(
  p_conversation_id uuid,
  p_message_created_at timestamptz,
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
      FROM public.conversations c
      INNER JOIN public.conversation_participants cp
        ON cp.conversation_id = c.id
      WHERE c.id = p_conversation_id
        AND cp.user_id = p_user_id
        AND (
          c.type = 'direct'
          OR p_message_created_at >= cp.joined_at
        )
    )
  END;
$$;

-- Prevent arbitrary role self-promotion via direct table UPDATE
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

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_protect_participant_role ON public.conversation_participants;
CREATE TRIGGER tr_protect_participant_role
  BEFORE UPDATE ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION public.protect_participant_role();

-- 3. UPDATED ROW-LEVEL SECURITY POLICIES FOR GROUP GOVERNANCE & ISOLATION
-- ------------------------------------------------------------------------------
-- Conversations UPDATE:
-- Direct chats remain updatable by participants; Group chats are strictly admin-only.
DROP POLICY IF EXISTS "Participants can update their conversations" ON public.conversations;
CREATE POLICY "Participants can update their conversations"
  ON public.conversations FOR UPDATE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND (
      (type = 'direct' AND public.is_conversation_participant(id, auth.uid()))
      OR (type = 'group' AND public.is_group_admin(id, auth.uid()))
    )
  )
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND (
      (type = 'direct' AND public.is_conversation_participant(id, auth.uid()))
      OR (type = 'group' AND public.is_group_admin(id, auth.uid()))
    )
  );

-- Conversation Participants INSERT:
-- Admins can add ordinary members ('member') to group conversations they administer.
-- Users cannot add themselves to arbitrary chats or bypass role rules.
DROP POLICY IF EXISTS "Admins can add group members" ON public.conversation_participants;
CREATE POLICY "Admins can add group members"
  ON public.conversation_participants FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND role = 'member'
    AND public.is_group_admin(conversation_id, auth.uid())
  );

-- Conversation Participants DELETE:
-- Admins can remove non-admin members; ordinary members can leave (delete own row).
-- Admins departing must go through `leave_group_conversation` so ownership transfers safely.
DROP POLICY IF EXISTS "Authorized group member removal" ON public.conversation_participants;
CREATE POLICY "Authorized group member removal"
  ON public.conversation_participants FOR DELETE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = conversation_id
        AND c.type = 'group'
    )
    AND (
      (
        auth.uid() = user_id
        AND role = 'member'
      )
      OR (
        auth.uid() <> user_id
        AND role <> 'admin'
        AND public.is_group_admin(conversation_id, auth.uid())
      )
    )
  );

-- Messages SELECT:
-- Preserves 1:1 access while strictly hiding pre-join group messages from new members.
DROP POLICY IF EXISTS "Participants can read conversation messages" ON public.messages;
CREATE POLICY "Participants can read conversation messages"
  ON public.messages FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND public.can_read_conversation_message(conversation_id, created_at, auth.uid())
  );

-- 4. RPC: CREATE A GROUP CONVERSATION ATOMICALLY
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_group_conversation(
  p_title text,
  p_member_ids uuid[],
  p_avatar_url text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_clean_title text;
  v_clean_avatar text;
  v_valid_members uuid[];
  v_conv_id uuid;
  v_member_id uuid;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a group conversation';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_me) THEN
    RAISE EXCEPTION 'Current student profile not initialized';
  END IF;

  v_clean_title := regexp_replace(trim(COALESCE(p_title, '')), E'\\s+', ' ', 'g');
  IF char_length(v_clean_title) < 1 OR char_length(v_clean_title) > 80 THEN
    RAISE EXCEPTION 'Group name must be between 1 and 80 characters';
  END IF;

  v_clean_avatar := NULLIF(trim(COALESCE(p_avatar_url, '')), '');

  SELECT COALESCE(array_agg(DISTINCT p.id), '{}'::uuid[])
  INTO v_valid_members
  FROM unnest(COALESCE(p_member_ids, '{}'::uuid[])) AS raw_id
  INNER JOIN public.profiles p
    ON p.id = raw_id
  WHERE raw_id IS NOT NULL
    AND raw_id <> v_me;

  IF COALESCE(array_length(v_valid_members, 1), 0) < 1 THEN
    RAISE EXCEPTION 'Select at least one other registered student to create a group';
  END IF;

  INSERT INTO public.conversations (
    type,
    title,
    avatar_url,
    created_by,
    direct_pair_key
  )
  VALUES (
    'group',
    v_clean_title,
    v_clean_avatar,
    v_me,
    NULL
  )
  RETURNING id INTO v_conv_id;

  -- Add creator as group administrator
  INSERT INTO public.conversation_participants (conversation_id, user_id, role)
  VALUES (v_conv_id, v_me, 'admin')
  ON CONFLICT (conversation_id, user_id) DO NOTHING;

  -- Add selected students as ordinary members
  FOREACH v_member_id IN ARRAY v_valid_members LOOP
    INSERT INTO public.conversation_participants (conversation_id, user_id, role)
    VALUES (v_conv_id, v_member_id, 'member')
    ON CONFLICT (conversation_id, user_id) DO NOTHING;
  END LOOP;

  RETURN v_conv_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_group_conversation(text, uuid[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_group_conversation(text, uuid[], text) TO authenticated;

-- 5. RPC: RENAME GROUP CONVERSATION (ADMIN ONLY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rename_group_conversation(
  p_conversation_id uuid,
  p_title text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_clean_title text;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_group_admin(p_conversation_id, v_me) THEN
    RAISE EXCEPTION 'Only group administrators can rename this group';
  END IF;

  v_clean_title := regexp_replace(trim(COALESCE(p_title, '')), E'\\s+', ' ', 'g');
  IF char_length(v_clean_title) < 1 OR char_length(v_clean_title) > 80 THEN
    RAISE EXCEPTION 'Group name must be between 1 and 80 characters';
  END IF;

  UPDATE public.conversations
  SET
    title = v_clean_title,
    updated_at = now()
  WHERE id = p_conversation_id
    AND type = 'group';
END;
$$;

REVOKE ALL ON FUNCTION public.rename_group_conversation(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rename_group_conversation(uuid, text) TO authenticated;

-- 6. RPC: UPDATE GROUP AVATAR IMAGE (ADMIN ONLY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_group_avatar(
  p_conversation_id uuid,
  p_avatar_url text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_group_admin(p_conversation_id, v_me) THEN
    RAISE EXCEPTION 'Only group administrators can update the group image';
  END IF;

  UPDATE public.conversations
  SET
    avatar_url = NULLIF(trim(COALESCE(p_avatar_url, '')), ''),
    updated_at = now()
  WHERE id = p_conversation_id
    AND type = 'group';
END;
$$;

REVOKE ALL ON FUNCTION public.update_group_avatar(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_group_avatar(uuid, text) TO authenticated;

-- 7. RPC: VIEW GROUP MEMBERS (PARTICIPANTS ONLY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_group_members(p_conversation_id uuid)
RETURNS TABLE (
  user_id uuid,
  full_name text,
  avatar_url text,
  university text,
  role text,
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
    RAISE EXCEPTION 'Only group participants can view member details';
  END IF;

  RETURN QUERY
  SELECT
    p.id AS user_id,
    p.full_name,
    p.avatar_url,
    p.university,
    cp.role,
    cp.joined_at
  FROM public.conversation_participants cp
  INNER JOIN public.profiles p
    ON p.id = cp.user_id
  INNER JOIN public.conversations c
    ON c.id = cp.conversation_id
  WHERE cp.conversation_id = p_conversation_id
    AND c.type = 'group'
  ORDER BY
    CASE WHEN cp.role = 'admin' THEN 0 ELSE 1 END ASC,
    cp.joined_at ASC,
    p.full_name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_group_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_group_members(uuid) TO authenticated;

-- 8. RPC: ADD GROUP MEMBERS (ADMIN ONLY, DEDUPLICATED, PRE-JOIN ISOLATED)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.add_group_members(
  p_conversation_id uuid,
  p_member_ids uuid[]
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_valid_members uuid[];
  v_member_id uuid;
  v_added_count integer := 0;
  v_row_count integer := 0;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_group_admin(p_conversation_id, v_me) THEN
    RAISE EXCEPTION 'Only group administrators can add members';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT p.id), '{}'::uuid[])
  INTO v_valid_members
  FROM unnest(COALESCE(p_member_ids, '{}'::uuid[])) AS raw_id
  INNER JOIN public.profiles p
    ON p.id = raw_id
  WHERE raw_id IS NOT NULL;

  FOREACH v_member_id IN ARRAY v_valid_members LOOP
    INSERT INTO public.conversation_participants (
      conversation_id,
      user_id,
      role,
      joined_at,
      last_read_at
    )
    VALUES (
      p_conversation_id,
      v_member_id,
      'member',
      now(),
      now()
    )
    ON CONFLICT (conversation_id, user_id) DO NOTHING;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_added_count := v_added_count + v_row_count;
  END LOOP;

  IF v_added_count > 0 THEN
    UPDATE public.conversations
    SET updated_at = now()
    WHERE id = p_conversation_id;
  END IF;

  RETURN v_added_count;
END;
$$;

REVOKE ALL ON FUNCTION public.add_group_members(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_group_members(uuid, uuid[]) TO authenticated;

-- 9. RPC: REMOVE GROUP MEMBER (ADMIN ONLY, CANNOT REMOVE ADMINS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_group_member(
  p_conversation_id uuid,
  p_target_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_target_role text;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_group_admin(p_conversation_id, v_me) THEN
    RAISE EXCEPTION 'Only group administrators can remove members';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target student ID is required';
  END IF;

  IF p_target_user_id = v_me THEN
    RAISE EXCEPTION 'Use leave group to depart from the group';
  END IF;

  SELECT cp.role INTO v_target_role
  FROM public.conversation_participants cp
  WHERE cp.conversation_id = p_conversation_id
    AND cp.user_id = p_target_user_id;

  IF v_target_role IS NULL THEN
    RAISE EXCEPTION 'Selected student is not a member of this group';
  END IF;

  IF v_target_role = 'admin' THEN
    RAISE EXCEPTION 'Cannot remove another group administrator';
  END IF;

  DELETE FROM public.conversation_participants
  WHERE conversation_id = p_conversation_id
    AND user_id = p_target_user_id;

  UPDATE public.conversations
  SET updated_at = now()
  WHERE id = p_conversation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_group_member(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_group_member(uuid, uuid) TO authenticated;

-- 10. RPC: TRANSFER GROUP OWNERSHIP (ADMIN ONLY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transfer_group_admin(
  p_conversation_id uuid,
  p_new_admin_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_group_admin(p_conversation_id, v_me) THEN
    RAISE EXCEPTION 'Only a group administrator can transfer group ownership';
  END IF;

  IF p_new_admin_id IS NULL OR p_new_admin_id = v_me THEN
    RAISE EXCEPTION 'Choose another current group member to become administrator';
  END IF;

  IF NOT public.is_conversation_participant(p_conversation_id, p_new_admin_id) THEN
    RAISE EXCEPTION 'Target student must be a current member of this group';
  END IF;

  PERFORM set_config('app.allow_role_change', 'true', true);

  UPDATE public.conversation_participants
  SET role = 'admin'
  WHERE conversation_id = p_conversation_id
    AND user_id = p_new_admin_id;

  UPDATE public.conversation_participants
  SET role = 'member'
  WHERE conversation_id = p_conversation_id
    AND user_id = v_me;

  UPDATE public.conversations
  SET updated_at = now()
  WHERE id = p_conversation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.transfer_group_admin(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transfer_group_admin(uuid, uuid) TO authenticated;

-- 11. RPC: LEAVE GROUP SAFELY (AUTOMATIC OWNERSHIP TRANSFER ON ADMIN DEPARTURE)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.leave_group_conversation(
  p_conversation_id uuid,
  p_next_admin_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_conv_type text;
  v_my_role text;
  v_other_admin_count integer := 0;
  v_successor_id uuid;
  v_remaining_count integer := 0;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT c.type INTO v_conv_type
  FROM public.conversations c
  WHERE c.id = p_conversation_id;

  IF v_conv_type IS NULL THEN
    RAISE EXCEPTION 'Conversation not found';
  END IF;

  IF v_conv_type <> 'group' THEN
    RAISE EXCEPTION 'Only group conversations can be left';
  END IF;

  SELECT cp.role INTO v_my_role
  FROM public.conversation_participants cp
  WHERE cp.conversation_id = p_conversation_id
    AND cp.user_id = v_me;

  IF v_my_role IS NULL THEN
    RAISE EXCEPTION 'You are not a member of this group';
  END IF;

  IF v_my_role = 'admin' THEN
    SELECT COUNT(*)::integer INTO v_other_admin_count
    FROM public.conversation_participants cp
    WHERE cp.conversation_id = p_conversation_id
      AND cp.user_id <> v_me
      AND cp.role = 'admin';

    IF v_other_admin_count = 0 THEN
      -- Check if caller picked a valid successor among remaining members
      IF p_next_admin_id IS NOT NULL AND p_next_admin_id <> v_me THEN
        SELECT cp.user_id INTO v_successor_id
        FROM public.conversation_participants cp
        WHERE cp.conversation_id = p_conversation_id
          AND cp.user_id = p_next_admin_id
        LIMIT 1;
      END IF;

      -- Otherwise promote the longest-standing member automatically
      IF v_successor_id IS NULL THEN
        SELECT cp.user_id INTO v_successor_id
        FROM public.conversation_participants cp
        WHERE cp.conversation_id = p_conversation_id
          AND cp.user_id <> v_me
        ORDER BY cp.joined_at ASC, cp.id ASC
        LIMIT 1;
      END IF;

      IF v_successor_id IS NOT NULL THEN
        PERFORM set_config('app.allow_role_change', 'true', true);
        UPDATE public.conversation_participants
        SET role = 'admin'
        WHERE conversation_id = p_conversation_id
          AND user_id = v_successor_id;
      END IF;
    END IF;
  END IF;

  DELETE FROM public.conversation_participants
  WHERE conversation_id = p_conversation_id
    AND user_id = v_me;

  SELECT COUNT(*)::integer INTO v_remaining_count
  FROM public.conversation_participants cp
  WHERE cp.conversation_id = p_conversation_id;

  IF v_remaining_count = 0 THEN
    DELETE FROM public.conversations
    WHERE id = p_conversation_id
      AND type = 'group';

    RETURN jsonb_build_object(
      'left', true,
      'deleted_group', true,
      'new_admin_id', NULL
    );
  END IF;

  UPDATE public.conversations
  SET updated_at = now()
  WHERE id = p_conversation_id;

  RETURN jsonb_build_object(
    'left', true,
    'deleted_group', false,
    'new_admin_id', v_successor_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.leave_group_conversation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.leave_group_conversation(uuid, uuid) TO authenticated;

-- 12. UPDATED RPC: FETCH INBOX CONVERSATIONS (DIRECT + GROUP + SAFE PRE-JOIN PREVIEWS)
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_my_inbox_conversations();
CREATE OR REPLACE FUNCTION public.get_my_inbox_conversations()
RETURNS TABLE (
  conversation_id uuid,
  type text,
  title text,
  avatar_url text,
  created_by uuid,
  my_role text,
  member_count integer,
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
    c.avatar_url,
    c.created_by,
    my_cp.role AS my_role,
    (
      SELECT COUNT(*)::integer
      FROM public.conversation_participants all_cp
      WHERE all_cp.conversation_id = c.id
    ) AS member_count,
    CASE
      WHEN c.type = 'direct'
        OR c.last_message_at IS NULL
        OR c.last_message_at >= my_cp.joined_at
      THEN c.last_message_at
      ELSE NULL
    END AS last_message_at,
    CASE
      WHEN c.type = 'direct'
        OR c.last_message_at IS NULL
        OR c.last_message_at >= my_cp.joined_at
      THEN c.last_message_preview
      ELSE NULL
    END AS last_message_preview,
    c.created_at,
    my_cp.last_read_at,
    (
      SELECT COUNT(*)::integer
      FROM public.messages m
      WHERE m.conversation_id = c.id
        AND m.sender_id <> auth.uid()
        AND m.created_at > my_cp.last_read_at
        AND (c.type = 'direct' OR m.created_at >= my_cp.joined_at)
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
  ORDER BY
    COALESCE(
      CASE
        WHEN c.type = 'direct'
          OR c.last_message_at IS NULL
          OR c.last_message_at >= my_cp.joined_at
        THEN c.last_message_at
        ELSE NULL
      END,
      c.created_at
    ) DESC,
    c.id ASC;
$$;

REVOKE ALL ON FUNCTION public.get_my_inbox_conversations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_inbox_conversations() TO authenticated;

-- 13. REFRESH POSTGREST SCHEMA CACHE
-- ------------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';
