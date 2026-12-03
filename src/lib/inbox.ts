/**
 * HackhIt — Phase 10, Step 10.1: Community Direct Messaging Service Layer
 *
 * Provides typed operations for 1:1 student conversations and real-time messages
 * backed by Supabase PostgreSQL, Row-Level Security (RLS), and Supabase Realtime.
 *
 * Security invariants:
 * - Requires an authenticated Supabase session; never exposes private messages publicly.
 * - Sender identity is always derived from `supabase.auth.getUser()` on the client and
 *   enforced by `auth.uid() = sender_id` RLS policy on the server.
 * - Direct conversations are created atomically via `get_or_create_direct_conversation`.
 * - Duplicate submissions are prevented via client in-flight guards + `client_nonce`
 *   database uniqueness constraint.
 */

import {
  getSupabase,
  getSupabasePublicCredentials,
  isSupabaseConfigured,
} from './supabase'
import { isSchemaPendingError, normalizeUuid, uploadPostMedia } from './community'

export type ConversationType = 'direct' | 'group'
export type ParticipantRole = 'admin' | 'member'

export const CHAT_ATTACHMENTS_BUCKET = 'chat-attachments'
export const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024 // 10 MB

export const ALLOWED_ATTACHMENT_IMAGE_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
] as const

export const ALLOWED_ATTACHMENT_DOC_TYPES = [
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
] as const

export const ALLOWED_ATTACHMENT_MIME_TYPES: readonly string[] = [
  ...ALLOWED_ATTACHMENT_IMAGE_TYPES,
  ...ALLOWED_ATTACHMENT_DOC_TYPES,
]

export interface MessageAttachment {
  id: string
  messageId: string
  conversationId: string
  uploaderId: string
  fileName: string
  mimeType: string
  fileSize: number
  storageBucket: string
  storagePath: string
  createdAt: string
}

export interface InboxPeer {
  id: string
  fullName: string
  avatarUrl: string | null
  university: string | null
}

export interface InboxConversation {
  conversationId: string
  type: ConversationType
  title: string | null
  avatarUrl: string | null
  createdBy: string | null
  myRole: ParticipantRole
  memberCount: number
  lastMessageAt: string | null
  lastMessagePreview: string | null
  createdAt: string
  lastReadAt: string
  unreadCount: number
  otherUser: InboxPeer | null
}

export interface GroupMember {
  userId: string
  fullName: string
  avatarUrl: string | null
  university: string | null
  role: ParticipantRole
  joinedAt: string
}

export interface InboxMessage {
  id: string
  conversationId: string
  senderId: string
  senderName: string | null
  senderAvatarUrl: string | null
  content: string
  hasAttachment?: boolean
  attachments?: MessageAttachment[]
  clientNonce: string | null
  createdAt: string
  optimisticStatus?: 'sending' | 'failed'
  optimisticError?: string | null
}

export interface ParticipantReceipt {
  userId: string
  fullName: string
  avatarUrl: string | null
  lastDeliveredAt: string | null
  lastReadAt: string
  joinedAt: string
}

export type MessageDeliveryState = 'sending' | 'failed' | 'sent' | 'delivered' | 'read'

export interface MessageDeliveryReceiptInfo {
  state: MessageDeliveryState
  readBy: ParticipantReceipt[]
  deliveredTo: ParticipantReceipt[]
  totalRecipients: number
}

export type InboxRealtimeStatus =
  | 'connecting'
  | 'subscribed'
  | 'reconnecting'
  | 'disconnected'
  | 'unavailable'
  | 'closed'

export interface TypingUserInfo {
  userId: string
  fullName: string
  expiresAt: number
}

interface RawParticipantReceiptRow {
  user_id: string
  full_name: string | null
  avatar_url: string | null
  last_delivered_at: string | null
  last_read_at: string
  joined_at: string
}

interface RawInboxConversationRow {
  conversation_id: string
  type: ConversationType
  title: string | null
  avatar_url?: string | null
  created_by?: string | null
  my_role?: ParticipantRole | null
  member_count?: number | null
  last_message_at: string | null
  last_message_preview: string | null
  created_at: string
  last_read_at: string
  unread_count: number | null
  other_user_id: string | null
  other_full_name: string | null
  other_avatar_url: string | null
  other_university: string | null
}

interface RawSenderProfile {
  id: string
  full_name: string | null
  avatar_url: string | null
}

interface RawMessageAttachmentRow {
  id: string
  message_id: string
  conversation_id: string
  uploader_id: string
  file_name: string
  mime_type: string
  file_size: number
  storage_bucket: string
  storage_path: string
  created_at: string
}

interface RawMessageRow {
  id: string
  conversation_id: string
  sender_id: string
  content: string
  has_attachment?: boolean
  client_nonce: string | null
  created_at: string
  sender?: RawSenderProfile | RawSenderProfile[] | null
  attachments?: RawMessageAttachmentRow[] | null
}

interface RawStudentRow {
  id: string
  full_name: string | null
  avatar_url: string | null
  university: string | null
}

interface RawGroupMemberRow {
  user_id: string
  full_name: string | null
  avatar_url: string | null
  university: string | null
  role: string
  joined_at: string
}

function isMissingInboxObjectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  if (isSchemaPendingError(err)) return true
  const e = err as { code?: string; message?: string; status?: number }
  const code = e.code || ''
  const msg = (e.message || '').toLowerCase()
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    (e.status === 404 && msg.includes('could not find the function'))
  )
}

function mapConversationRow(row: RawInboxConversationRow): InboxConversation {
  const convType: ConversationType = row.type === 'group' ? 'group' : 'direct'
  return {
    conversationId: row.conversation_id,
    type: convType,
    title: row.title || null,
    avatarUrl: row.avatar_url || null,
    createdBy: row.created_by || null,
    myRole: row.my_role === 'admin' ? 'admin' : 'member',
    memberCount: Math.max(
      1,
      Number(row.member_count ?? (convType === 'direct' ? 2 : 1))
    ),
    lastMessageAt: row.last_message_at || null,
    lastMessagePreview: row.last_message_preview || null,
    createdAt: row.created_at,
    lastReadAt: row.last_read_at,
    unreadCount: Math.max(0, Number(row.unread_count ?? 0)),
    otherUser: row.other_user_id
      ? {
          id: row.other_user_id,
          fullName: (row.other_full_name || '').trim() || 'Campus Student',
          avatarUrl: row.other_avatar_url || null,
          university: row.other_university ? row.other_university.trim() : null,
        }
      : null,
  }
}

function mapAttachmentRow(row: RawMessageAttachmentRow): MessageAttachment {
  return {
    id: row.id,
    messageId: row.message_id,
    conversationId: row.conversation_id,
    uploaderId: row.uploader_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSize: Number(row.file_size || 0),
    storageBucket: row.storage_bucket || CHAT_ATTACHMENTS_BUCKET,
    storagePath: row.storage_path,
    createdAt: row.created_at,
  }
}

