-- ==============================================================================
-- HackhIt — Phase 10, Step 10.4: Media & File Sharing in Community Messaging
-- Version: 20260409000000
-- Prerequisites:
--   - 20260406000000_community_inbox.sql
--   - 20260407000000_community_group_conversations.sql
--   - 20260408000000_community_realtime_delivery_and_reads.sql
-- Description:
--   1. Extends `public.messages` with `has_attachment` and a compatible constraint
--      allowing text-only, attachment-only, or attachment+caption messages.
--   2. Creates `public.message_attachments` to store sanitized attachment metadata
--      (never Base64 file payloads) linked to `messages`, `conversations`, `profiles`.
--   3. Configures a dedicated PRIVATE Supabase Storage bucket (`chat-attachments`)
--      with a 10MB limit, strict MIME allowlist, no overwrites, and conversation-
--      scoped RLS enforcing participant membership + pre-join isolation.
--   4. Adds atomic `create_attachment_message` RPC validating type, size, path,
--      and conversation membership server-side in a single transaction.
-- Safe and repeatable: Idempotent operations, preserves all existing messages.
-- ==============================================================================

-- 1. EXTEND MESSAGES TABLE TO ALLOW ATTACHMENT-ONLY OR CAPTION+ATTACHMENT
-- ------------------------------------------------------------------------------
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS has_attachment boolean NOT NULL DEFAULT false;

DO $$
DECLARE
  v_constraint_name text;
BEGIN
  FOR v_constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'messages'
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) ILIKE '%trim(content)%'
        OR c.conname = 'messages_content_or_attachment_chk'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS %I', v_constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.messages
  ALTER COLUMN content SET DEFAULT '';

ALTER TABLE public.messages
  ADD CONSTRAINT messages_content_or_attachment_chk CHECK (
    (has_attachment = true AND char_length(content) <= 4000)
    OR (char_length(trim(content)) > 0 AND char_length(content) <= 4000)
  );

-- 2. MESSAGE ATTACHMENTS TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.message_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  uploader_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  file_name text NOT NULL CHECK (
    char_length(trim(file_name)) > 0
    AND char_length(file_name) <= 255
  ),
  mime_type text NOT NULL CHECK (
    mime_type IN (
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
      'application/pdf',
      'text/plain',
      'text/csv',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    )
  ),
  file_size bigint NOT NULL CHECK (file_size > 0 AND file_size <= 10485760),
  storage_bucket text NOT NULL DEFAULT 'chat-attachments' CHECK (
    storage_bucket = 'chat-attachments'
  ),
  storage_path text NOT NULL UNIQUE CHECK (
    storage_path ~ ('^' || conversation_id::text || '/' || uploader_id::text || '/[A-Za-z0-9._-]+$')
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.message_attachments ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_message_attachments_message_id
  ON public.message_attachments (message_id);

CREATE INDEX IF NOT EXISTS idx_message_attachments_conv_created
  ON public.message_attachments (conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_message_attachments_uploader
  ON public.message_attachments (uploader_id);

-- 3. MESSAGE ATTACHMENTS RLS POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Participants can view authorized message attachments" ON public.message_attachments;
CREATE POLICY "Participants can view authorized message attachments"
  ON public.message_attachments FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.messages m
      WHERE m.id = message_id
        AND m.conversation_id = conversation_id
        AND public.can_read_conversation_message(m.conversation_id, m.created_at, auth.uid())
    )
  );

DROP POLICY IF EXISTS "Participants can attach files to own messages" ON public.message_attachments;
CREATE POLICY "Participants can attach files to own messages"
  ON public.message_attachments FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = uploader_id
    AND public.is_conversation_participant(conversation_id, auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.messages m
      WHERE m.id = message_id
        AND m.conversation_id = conversation_id
        AND m.sender_id = auth.uid()
    )
  );

