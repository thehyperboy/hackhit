-- ==============================================================================
-- HackhIt — Phase 10, Step 10.5: Community Notifications
-- Version: 20260410000000
-- Prerequisites:
--   - 20260406000000_community_inbox.sql
--   - 20260407000000_community_group_conversations.sql
--   - 20260408000000_community_realtime_delivery_and_reads.sql
--   - 20260409000000_community_media_attachments.sql
-- Description:
--   1. Creates `public.notifications` referencing existing `profiles`,
--      `conversations`, and `messages` tables with event deduplication (`event_key`)
--      and self-notification prevention (`recipient_id <> actor_id`).
--   2. Enforces strict RLS: recipients can ONLY read and mark read their own
--      notifications; immutable notification fields are protected by trigger;
--      clients cannot insert arbitrary notifications.
--   3. Generates trusted server-side notifications via triggers for:
--      - New direct messages (`direct_message`)
--      - New group messages (`group_message`)
--      - Added to a group (`added_to_group`)
--   4. Adds `get_my_notifications` (hiding titles/summaries if user lost access),
--      `mark_notification_read`, `mark_all_notifications_read`, and registers
--      `public.notifications` in `supabase_realtime`.
-- Safe and repeatable: Idempotent operations, preserves all existing data.
-- ==============================================================================

-- 1. NOTIFICATIONS TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  notification_type text NOT NULL CHECK (
    notification_type IN ('direct_message', 'group_message', 'added_to_group')
  ),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  message_id uuid REFERENCES public.messages(id) ON DELETE CASCADE,
  summary text,
  event_key text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_notifications_no_self CHECK (recipient_id <> actor_id),
  CONSTRAINT uq_notifications_recipient_event UNIQUE (recipient_id, event_key)
);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread_created
  ON public.notifications (recipient_id, is_read, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_conversation
  ON public.notifications (conversation_id);

-- 2. IMMUTABILITY & TIMESTAMPS TRIGGER (BLOCKS CLIENT SPOOFING ON UPDATE)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_notification_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.recipient_id IS DISTINCT FROM OLD.recipient_id
     OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
     OR NEW.notification_type IS DISTINCT FROM OLD.notification_type
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.message_id IS DISTINCT FROM OLD.message_id
     OR (
       NEW.summary IS DISTINCT FROM OLD.summary
       AND current_setting('app.allow_notification_summary_update', true) IS DISTINCT FROM 'true'
     )
     OR NEW.event_key IS DISTINCT FROM OLD.event_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Notification metadata cannot be modified';
  END IF;

  IF NEW.is_read = true AND OLD.is_read = false THEN
    NEW.read_at := COALESCE(NEW.read_at, now());
  ELSIF NEW.is_read = false THEN
    NEW.read_at := NULL;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_notifications_protect_fields ON public.notifications;
CREATE TRIGGER tr_notifications_protect_fields
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.protect_notification_fields();

-- 3. ROW-LEVEL SECURITY POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view their own notifications" ON public.notifications;
CREATE POLICY "Users can view their own notifications"
  ON public.notifications FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = recipient_id
  );

DROP POLICY IF EXISTS "Users can mark own notifications as read" ON public.notifications;
CREATE POLICY "Users can mark own notifications as read"
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = recipient_id
  )
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = recipient_id
  );

-- Note: No INSERT or DELETE RLS policies are defined for authenticated or anon.
-- Notifications are generated exclusively by trusted SECURITY DEFINER triggers below.

-- 4. TRUSTED SERVER TRIGGERS FOR NOTIFICATION GENERATION
-- ------------------------------------------------------------------------------
-- Trigger A: Notify authorized conversation participants on new DM or Group messages
CREATE OR REPLACE FUNCTION public.notify_participants_on_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_conv_type text;
  v_notif_type text;
  v_clean_content text;
  v_summary text;
BEGIN
  SELECT c.type INTO v_conv_type
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  IF v_conv_type IS NULL THEN
    RETURN NEW;
  END IF;

  v_notif_type := CASE
    WHEN v_conv_type = 'group' THEN 'group_message'
    ELSE 'direct_message'
  END;

  v_clean_content := regexp_replace(trim(COALESCE(NEW.content, '')), E'\\s+', ' ', 'g');
  v_summary := CASE
    WHEN char_length(v_clean_content) > 0 THEN left(v_clean_content, 120)
    WHEN COALESCE(NEW.has_attachment, false) THEN 'Shared an attachment'
    ELSE 'Sent a message'
  END;

  -- Insert strictly for current participants of `NEW.conversation_id`, never notifying sender
  INSERT INTO public.notifications (
    recipient_id,
    actor_id,
    notification_type,
    conversation_id,
    message_id,
    summary,
    event_key,
    created_at
  )
  SELECT
    cp.user_id,
    NEW.sender_id,
    v_notif_type,
    NEW.conversation_id,
    NEW.id,
    v_summary,
    'msg:' || NEW.id::text || ':' || cp.user_id::text,
    NEW.created_at
  FROM public.conversation_participants cp
  WHERE cp.conversation_id = NEW.conversation_id
    AND cp.user_id <> NEW.sender_id
    AND (v_conv_type = 'direct' OR NEW.created_at >= cp.joined_at)
  ON CONFLICT (recipient_id, event_key) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_messages_notify_participants ON public.messages;