function mapMessageRow(row: RawMessageRow): InboxMessage {
  const senderObj = Array.isArray(row.sender) ? row.sender[0] : row.sender
  const mappedAttachments = Array.isArray(row.attachments)
    ? row.attachments.map(mapAttachmentRow)
    : undefined

  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderName: senderObj?.full_name ? senderObj.full_name.trim() : null,
    senderAvatarUrl: senderObj?.avatar_url || null,
    content: row.content,
    hasAttachment: Boolean(row.has_attachment || (mappedAttachments && mappedAttachments.length > 0)),
    attachments: mappedAttachments,
    clientNonce: row.client_nonce || null,
    createdAt: row.created_at,
  }
}

/**
 * Formats a compact lowercase handle derived from a student's registered name.
 */
export function deriveStudentHandle(fullName: string | null | undefined): string {
  const slug = (fullName || 'student')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 24)
  return `@${slug || 'student'}`
}

/**
 * Generates a unique client idempotency token for message submission.
 */
export function createMessageNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Merges an incoming or newly sent message into an existing chronological list,
 * deduplicating by `id` or `clientNonce`, reconciling optimistic items in place
 * when confirmed DB records arrive, and preserving ascending `(createdAt, id)` order.
 */
export function mergeMessageChronologically(
  existing: InboxMessage[],
  incoming: InboxMessage
): InboxMessage[] {
  const matchIdx = existing.findIndex(
    (m) =>
      m.id === incoming.id ||
      (incoming.clientNonce !== null &&
        m.clientNonce !== null &&
        m.clientNonce === incoming.clientNonce)
  )

  if (matchIdx !== -1) {
    const current = existing[matchIdx]
    const currentIsOptimistic = Boolean(current.optimisticStatus)
    const incomingIsConfirmed = !incoming.optimisticStatus

    // Reconcile optimistic message with confirmed DB row
    if (currentIsOptimistic && incomingIsConfirmed) {
      const next = [...existing]
      next[matchIdx] = {
        ...incoming,
        senderName: incoming.senderName || current.senderName,
        senderAvatarUrl: incoming.senderAvatarUrl || current.senderAvatarUrl,
      }
      return next.sort((a, b) => {
        const timeDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        if (timeDiff !== 0) return timeDiff
        return a.id.localeCompare(b.id)
      })
    }

    // Both optimistic (e.g., retry updating status from 'failed' -> 'sending')
    if (currentIsOptimistic && incoming.optimisticStatus) {
      const next = [...existing]
      next[matchIdx] = incoming
      return next
    }

    // Both confirmed: enrich missing sender or attachment metadata if newly available without duplicating
    if (!currentIsOptimistic && incomingIsConfirmed) {
      const needsSender =
        (!current.senderName && incoming.senderName) ||
        (!current.senderAvatarUrl && incoming.senderAvatarUrl)
      const needsAttachments =
        (!current.attachments || current.attachments.length === 0) &&
        Boolean(incoming.attachments && incoming.attachments.length > 0)

      if (needsSender || needsAttachments) {
        const next = [...existing]
        next[matchIdx] = {
          ...current,
          senderName: current.senderName || incoming.senderName,
          senderAvatarUrl: current.senderAvatarUrl || incoming.senderAvatarUrl,
          hasAttachment: Boolean(current.hasAttachment || incoming.hasAttachment),
          attachments:
            incoming.attachments && incoming.attachments.length > 0
              ? incoming.attachments
              : current.attachments,
        }
        return next
      }
      return existing
    }

    return existing
  }

  return [...existing, incoming].sort((a, b) => {
    const timeDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    if (timeDiff !== 0) return timeDiff
    return a.id.localeCompare(b.id)
  })
}

/**
 * Computes accurate Sent / Delivered / Read receipt state for an outgoing message
 * from persisted recipient participant pointers (never assumes read or delivered on send).
 */
export function computeMessageDeliveryReceipt(
  message: InboxMessage,
  currentUserId: string,
  receipts: ParticipantReceipt[]
): MessageDeliveryReceiptInfo {
  if (message.optimisticStatus === 'sending') {
    return { state: 'sending', readBy: [], deliveredTo: [], totalRecipients: 0 }
  }
  if (message.optimisticStatus === 'failed') {
    return { state: 'failed', readBy: [], deliveredTo: [], totalRecipients: 0 }
  }

  const msgMs = new Date(message.createdAt).getTime()
  const eligibleRecipients = receipts.filter((r) => {
    if (r.userId === currentUserId) return false
    const joinedMs = new Date(r.joinedAt).getTime()
    return Number.isNaN(joinedMs) || Number.isNaN(msgMs) || joinedMs <= msgMs + 1000
  })

  if (eligibleRecipients.length === 0) {
    return { state: 'sent', readBy: [], deliveredTo: [], totalRecipients: 0 }
  }

  const readBy = eligibleRecipients.filter((r) => {
    const readMs = new Date(r.lastReadAt).getTime()
    return !Number.isNaN(readMs) && readMs >= msgMs
  })

  const deliveredTo = eligibleRecipients.filter((r) => {
    if (!r.lastDeliveredAt) return false
    const delivMs = new Date(r.lastDeliveredAt).getTime()
    return !Number.isNaN(delivMs) && delivMs >= msgMs
  })

  if (readBy.length > 0) {
    return {
      state: 'read',
      readBy,
      deliveredTo,
      totalRecipients: eligibleRecipients.length,
    }
  }

  if (deliveredTo.length > 0) {
    return {
      state: 'delivered',
      readBy: [],
      deliveredTo,
      totalRecipients: eligibleRecipients.length,
    }
  }

  return {
    state: 'sent',
    readBy: [],
    deliveredTo: [],
    totalRecipients: eligibleRecipients.length,
  }
}

const DEFAULT_PRESENCE_STALE_MS = 120_000

/**
 * Extracts active, non-stale online user IDs from a Supabase Realtime Presence state map.
 */
export function extractActiveOnlineUserIds(
  presenceState: Record<string, Array<{ user_id?: string; online_at?: string }>>,
  nowMs: number = Date.now(),
  staleWindowMs: number = DEFAULT_PRESENCE_STALE_MS
): Set<string> {
  const online = new Set<string>()

  for (const entries of Object.values(presenceState || {})) {
    if (!Array.isArray(entries)) continue
    for (const item of entries) {
      const validId = normalizeUuid(item?.user_id)
      if (!validId) continue
      if (item?.online_at) {
        const ts = Date.parse(item.online_at)
        if (!Number.isNaN(ts) && nowMs - ts > staleWindowMs) {
          continue
        }
      }
      online.add(validId)
    }
  }

  return online
}

/**
 * Filters inbox conversations by peer name, university, title, or last message preview.
 */
export function filterConversations(
  conversations: InboxConversation[],
  query: string
): InboxConversation[] {
  const q = query.trim().toLowerCase()
  if (!q) return conversations

  return conversations.filter((conv) => {
    const nameMatch = (conv.otherUser?.fullName || '').toLowerCase().includes(q)
    const uniMatch = (conv.otherUser?.university || '').toLowerCase().includes(q)
    const titleMatch = (conv.title || '').toLowerCase().includes(q)
    const previewMatch = (conv.lastMessagePreview || '').toLowerCase().includes(q)
    return nameMatch || uniMatch || titleMatch || previewMatch
  })
}