-- 4. UPDATE CONVERSATION PREVIEW TRIGGERS FOR ATTACHMENT MESSAGES
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_inbox_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_content text;
BEGIN
  v_clean_content := regexp_replace(trim(COALESCE(NEW.content, '')), E'\\s+', ' ', 'g');

  UPDATE public.conversations
  SET
    last_message_at = NEW.created_at,
    last_message_preview = CASE
      WHEN char_length(v_clean_content) > 0 AND NEW.has_attachment THEN left('Attachment: ' || v_clean_content, 140)
      WHEN char_length(v_clean_content) > 0 THEN left(v_clean_content, 140)
      WHEN NEW.has_attachment THEN 'Shared an attachment'
      ELSE ''
    END,
    updated_at = NEW.created_at
  WHERE id = NEW.conversation_id;

  -- Only the sender's own watermarks advance on send.
  UPDATE public.conversation_participants
  SET
    last_read_at = GREATEST(last_read_at, NEW.created_at),
    last_delivered_at = GREATEST(COALESCE(last_delivered_at, joined_at), NEW.created_at),
    updated_at = NEW.created_at
  WHERE conversation_id = NEW.conversation_id
    AND user_id = NEW.sender_id;

  -- Touch recipients' `updated_at` so sidebar Realtime notifies them without altering read/delivered
  UPDATE public.conversation_participants
  SET updated_at = NEW.created_at
  WHERE conversation_id = NEW.conversation_id
    AND user_id <> NEW.sender_id;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_new_message_attachment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_msg_content text;
  v_clean_caption text;
BEGIN
  SELECT m.content INTO v_msg_content
  FROM public.messages m
  WHERE m.id = NEW.message_id;

  v_clean_caption := regexp_replace(trim(COALESCE(v_msg_content, '')), E'\\s+', ' ', 'g');

  IF char_length(v_clean_caption) = 0 THEN
    UPDATE public.conversations
    SET last_message_preview = left('Attachment: ' || NEW.file_name, 140)
    WHERE id = NEW.conversation_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_message_attachments_after_insert ON public.message_attachments;
CREATE TRIGGER tr_message_attachments_after_insert
  AFTER INSERT ON public.message_attachments
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_message_attachment();