CREATE TRIGGER tr_messages_notify_participants
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.notify_participants_on_message();

-- Trigger B: Notify student when added to a group conversation (excludes creator/admin)
CREATE OR REPLACE FUNCTION public.notify_user_added_to_group()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_conv_type text;
  v_conv_title text;
  v_created_by uuid;
  v_actor_id uuid;
BEGIN
  IF NEW.role <> 'member' THEN
    RETURN NEW;
  END IF;

  SELECT c.type, c.title, c.created_by
  INTO v_conv_type, v_conv_title, v_created_by
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  IF v_conv_type <> 'group' THEN
    RETURN NEW;
  END IF;

  v_actor_id := COALESCE(auth.uid(), v_created_by);
  IF v_actor_id IS NULL OR v_actor_id = NEW.user_id THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (
    recipient_id,
    actor_id,
    notification_type,
    conversation_id,
    message_id,
    summary,
    event_key,
    created_at
  )
  VALUES (
    NEW.user_id,
    v_actor_id,
    'added_to_group',
    NEW.conversation_id,
    NULL,
    left('Added you to ' || COALESCE(NULLIF(trim(v_conv_title), ''), 'a group'), 120),
    'grp_add:' || NEW.id::text,
    NEW.joined_at
  )
  ON CONFLICT (recipient_id, event_key) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_group_member_notify_added ON public.conversation_participants;
CREATE TRIGGER tr_group_member_notify_added
  AFTER INSERT ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION public.notify_user_added_to_group();

-- Refine attachment notification summary if message had no caption
CREATE OR REPLACE FUNCTION public.update_attachment_notification_summary()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM set_config('app.allow_notification_summary_update', 'true', true);

  UPDATE public.notifications
  SET
    summary = left('Shared file: ' || NEW.file_name, 120),
    updated_at = now()
  WHERE message_id = NEW.message_id
    AND summary = 'Shared an attachment';

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_message_attachments_update_notification ON public.message_attachments;
CREATE TRIGGER tr_message_attachments_update_notification
  AFTER INSERT ON public.message_attachments
  FOR EACH ROW EXECUTE FUNCTION public.update_attachment_notification_summary();

-- 5. RPCS FOR ACCESS-SAFE FETCHING & READ SYNCHRONIZATION
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_notifications(p_limit integer DEFAULT 40)
RETURNS TABLE (
  id uuid,
  recipient_id uuid,
  actor_id uuid,
  actor_full_name text,
  actor_avatar_url text,
  notification_type text,
  conversation_id uuid,
  message_id uuid,
  conversation_type text,
  conversation_title text,
  has_access boolean,
  summary text,
  is_read boolean,
  read_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    n.id,
    n.recipient_id,
    n.actor_id,
    actor.full_name AS actor_full_name,
    actor.avatar_url AS actor_avatar_url,
    n.notification_type,
    n.conversation_id,
    n.message_id,
    CASE
      WHEN public.is_conversation_participant(n.conversation_id, auth.uid())
      THEN c.type
      ELSE NULL
    END AS conversation_type,
    CASE
      WHEN public.is_conversation_participant(n.conversation_id, auth.uid())
      THEN c.title
      ELSE NULL
    END AS conversation_title,
    public.is_conversation_participant(n.conversation_id, auth.uid()) AS has_access,
    CASE
      WHEN public.is_conversation_participant(n.conversation_id, auth.uid())
      THEN n.summary
      ELSE NULL
    END AS summary,
    n.is_read,
    n.read_at,
    n.created_at
  FROM public.notifications n
  INNER JOIN public.profiles actor
    ON actor.id = n.actor_id
  LEFT JOIN public.conversations c
    ON c.id = n.conversation_id
  WHERE n.recipient_id = auth.uid()
  ORDER BY n.created_at DESC, n.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100);
$$;

REVOKE ALL ON FUNCTION public.get_my_notifications(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_notifications(integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.notifications
  SET is_read = true
  WHERE id = p_notification_id
    AND recipient_id = auth.uid()
    AND is_read = false;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notification_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.notifications
  SET is_read = true
  WHERE recipient_id = auth.uid()
    AND is_read = false;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated;

-- 6. ENABLE SUPABASE REALTIME FOR NOTIFICATIONS & RELOAD SCHEMA CACHE
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