/**
 * Formats conversation sidebar timestamp concisely (Instagram DM style).
 */
export function formatInboxTimestamp(isoDate: string | null): string {
  if (!isoDate) return ''
  const date = new Date(isoDate)
  if (Number.isNaN(date.getTime())) return ''

  const diffSeconds = Math.floor((Date.now() - date.getTime()) / 1000)
  if (diffSeconds < 60) return 'Now'
  const diffMins = Math.floor(diffSeconds / 60)
  if (diffMins < 60) return `${diffMins}m`
  const diffHours = Math.floor(diffMins / 60)
  if (diffHours < 24) return `${diffHours}h`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays === 1) return '1d'
  if (diffDays < 7) return `${diffDays}d`

  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/**
 * Formats individual message bubble timestamp (e.g., 10:42 AM).
 */
export function formatMessageTime(isoDate: string): string {
  const date = new Date(isoDate)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  })
}

/**
 * Fetches all conversations for the authenticated student ordered by newest activity.
 */
export async function fetchInboxConversations(options?: {
  signal?: AbortSignal
}): Promise<{
  conversations: InboxConversation[]
  error: string | null
  isPendingSchema: boolean
}> {
  if (!isSupabaseConfigured()) {
    return {
      conversations: [],
      error: 'Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local.',
      isPendingSchema: false,
    }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return {
        conversations: [],
        error: 'Please sign in to access your Community Inbox.',
        isPendingSchema: false,
      }
    }

    let query = supabase.rpc('get_my_inbox_conversations')
    if (options?.signal) {
      query = query.abortSignal(options.signal)
    }

    const { data, error } = await query

    if (error) {
      if (isMissingInboxObjectError(error)) {
        return { conversations: [], error: null, isPendingSchema: true }
      }
      return { conversations: [], error: error.message, isPendingSchema: false }
    }

    const conversations = ((data || []) as RawInboxConversationRow[]).map(mapConversationRow)
    return { conversations, error: null, isPendingSchema: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { conversations: [], error: msg, isPendingSchema: false }
  }
}

/**
 * Searches genuine registered student profiles (excluding the signed-in user).
 */
export async function searchRegisteredStudents(
  searchQuery: string,
  currentUserId?: string,
  options?: { signal?: AbortSignal }
): Promise<{ students: InboxPeer[]; error: string | null }> {
  if (!isSupabaseConfigured()) {
    return { students: [], error: 'Backend client is not configured.' }
  }

  try {
    const supabase = getSupabase()
    let query = supabase
      .from('profiles')
      .select('id, full_name, avatar_url, university')
      .order('full_name', { ascending: true })
      .limit(50)

    const validMe = normalizeUuid(currentUserId)
    if (validMe) {
      query = query.neq('id', validMe)
    }

    const trimmed = searchQuery.trim()
    if (trimmed) {
      const safePattern = `%${trimmed.replace(/[%_]/g, '')}%`
      query = query.or(`full_name.ilike.${safePattern},university.ilike.${safePattern}`)
    }

    if (options?.signal) {
      query = query.abortSignal(options.signal)
    }

    const { data, error } = await query
    if (error) {
      return { students: [], error: error.message }
    }

    const students: InboxPeer[] = ((data || []) as RawStudentRow[]).map((row) => ({
      id: row.id,
      fullName: (row.full_name || '').trim() || 'Campus Student',
      avatarUrl: row.avatar_url || null,
      university: row.university ? row.university.trim() : null,
    }))

    return { students, error: null }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { students: [], error: msg }
  }
}

/**
 * Opens or creates a private 1:1 conversation with another registered student.
 */
export async function startDirectConversation(otherUserId: string): Promise<{
  conversationId: string | null
  error: string | null
  isPendingSchema: boolean
}> {
  const validPeerId = normalizeUuid(otherUserId)
  if (!validPeerId) {
    return {
      conversationId: null,
      error: 'Invalid student identifier.',
      isPendingSchema: false,
    }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return {
        conversationId: null,
        error: 'You must be signed in to start a private conversation.',
        isPendingSchema: false,
      }
    }

    if (authData.user.id === validPeerId) {
      return {
        conversationId: null,
        error: 'You cannot start a direct conversation with yourself.',
        isPendingSchema: false,
      }
    }

    const { data, error } = await supabase.rpc('get_or_create_direct_conversation', {
      p_other_user_id: validPeerId,
    })

    if (error) {
      if (isMissingInboxObjectError(error)) {
        return { conversationId: null, error: null, isPendingSchema: true }
      }
      return { conversationId: null, error: error.message, isPendingSchema: false }
    }

    const conversationId = normalizeUuid(data)
    if (!conversationId) {
      return {
        conversationId: null,
        error: 'Unexpected conversation identifier returned by server.',
        isPendingSchema: false,
      }
    }

    return { conversationId, error: null, isPendingSchema: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { conversationId: null, error: msg, isPendingSchema: false }
  }
}

/**
 * Fetches chronological message history for an authorized conversation.
 */
export async function fetchConversationMessages(
  conversationId: string,
  options?: { signal?: AbortSignal }
): Promise<{
  messages: InboxMessage[]
  error: string | null
  isPendingSchema: boolean
}> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) {
    return { messages: [], error: 'Invalid conversation ID.', isPendingSchema: false }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return {
        messages: [],
        error: 'Authentication required to read private messages.',
        isPendingSchema: false,
      }
    }

    let query = supabase
      .from('messages')
      .select(
        'id, conversation_id, sender_id, content, has_attachment, client_nonce, created_at, sender:profiles(id, full_name, avatar_url), attachments:message_attachments(id, message_id, conversation_id, uploader_id, file_name, mime_type, file_size, storage_bucket, storage_path, created_at)'
      )
      .eq('conversation_id', validConvId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })

    if (options?.signal) {
      query = query.abortSignal(options.signal)
    }

    let { data, error } = await query
    // Backward-compatible fallback if Step 10.4 migration (`message_attachments`) is not yet applied
    if (
      error &&
      (error.code === 'PGRST200' ||
        error.code === '42703' ||
        (error.message || '').toLowerCase().includes('message_attachments') ||
        (error.message || '').toLowerCase().includes('has_attachment'))
    ) {
      let fallbackQuery = supabase
        .from('messages')
        .select(
          'id, conversation_id, sender_id, content, client_nonce, created_at, sender:profiles(id, full_name, avatar_url)'
        )
        .eq('conversation_id', validConvId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })

      if (options?.signal) {
        fallbackQuery = fallbackQuery.abortSignal(options.signal)
      }
      const fallbackRes = await fallbackQuery
      data = fallbackRes.data as typeof data
      error = fallbackRes.error
    }

    if (error) {
      if (isMissingInboxObjectError(error)) {
        return { messages: [], error: null, isPendingSchema: true }
      }
      return { messages: [], error: error.message, isPendingSchema: false }
    }

    const messages = ((data || []) as RawMessageRow[]).map(mapMessageRow)
    return { messages, error: null, isPendingSchema: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { messages: [], error: msg, isPendingSchema: false }
  }
}