-- 5. ATOMIC RPC: CREATE ATTACHMENT MESSAGE + METADATA RECORD
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_attachment_message(
  p_conversation_id uuid,
  p_content text,
  p_client_nonce text,
  p_file_name text,
  p_mime_type text,
  p_file_size bigint,
  p_storage_path text
)
RETURNS TABLE (
  message_id uuid,
  attachment_id uuid,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_clean_caption text;
  v_clean_file_name text;
  v_clean_mime text;
  v_clean_nonce text;
  v_msg_id uuid;
  v_att_id uuid;
  v_created_at timestamptz;
  v_expected_prefix text;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Authentication required to send attachments';
  END IF;

  IF p_conversation_id IS NULL THEN
    RAISE EXCEPTION 'Conversation ID is required';
  END IF;

  IF NOT public.is_conversation_participant(p_conversation_id, v_me) THEN
    RAISE EXCEPTION 'You are not a participant of this conversation';
  END IF;

  v_clean_caption := COALESCE(trim(p_content), '');
  IF char_length(v_clean_caption) > 4000 THEN
    RAISE EXCEPTION 'Message caption cannot exceed 4000 characters';
  END IF;

  v_clean_file_name := regexp_replace(trim(COALESCE(p_file_name, '')), E'[\\r\\n]+', ' ', 'g');
  IF char_length(v_clean_file_name) < 1 OR char_length(v_clean_file_name) > 255 THEN
    RAISE EXCEPTION 'Invalid file name';
  END IF;

  v_clean_mime := lower(trim(COALESCE(p_mime_type, '')));
  IF v_clean_mime NOT IN (
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'application/pdf',
    'text/plain',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) THEN
    RAISE EXCEPTION 'Unsupported attachment file type: %', v_clean_mime;
  END IF;

  IF p_file_size IS NULL OR p_file_size <= 0 OR p_file_size > 10485760 THEN
    RAISE EXCEPTION 'Attachment size must be between 1 byte and 10 MB';
  END IF;

  v_expected_prefix := p_conversation_id::text || '/' || v_me::text || '/';
  IF COALESCE(p_storage_path, '') !~ ('^' || v_expected_prefix || '[A-Za-z0-9._-]+$') THEN
    RAISE EXCEPTION 'Invalid conversation-scoped storage path';
  END IF;

  v_clean_nonce := NULLIF(trim(COALESCE(p_client_nonce, '')), '');

  -- Idempotency check if client retries with same nonce
  IF v_clean_nonce IS NOT NULL THEN
    SELECT m.id, m.created_at, ma.id
    INTO v_msg_id, v_created_at, v_att_id
    FROM public.messages m
    LEFT JOIN public.message_attachments ma
      ON ma.message_id = m.id
    WHERE m.conversation_id = p_conversation_id
      AND m.sender_id = v_me
      AND m.client_nonce = v_clean_nonce
    LIMIT 1;

    IF v_msg_id IS NOT NULL AND v_att_id IS NOT NULL THEN
      RETURN QUERY SELECT v_msg_id, v_att_id, v_created_at;
      RETURN;
    END IF;
  END IF;

  INSERT INTO public.messages (
    conversation_id,
    sender_id,
    content,
    has_attachment,
    client_nonce
  )
  VALUES (
    p_conversation_id,
    v_me,
    v_clean_caption,
    true,
    v_clean_nonce
  )
  RETURNING id, public.messages.created_at INTO v_msg_id, v_created_at;

  INSERT INTO public.message_attachments (
    message_id,
    conversation_id,
    uploader_id,
    file_name,
    mime_type,
    file_size,
    storage_bucket,
    storage_path
  )
  VALUES (
    v_msg_id,
    p_conversation_id,
    v_me,
    v_clean_file_name,
    v_clean_mime,
    p_file_size,
    'chat-attachments',
    p_storage_path
  )
  RETURNING id INTO v_att_id;

  RETURN QUERY SELECT v_msg_id, v_att_id, v_created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.create_attachment_message(uuid, text, text, text, text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_attachment_message(uuid, text, text, text, text, bigint, text) TO authenticated;

-- 6. PRIVATE SUPABASE STORAGE BUCKET (`chat-attachments`) & STRICT RLS
-- ------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'chat-attachments',
  'chat-attachments',
  false, -- STRICTLY PRIVATE: never publicly accessible
  10485760, -- 10 MB max per file
  ARRAY[
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'application/pdf',
    'text/plain',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
)
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Storage SELECT: Only authorized conversation participants (respecting group join time & leaving)
DROP POLICY IF EXISTS "Chat participants can view authorized attachments" ON storage.objects;
CREATE POLICY "Chat participants can view authorized attachments"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'chat-attachments'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (
      (
        (storage.foldername(name))[2] = auth.uid()::text
        AND public.is_conversation_participant(((storage.foldername(name))[1])::uuid, auth.uid())
      )
      OR EXISTS (
        SELECT 1
        FROM public.message_attachments ma
        INNER JOIN public.messages m
          ON m.id = ma.message_id
        WHERE ma.storage_bucket = 'chat-attachments'
          AND ma.storage_path = name
          AND public.can_read_conversation_message(m.conversation_id, m.created_at, auth.uid())
      )
    )
  );

-- Storage INSERT: Only active participants uploading under <conversation_id>/<auth.uid()>/<file>
DROP POLICY IF EXISTS "Chat participants can upload own attachments" ON storage.objects;
CREATE POLICY "Chat participants can upload own attachments"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'chat-attachments'
    AND auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND public.is_conversation_participant(((storage.foldername(name))[1])::uuid, auth.uid())
  );

-- Intentionally omit Storage UPDATE policy on `chat-attachments` so files cannot be overwritten.

-- Storage DELETE: Uploader can clean up orphaned files in their own path on failed message send
DROP POLICY IF EXISTS "Uploaders can delete own chat attachments" ON storage.objects;
CREATE POLICY "Uploaders can delete own chat attachments"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'chat-attachments'
    AND auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (storage.foldername(name))[2] = auth.uid()::text
  );

-- 7. REGISTER MESSAGE ATTACHMENTS IN REALTIME & RELOAD SCHEMA CACHE
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.message_attachments;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