/**
 * Persists a new text message to a conversation as the authenticated user.
 * Enforces `client_nonce` idempotency to prevent duplicate submissions.
 */
export async function sendDirectMessage(
  conversationId: string,
  content: string,
  clientNonce?: string
): Promise<{
  message: InboxMessage | null
  error: string | null
  isDuplicate?: boolean
}> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) {
    return { message: null, error: 'Invalid conversation selected.' }
  }

  const trimmed = content.trim()
  if (!trimmed) {
    return { message: null, error: 'Message cannot be empty.' }
  }
  if (trimmed.length > 4000) {
    return { message: null, error: 'Message cannot exceed 4000 characters.' }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return { message: null, error: 'You must be signed in to send messages.' }
    }

    const nonce = clientNonce || createMessageNonce()

    const { data, error } = await supabase
      .from('messages')
      .insert({
        conversation_id: validConvId,
        sender_id: authData.user.id,
        content: trimmed,
        client_nonce: nonce,
      })
      .select(
        'id, conversation_id, sender_id, content, client_nonce, created_at, sender:profiles(id, full_name, avatar_url)'
      )
      .single()

    if (error) {
      // Unique constraint violation on (conversation_id, sender_id, client_nonce)
      if (error.code === '23505') {
        const { data: existingRow } = await supabase
          .from('messages')
          .select(
            'id, conversation_id, sender_id, content, client_nonce, created_at, sender:profiles(id, full_name, avatar_url)'
          )
          .eq('conversation_id', validConvId)
          .eq('sender_id', authData.user.id)
          .eq('client_nonce', nonce)
          .maybeSingle()

        return {
          message: existingRow ? mapMessageRow(existingRow as RawMessageRow) : null,
          error: null,
          isDuplicate: true,
        }
      }
      return { message: null, error: error.message }
    }

    return {
      message: mapMessageRow(data as RawMessageRow),
      error: null,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { message: null, error: msg }
  }
}

/**
 * Updates the current user's read pointer for a conversation so unread badges clear.
 */
export async function markConversationRead(conversationId: string): Promise<void> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId || !isSupabaseConfigured()) return

  try {
    const supabase = getSupabase()
    await supabase.rpc('mark_conversation_read', {
      p_conversation_id: validConvId,
    })
  } catch {
    // Non-critical read-receipt failure
  }
}

/**
 * Confirms to the server that the active recipient client received messages
 * in a specific conversation without marking them as read.
 */
export async function acknowledgeConversationDelivered(
  conversationId: string
): Promise<void> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId || !isSupabaseConfigured()) return

  try {
    const supabase = getSupabase()
    await supabase.rpc('acknowledge_conversation_delivered', {
      p_conversation_id: validConvId,
    })
  } catch {
    // Graceful fallback if 20260408000000 migration is not yet applied
  }
}

/**
 * Confirms inbox-level delivery to the active recipient client across conversations
 * without advancing any unread `last_read_at` pointers.
 */
export async function acknowledgeInboxDelivery(
  conversationIds?: string[]
): Promise<void> {
  if (!isSupabaseConfigured()) return

  try {
    const supabase = getSupabase()
    const validIds = conversationIds
      ? conversationIds.map((id) => normalizeUuid(id)).filter((v): v is string => Boolean(v))
      : null

    if (conversationIds && (!validIds || validIds.length === 0)) return

    await supabase.rpc('acknowledge_inbox_delivery', {
      p_conversation_ids: validIds,
    })
  } catch {
    // Graceful fallback if 20260408000000 migration is not yet applied
  }
}

/**
 * Fetches per-participant delivery & read pointers for an authorized conversation.
 */
export async function fetchConversationReceipts(
  conversationId: string,
  options?: { signal?: AbortSignal }
): Promise<{
  receipts: ParticipantReceipt[]
  error: string | null
  isPendingSchema: boolean
}> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) {
    return { receipts: [], error: 'Invalid conversation ID.', isPendingSchema: false }
  }
  if (!isSupabaseConfigured()) {
    return { receipts: [], error: 'Supabase is not configured.', isPendingSchema: false }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return {
        receipts: [],
        error: 'Authentication required to view delivery receipts.',
        isPendingSchema: false,
      }
    }

    let query = supabase.rpc('get_conversation_receipts', {
      p_conversation_id: validConvId,
    })
    if (options?.signal) {
      query = query.abortSignal(options.signal)
    }

    const { data, error } = await query
    if (error) {
      if (isMissingInboxObjectError(error)) {
        return { receipts: [], error: null, isPendingSchema: true }
      }
      return { receipts: [], error: error.message, isPendingSchema: false }
    }

    const receipts: ParticipantReceipt[] = ((data || []) as RawParticipantReceiptRow[]).map(
      (row) => ({
        userId: row.user_id,
        fullName: (row.full_name || '').trim() || 'Campus Student',
        avatarUrl: row.avatar_url || null,
        lastDeliveredAt: row.last_delivered_at || null,
        lastReadAt: row.last_read_at,
        joinedAt: row.joined_at,
      })
    )

    return { receipts, error: null, isPendingSchema: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { receipts: [], error: msg, isPendingSchema: false }
  }
}

let inboxSummaryChannelCounter = 0

/**
 * Subscribes to authenticated user's own `conversation_participants` updates
 * (`filter: user_id=eq.<userId>`) so unread counts and previews sync live across chats
 * without subscribing to unrelated conversations.
 */
export function subscribeToInboxSummaryRealtime(params: {
  userId: string
  onInboxChange: () => void
  onStatusChange?: (status: InboxRealtimeStatus) => void
}): () => void {
  if (!isSupabaseConfigured()) {
    params.onStatusChange?.('unavailable')
    return () => {}
  }

  const validUserId = normalizeUuid(params.userId)
  if (!validUserId) {
    params.onStatusChange?.('unavailable')
    return () => {}
  }

  const supabase = getSupabase()
  params.onStatusChange?.('connecting')

  const channel = supabase
    .channel(`inbox-summary:${validUserId}:${++inboxSummaryChannelCounter}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'conversation_participants',
        filter: `user_id=eq.${validUserId}`,
      },
      () => {
        params.onInboxChange()
      }
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        params.onStatusChange?.('subscribed')
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        params.onStatusChange?.('reconnecting')
      } else if (status === 'CLOSED') {
        params.onStatusChange?.('closed')
      }
    })

  return () => {
    void supabase.removeChannel(channel)
  }
}

/**
 * Subscribes strictly to the currently selected conversation (`conversation:<id>`)
 * for new messages, participant delivery/read receipt updates, and private ephemeral
 * typing indicators. Automatically cleans up on conversation switch or unmount.
 */
export function subscribeToConversationRealtime(params: {
  conversationId: string
  userId: string
  senderName: string
  onMessageInsert: (message: InboxMessage) => void
  onReceiptUpdate: () => void
  onTypingEvent: (senderId: string, senderName: string, isTyping: boolean) => void
  onStatusChange?: (status: InboxRealtimeStatus) => void
}): {
  sendTyping: (isTyping: boolean) => void
  unsubscribe: () => void
} {
  if (!isSupabaseConfigured()) {
    params.onStatusChange?.('unavailable')
    return { sendTyping: () => {}, unsubscribe: () => {} }
  }

  const validConvId = normalizeUuid(params.conversationId)
  const validUserId = normalizeUuid(params.userId)
  if (!validConvId || !validUserId) {
    params.onStatusChange?.('unavailable')
    return { sendTyping: () => {}, unsubscribe: () => {} }
  }

  const supabase = getSupabase()
  params.onStatusChange?.('connecting')

  let isSubscribed = false
  let isCancelled = false
  let activeChannel: ReturnType<typeof supabase.channel> | null = null

  const topic = `conversation:${validConvId}`

  const startSubscription = async () => {
    const existing = supabase
      .getChannels()
      .find((c) => c.topic === `realtime:${topic}`)
    if (existing) {
      await supabase.removeChannel(existing)
    }
    if (isCancelled) return

    const channel = supabase
      .channel(topic, {
        config: {
          private: true,
          broadcast: { self: false },
        },
      })
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `conversation_id=eq.${validConvId}`,
        },
        (payload) => {
          const row = payload.new as RawMessageRow | undefined
          if (row && row.id && row.conversation_id === validConvId) {
            params.onMessageInsert(mapMessageRow(row))
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'conversation_participants',
          filter: `conversation_id=eq.${validConvId}`,
        },
        () => {
          params.onReceiptUpdate()
        }
      )
      .on('broadcast', { event: 'typing' }, (eventPayload) => {
        const payload = (eventPayload?.payload || {}) as {
          senderId?: string
          senderName?: string
          isTyping?: boolean
        }
        const senderId = normalizeUuid(payload.senderId)
        if (!senderId || senderId === validUserId) return
        const cleanName = (payload.senderName || 'Someone').trim().slice(0, 60)
        params.onTypingEvent(senderId, cleanName, Boolean(payload.isTyping))
      })
      .subscribe((status) => {
        if (isCancelled) return
        if (status === 'SUBSCRIBED') {
          isSubscribed = true
          params.onStatusChange?.('subscribed')
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          isSubscribed = false
          params.onStatusChange?.('disconnected')
        } else if (status === 'CLOSED') {
          isSubscribed = false
          params.onStatusChange?.('closed')
        }
      })

    if (isCancelled) {
      void supabase.removeChannel(channel)
      return
    }
    activeChannel = channel
  }

  void startSubscription()

  return {
    sendTyping: (isTyping: boolean) => {
      if (!isSubscribed || !activeChannel || isCancelled) return
      void activeChannel.send({
        type: 'broadcast',
        event: 'typing',
        payload: {
          senderId: validUserId,
          senderName: params.senderName,
          isTyping,
        },
      })
    },
    unsubscribe: () => {
      isCancelled = true
      isSubscribed = false
      if (activeChannel) {
        void supabase.removeChannel(activeChannel)
        activeChannel = null
      }
    },
  }
}

/**
 * Tracks authenticated user online presence on `presence:campus` and emits
 * validated, non-stale online student IDs. Clears presence cleanly on disconnect/unmount.
 */
export function subscribeToCampusPresence(params: {
  userId: string
  fullName: string
  onOnlineUsersChange: (onlineUserIds: Set<string>) => void
  onStatusChange?: (status: InboxRealtimeStatus) => void
}): () => void {
  if (!isSupabaseConfigured()) {
    params.onStatusChange?.('unavailable')
    return () => {}
  }

  const validUserId = normalizeUuid(params.userId)
  if (!validUserId) {
    params.onStatusChange?.('unavailable')
    return () => {}
  }

  const supabase = getSupabase()
  params.onStatusChange?.('connecting')

  let heartbeatTimer: number | null = null
  let isCancelled = false
  let activeChannel: ReturnType<typeof supabase.channel> | null = null

  const startPresence = async () => {
    const existing = supabase
      .getChannels()
      .find((c) => c.topic === 'realtime:presence:campus')
    if (existing) {
      await supabase.removeChannel(existing)
    }
    if (isCancelled) return

    const channel = supabase.channel('presence:campus', {
      config: {
        private: true,
        presence: { key: validUserId },
      },
    })

    const syncOnline = () => {
      const rawState = channel.presenceState<{ user_id?: string; online_at?: string }>()
      params.onOnlineUsersChange(extractActiveOnlineUserIds(rawState))
    }

    channel
      .on('presence', { event: 'sync' }, syncOnline)
      .on('presence', { event: 'join' }, syncOnline)
      .on('presence', { event: 'leave' }, syncOnline)
      .subscribe(async (status) => {
        if (isCancelled) return
        if (status === 'SUBSCRIBED') {
          params.onStatusChange?.('subscribed')
          await channel.track({
            user_id: validUserId,
            full_name: params.fullName,
            online_at: new Date().toISOString(),
          })
          if (heartbeatTimer !== null && typeof window !== 'undefined') {
            window.clearInterval(heartbeatTimer)
          }
          if (typeof window !== 'undefined' && !isCancelled) {
            heartbeatTimer = window.setInterval(() => {
              void channel.track({
                user_id: validUserId,
                full_name: params.fullName,
                online_at: new Date().toISOString(),
              })
            }, 45_000)
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          params.onStatusChange?.('disconnected')
          params.onOnlineUsersChange(new Set())
        } else if (status === 'CLOSED') {
          params.onStatusChange?.('closed')
          params.onOnlineUsersChange(new Set())
        }
      })

    if (isCancelled) {
      void supabase.removeChannel(channel)
      return
    }
    activeChannel = channel
  }

  void startPresence()

  return () => {
    isCancelled = true
    if (heartbeatTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(heartbeatTimer)
    }
    if (activeChannel) {
      void activeChannel.untrack()
      void supabase.removeChannel(activeChannel)
      activeChannel = null
    }
  }
}

/**
 * Backward-compatible alias that delegates to inbox-level Realtime sync.
 */
export function subscribeToInboxRealtime(params: {
  userId: string
  onMessageInsert: (message: InboxMessage) => void
  onConversationUpdate: () => void
  onStatusChange?: (status: InboxRealtimeStatus) => void
}): () => void {
  return subscribeToInboxSummaryRealtime({
    userId: params.userId,
    onInboxChange: params.onConversationUpdate,
    onStatusChange: params.onStatusChange,
  })
}

/**
 * Uploads a group avatar image using HackhIt's existing `community-media` storage bucket.
 */
export async function uploadGroupImage(file: File): Promise<{
  url: string | null
  filePath: string | null
  error: string | null
}> {
  return uploadPostMedia(file)
}

/**
 * Deduplicates and validates candidate group member UUIDs (excluding creator if supplied).
 */
export function normalizeGroupMemberIds(
  memberIds: string[],
  excludeUserId?: string | null
): string[] {
  const excluded = normalizeUuid(excludeUserId)
  const seen = new Set<string>()
  const result: string[] = []

  for (const rawId of memberIds) {
    const valid = normalizeUuid(rawId)
    if (!valid) continue
    if (excluded && valid === excluded) continue
    if (seen.has(valid)) continue
    seen.add(valid)
    result.push(valid)
  }

  return result
}

/**
 * Creates a real group conversation in Supabase with the authenticated creator as admin
 * and all selected registered students as ordinary members inside a single DB transaction.
 */
export async function createGroupConversation(params: {
  title: string
  memberIds: string[]
  avatarUrl?: string | null
}): Promise<{
  conversationId: string | null
  error: string | null
  isPendingSchema: boolean
}> {
  if (!isSupabaseConfigured()) {
    return {
      conversationId: null,
      error: 'Supabase is not configured.',
      isPendingSchema: false,
    }
  }

  const cleanTitle = params.title.trim().replace(/\s+/g, ' ')
  if (!cleanTitle || cleanTitle.length > 80) {
    return {
      conversationId: null,
      error: 'Group name must be between 1 and 80 characters.',
      isPendingSchema: false,
    }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return {
        conversationId: null,
        error: 'You must be signed in to create a group.',
        isPendingSchema: false,
      }
    }

    const deduplicatedMembers = normalizeGroupMemberIds(params.memberIds, authData.user.id)
    if (deduplicatedMembers.length < 1) {
      return {
        conversationId: null,
        error: 'Select at least one registered student to create a group.',
        isPendingSchema: false,
      }
    }

    const { data, error } = await supabase.rpc('create_group_conversation', {
      p_title: cleanTitle,
      p_member_ids: deduplicatedMembers,
      p_avatar_url: params.avatarUrl || null,
    })

    if (error) {
      if (isMissingInboxObjectError(error)) {
        return { conversationId: null, error: null, isPendingSchema: true }
      }
      return { conversationId: null, error: error.message, isPendingSchema: false }
    }

    const conversationId = normalizeUuid(data)
    if (!conversationId) {
      return {
        conversationId: null,
        error: 'Server returned an unexpected group identifier.',
        isPendingSchema: false,
      }
    }

    return { conversationId, error: null, isPendingSchema: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { conversationId: null, error: msg, isPendingSchema: false }
  }
}

/**
 * Fetches group roster and role assignments for an authorized group participant.
 */
export async function fetchGroupMembers(
  conversationId: string,
  options?: { signal?: AbortSignal }
): Promise<{
  members: GroupMember[]
  error: string | null
  isPendingSchema: boolean
}> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) {
    return { members: [], error: 'Invalid group ID.', isPendingSchema: false }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return {
        members: [],
        error: 'Authentication required to inspect group members.',
        isPendingSchema: false,
      }
    }

    let query = supabase.rpc('get_group_members', {
      p_conversation_id: validConvId,
    })
    if (options?.signal) {
      query = query.abortSignal(options.signal)
    }

    const { data, error } = await query
    if (error) {
      if (isMissingInboxObjectError(error)) {
        return { members: [], error: null, isPendingSchema: true }
      }
      return { members: [], error: error.message, isPendingSchema: false }
    }

    const members: GroupMember[] = ((data || []) as RawGroupMemberRow[]).map((row) => ({
      userId: row.user_id,
      fullName: (row.full_name || '').trim() || 'Campus Student',
      avatarUrl: row.avatar_url || null,
      university: row.university ? row.university.trim() : null,
      role: row.role === 'admin' ? 'admin' : 'member',
      joinedAt: row.joined_at,
    }))

    return { members, error: null, isPendingSchema: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { members: [], error: msg, isPendingSchema: false }
  }
}

/**
 * Renames a group conversation (enforced admin-only in SQL/RLS).
 */
export async function renameGroupConversation(
  conversationId: string,
  title: string
): Promise<{ error: string | null }> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) return { error: 'Invalid group ID.' }

  const cleanTitle = title.trim().replace(/\s+/g, ' ')
  if (!cleanTitle || cleanTitle.length > 80) {
    return { error: 'Group name must be between 1 and 80 characters.' }
  }

  try {
    const supabase = getSupabase()
    const { error } = await supabase.rpc('rename_group_conversation', {
      p_conversation_id: validConvId,
      p_title: cleanTitle,
    })
    return { error: error ? error.message : null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Updates or clears a group conversation avatar URL (enforced admin-only in SQL/RLS).
 */
export async function updateGroupAvatar(
  conversationId: string,
  avatarUrl: string | null
): Promise<{ error: string | null }> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) return { error: 'Invalid group ID.' }

  try {
    const supabase = getSupabase()
    const { error } = await supabase.rpc('update_group_avatar', {
      p_conversation_id: validConvId,
      p_avatar_url: avatarUrl || null,
    })
    return { error: error ? error.message : null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Adds selected registered students to an existing group (enforced admin-only in SQL/RLS).
 */
export async function addGroupMembers(
  conversationId: string,
  memberIds: string[]
): Promise<{ addedCount: number; error: string | null }> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) return { addedCount: 0, error: 'Invalid group ID.' }

  const deduplicated = normalizeGroupMemberIds(memberIds)
  if (deduplicated.length === 0) {
    return { addedCount: 0, error: 'Select at least one student to add.' }
  }

  try {
    const supabase = getSupabase()
    const { data, error } = await supabase.rpc('add_group_members', {
      p_conversation_id: validConvId,
      p_member_ids: deduplicated,
    })
    if (error) {
      return { addedCount: 0, error: error.message }
    }
    return { addedCount: Number(data ?? 0), error: null }
  } catch (err) {
    return {
      addedCount: 0,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Removes an ordinary member from a group (enforced admin-only in SQL/RLS).
 */
export async function removeGroupMember(
  conversationId: string,
  targetUserId: string
): Promise<{ error: string | null }> {
  const validConvId = normalizeUuid(conversationId)
  const validTargetId = normalizeUuid(targetUserId)
  if (!validConvId || !validTargetId) {
    return { error: 'Invalid group or student identifier.' }
  }

  try {
    const supabase = getSupabase()
    const { error } = await supabase.rpc('remove_group_member', {
      p_conversation_id: validConvId,
      p_target_user_id: validTargetId,
    })
    return { error: error ? error.message : null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Transfers group administrator ownership to another current participant (admin-only).
 */
export async function transferGroupAdmin(
  conversationId: string,
  newAdminId: string
): Promise<{ error: string | null }> {
  const validConvId = normalizeUuid(conversationId)
  const validNewAdminId = normalizeUuid(newAdminId)
  if (!validConvId || !validNewAdminId) {
    return { error: 'Invalid group or target student identifier.' }
  }

  try {
    const supabase = getSupabase()
    const { error } = await supabase.rpc('transfer_group_admin', {
      p_conversation_id: validConvId,
      p_new_admin_id: validNewAdminId,
    })
    return { error: error ? error.message : null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Leaves a group conversation. If the leaving user is the sole admin,
 * transfers ownership safely to `nextAdminId` or the earliest member, or deletes the empty group.
 */
export async function leaveGroupConversation(
  conversationId: string,
  nextAdminId?: string | null
): Promise<{
  left: boolean
  deletedGroup: boolean
  newAdminId: string | null
  error: string | null
}> {
  const validConvId = normalizeUuid(conversationId)
  if (!validConvId) {
    return { left: false, deletedGroup: false, newAdminId: null, error: 'Invalid group ID.' }
  }

  const validNextAdmin = nextAdminId ? normalizeUuid(nextAdminId) : null

  try {
    const supabase = getSupabase()
    const { data, error } = await supabase.rpc('leave_group_conversation', {
      p_conversation_id: validConvId,
      p_next_admin_id: validNextAdmin,
    })

    if (error) {
      return { left: false, deletedGroup: false, newAdminId: null, error: error.message }
    }

    const payload = (data || {}) as {
      left?: boolean
      deleted_group?: boolean
      new_admin_id?: string | null
    }

    return {
      left: Boolean(payload.left ?? true),
      deletedGroup: Boolean(payload.deleted_group ?? false),
      newAdminId: payload.new_admin_id || null,
      error: null,
    }
  } catch (err) {
    return {
      left: false,
      deletedGroup: false,
      newAdminId: null,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

const EXTENSION_MIME_FALLBACK: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

/**
 * Checks whether a MIME type represents a displayable chat image attachment.
 */
export function isImageAttachmentMime(mimeType: string): boolean {
  return (ALLOWED_ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(
    (mimeType || '').toLowerCase()
  )
}

/**
 * Formats attachment byte sizes into human-readable labels.
 */
export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(1)} MB`
}

/**
 * Validates file type and size strictly before upload or attachment creation.
 */
export function validateChatAttachment(file: {
  name: string
  type: string
  size: number
}): {
  valid: boolean
  kind: 'image' | 'document' | null
  normalizedMime: string
  error: string | null
} {
  const cleanName = (file?.name || '').trim()
  if (!cleanName) {
    return { valid: false, kind: null, normalizedMime: '', error: 'Missing file name.' }
  }

  const ext = cleanName.split('.').pop()?.toLowerCase() || ''
  let normalizedMime = (file.type || '').trim().toLowerCase()
  if (normalizedMime === 'image/jpg') normalizedMime = 'image/jpeg'

  if (!normalizedMime && ext && EXTENSION_MIME_FALLBACK[ext]) {
    normalizedMime = EXTENSION_MIME_FALLBACK[ext]
  }

  if (!ALLOWED_ATTACHMENT_MIME_TYPES.includes(normalizedMime)) {
    return {
      valid: false,
      kind: null,
      normalizedMime,
      error:
        'Unsupported file type. Allowed: JPG, JPEG, PNG, WEBP, PDF, TXT, CSV, DOCX, XLSX, PPTX.',
    }
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      valid: false,
      kind: null,
      normalizedMime,
      error: 'File appears to be empty.',
    }
  }

  if (file.size > MAX_CHAT_ATTACHMENT_BYTES) {
    return {
      valid: false,
      kind: null,
      normalizedMime,
      error: `File exceeds the ${Math.round(
        MAX_CHAT_ATTACHMENT_BYTES / (1024 * 1024)
      )} MB maximum size limit.`,
    }
  }

  return {
    valid: true,
    kind: isImageAttachmentMime(normalizedMime) ? 'image' : 'document',
    normalizedMime,
    error: null,
  }
}

/**
 * Generates a strict conversation-scoped, user-owned storage path:
 * `<conversationId>/<uploaderId>/<timestamp>_<token>.<ext>`
 */
export function buildConversationAttachmentPath(
  conversationId: string,
  uploaderId: string,
  fileName: string,
  uniqueToken?: string
): string | null {
  const validConvId = normalizeUuid(conversationId)?.toLowerCase()
  const validUserId = normalizeUuid(uploaderId)?.toLowerCase()
  if (!validConvId || !validUserId) return null

  const rawExt = (fileName.split('.').pop() || 'bin')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8)
  const ext = rawExt || 'bin'
  const token = (uniqueToken || createMessageNonce())
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 24)

  return `${validConvId}/${validUserId}/${Date.now()}_${token || 'file'}.${ext}`
}

/**
 * Uploads an attachment to the private `chat-attachments` bucket with real progress
 * reporting and XHR cancellation support.
 */
export async function uploadChatAttachment(params: {
  conversationId: string
  file: File
  onProgress?: (percent: number) => void
  registerAbort?: (abortFn: () => void) => void
}): Promise<{
  storagePath: string | null
  fileName: string
  mimeType: string
  fileSize: number
  error: string | null
  cancelled?: boolean
}> {
  const validation = validateChatAttachment(params.file)
  if (!validation.valid) {
    return {
      storagePath: null,
      fileName: params.file?.name || '',
      mimeType: validation.normalizedMime,
      fileSize: params.file?.size || 0,
      error: validation.error,
    }
  }

  if (!isSupabaseConfigured()) {
    return {
      storagePath: null,
      fileName: params.file.name,
      mimeType: validation.normalizedMime,
      fileSize: params.file.size,
      error: 'Supabase is not configured.',
    }
  }

  const validConvId = normalizeUuid(params.conversationId)
  if (!validConvId) {
    return {
      storagePath: null,
      fileName: params.file.name,
      mimeType: validation.normalizedMime,
      fileSize: params.file.size,
      error: 'Invalid conversation selected.',
    }
  }

  try {
    const supabase = getSupabase()
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession()
    const accessToken = sessionData?.session?.access_token
    const userId = sessionData?.session?.user?.id

    if (sessionErr || !accessToken || !userId) {
      return {
        storagePath: null,
        fileName: params.file.name,
        mimeType: validation.normalizedMime,
        fileSize: params.file.size,
        error: 'You must be signed in to upload attachments.',
      }
    }

    const storagePath = buildConversationAttachmentPath(
      validConvId,
      userId,
      params.file.name
    )
    if (!storagePath) {
      return {
        storagePath: null,
        fileName: params.file.name,
        mimeType: validation.normalizedMime,
        fileSize: params.file.size,
        error: 'Could not construct secure attachment path.',
      }
    }

    const { url: supabaseUrl, publishableKey } = getSupabasePublicCredentials()

    if (typeof XMLHttpRequest !== 'undefined' && supabaseUrl && publishableKey) {
      return await new Promise((resolve) => {
        const xhr = new XMLHttpRequest()
        params.registerAbort?.(() => xhr.abort())

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            const pct = Math.min(100, Math.round((event.loaded / event.total) * 100))
            params.onProgress?.(pct)
          }
        }

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            params.onProgress?.(100)
            resolve({
              storagePath,
              fileName: params.file.name,
              mimeType: validation.normalizedMime,
              fileSize: params.file.size,
              error: null,
            })
            return
          }

          let errMsg = `Upload failed (HTTP ${xhr.status}).`
          try {
            const parsed = JSON.parse(xhr.responseText || '{}') as {
              message?: string
              error?: string
            }
            if (parsed.message || parsed.error) {
              errMsg = parsed.message || parsed.error || errMsg
            }
          } catch {
            // Keep default HTTP message
          }
          resolve({
            storagePath: null,
            fileName: params.file.name,
            mimeType: validation.normalizedMime,
            fileSize: params.file.size,
            error: errMsg,
          })
        }

        xhr.onerror = () => {
          resolve({
            storagePath: null,
            fileName: params.file.name,
            mimeType: validation.normalizedMime,
            fileSize: params.file.size,
            error: 'Network error during attachment upload.',
          })
        }

        xhr.onabort = () => {
          resolve({
            storagePath: null,
            fileName: params.file.name,
            mimeType: validation.normalizedMime,
            fileSize: params.file.size,
            error: 'Upload cancelled.',
            cancelled: true,
          })
        }

        const endpoint = `${supabaseUrl.replace(
          /\/$/,
          ''
        )}/storage/v1/object/${CHAT_ATTACHMENTS_BUCKET}/${storagePath}`
        xhr.open('POST', endpoint, true)
        xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`)
        xhr.setRequestHeader('apikey', publishableKey)
        xhr.setRequestHeader('x-upsert', 'false')
        xhr.setRequestHeader('Content-Type', validation.normalizedMime)
        xhr.send(params.file)
      })
    }

    // Fallback when XMLHttpRequest is unavailable (e.g., SSR/Node environments)
    const { error: uploadErr } = await supabase.storage
      .from(CHAT_ATTACHMENTS_BUCKET)
      .upload(storagePath, params.file, {
        upsert: false,
        contentType: validation.normalizedMime,
      })

    if (uploadErr) {
      return {
        storagePath: null,
        fileName: params.file.name,
        mimeType: validation.normalizedMime,
        fileSize: params.file.size,
        error: uploadErr.message,
      }
    }

    params.onProgress?.(100)
    return {
      storagePath,
      fileName: params.file.name,
      mimeType: validation.normalizedMime,
      fileSize: params.file.size,
      error: null,
    }
  } catch (err) {
    return {
      storagePath: null,
      fileName: params.file.name,
      mimeType: validation.normalizedMime,
      fileSize: params.file.size,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Deletes an orphaned file uploaded by the current user if message creation fails.
 */
export async function deleteOrphanChatAttachment(storagePath: string): Promise<void> {
  if (!storagePath || !isSupabaseConfigured()) return
  try {
    const supabase = getSupabase()
    await supabase.storage.from(CHAT_ATTACHMENTS_BUCKET).remove([storagePath])
  } catch {
    // Non-fatal cleanup error
  }
}

/**
 * Persists a message with attachment metadata atomically via `create_attachment_message`.
 */
export async function sendAttachmentMessage(params: {
  conversationId: string
  caption: string
  clientNonce?: string
  fileName: string
  mimeType: string
  fileSize: number
  storagePath: string
}): Promise<{
  message: InboxMessage | null
  error: string | null
  isPendingSchema?: boolean
}> {
  const validConvId = normalizeUuid(params.conversationId)
  if (!validConvId) {
    return { message: null, error: 'Invalid conversation selected.' }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return { message: null, error: 'You must be signed in to send attachments.' }
    }

    const nonce = params.clientNonce || createMessageNonce()

    const { data: rpcRows, error: rpcErr } = await supabase.rpc(
      'create_attachment_message',
      {
        p_conversation_id: validConvId,
        p_content: params.caption.trim(),
        p_client_nonce: nonce,
        p_file_name: params.fileName.trim(),
        p_mime_type: params.mimeType.trim().toLowerCase(),
        p_file_size: params.fileSize,
        p_storage_path: params.storagePath,
      }
    )

    if (rpcErr) {
      if (isMissingInboxObjectError(rpcErr)) {
        return { message: null, error: rpcErr.message, isPendingSchema: true }
      }
      return { message: null, error: rpcErr.message }
    }

    const rowResult = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows
    const messageId = normalizeUuid(
      (rowResult as { message_id?: string } | null)?.message_id
    )
    if (!messageId) {
      return { message: null, error: 'Attachment message saved with unexpected response.' }
    }

    const hydrated = await fetchMessageWithAttachments(messageId)
    if (hydrated) {
      return { message: hydrated, error: null }
    }

    return {
      message: {
        id: messageId,
        conversationId: validConvId,
        senderId: authData.user.id,
        senderName: null,
        senderAvatarUrl: null,
        content: params.caption.trim(),
        hasAttachment: true,
        attachments: [
          {
            id: (rowResult as { attachment_id?: string } | null)?.attachment_id || nonce,
            messageId,
            conversationId: validConvId,
            uploaderId: authData.user.id,
            fileName: params.fileName.trim(),
            mimeType: params.mimeType,
            fileSize: params.fileSize,
            storageBucket: CHAT_ATTACHMENTS_BUCKET,
            storagePath: params.storagePath,
            createdAt:
              (rowResult as { created_at?: string } | null)?.created_at ||
              new Date().toISOString(),
          },
        ],
        clientNonce: nonce,
        createdAt:
          (rowResult as { created_at?: string } | null)?.created_at ||
          new Date().toISOString(),
      },
      error: null,
    }
  } catch (err) {
    return {
      message: null,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Fetches a single persisted message with sender profile and attachment metadata
 * (used to hydrate Realtime `INSERT` events carrying `has_attachment = true`).
 */
export async function fetchMessageWithAttachments(
  messageId: string
): Promise<InboxMessage | null> {
  const validMsgId = normalizeUuid(messageId)
  if (!validMsgId || !isSupabaseConfigured()) return null

  try {
    const supabase = getSupabase()
    const { data, error } = await supabase
      .from('messages')
      .select(
        'id, conversation_id, sender_id, content, has_attachment, client_nonce, created_at, sender:profiles(id, full_name, avatar_url), attachments:message_attachments(id, message_id, conversation_id, uploader_id, file_name, mime_type, file_size, storage_bucket, storage_path, created_at)'
      )
      .eq('id', validMsgId)
      .maybeSingle()

    if (error || !data) return null
    return mapMessageRow(data as RawMessageRow)
  } catch {
    return null
  }
}

/**
 * Generates a short-lived authenticated signed URL for viewing or downloading
 * a private conversation attachment. Returns null error-annotated result if blocked by RLS.
 */
export async function createAttachmentSignedUrl(
  storagePath: string,
  options?: { downloadFileName?: string; expiresInSeconds?: number }
): Promise<{ url: string | null; error: string | null }> {
  if (!storagePath || !isSupabaseConfigured()) {
    return { url: null, error: 'Attachment path is unavailable.' }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return { url: null, error: 'Authentication required to open private attachments.' }
    }

    const { data, error } = await supabase.storage
      .from(CHAT_ATTACHMENTS_BUCKET)
      .createSignedUrl(storagePath, options?.expiresInSeconds ?? 300, {
        download: options?.downloadFileName || false,
      })

    if (error || !data?.signedUrl) {
      return {
        url: null,
        error: error?.message || 'You are not authorized to access this attachment.',
      }
    }

    return { url: data.signedUrl, error: null }
  } catch (err) {
    return {
      url: null,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
