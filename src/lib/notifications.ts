/**
 * HackhIt — Phase 10, Step 10.5: Community Notifications Service Layer
 *
 * Provides authenticated, RLS-enforced notification queries, read-state updates,
 * deduplication across Realtime reconnects, and scoped Supabase Realtime listeners.
 */

import { getSupabase, isSupabaseConfigured } from './supabase'
import { isSchemaPendingError, normalizeUuid } from './community'

export type CommunityNotificationType =
  | 'direct_message'
  | 'group_message'
  | 'added_to_group'

export interface CommunityNotification {
  id: string
  recipientId: string
  actorId: string
  actorName: string
  actorAvatarUrl: string | null
  notificationType: CommunityNotificationType
  conversationId: string
  messageId: string | null
  conversationType: 'direct' | 'group' | null
  conversationTitle: string | null
  hasAccess: boolean
  summary: string | null
  isRead: boolean
  readAt: string | null
  createdAt: string
}

export type NotificationRealtimeStatus =
  | 'connecting'
  | 'subscribed'
  | 'reconnecting'
  | 'disconnected'
  | 'unavailable'
  | 'closed'

interface RawNotificationRpcRow {
  id: string
  recipient_id: string
  actor_id: string
  actor_full_name: string | null
  actor_avatar_url: string | null
  notification_type: CommunityNotificationType
  conversation_id: string
  message_id: string | null
  conversation_type: 'direct' | 'group' | null
  conversation_title: string | null
  has_access: boolean
  summary: string | null
  is_read: boolean
  read_at: string | null
  created_at: string
}

interface RawRealtimeNotificationRow {
  id: string
  recipient_id: string
  actor_id: string
  notification_type: CommunityNotificationType
  conversation_id: string
  message_id: string | null
  summary: string | null
  is_read: boolean
  read_at: string | null
  created_at: string
}

function isMissingNotificationsSchemaError(err: unknown): boolean {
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

function mapNotificationRow(row: RawNotificationRpcRow): CommunityNotification {
  return {
    id: row.id,
    recipientId: row.recipient_id,
    actorId: row.actor_id,
    actorName: (row.actor_full_name || '').trim() || 'Campus Student',
    actorAvatarUrl: row.actor_avatar_url || null,
    notificationType:
      row.notification_type === 'group_message' ||
      row.notification_type === 'added_to_group'
        ? row.notification_type
        : 'direct_message',
    conversationId: row.conversation_id,
    messageId: row.message_id || null,
    conversationType: row.conversation_type || null,
    conversationTitle: row.conversation_title || null,
    hasAccess: Boolean(row.has_access),
    summary: row.summary || null,
    isRead: Boolean(row.is_read),
    readAt: row.read_at || null,
    createdAt: row.created_at,
  }
}

/**
 * Merges incoming notification rows into an existing list without creating duplicates,
 * preserving newest-first `(createdAt, id)` ordering across Realtime events & reconnects.
 */
export function mergeNotificationsDeduplicated(
  existing: CommunityNotification[],
  incoming: CommunityNotification[]
): CommunityNotification[] {
  const byId = new Map<string, CommunityNotification>()

  for (const item of existing) {
    byId.set(item.id, item)
  }
  for (const item of incoming) {
    byId.set(item.id, item)
  }

  return Array.from(byId.values()).sort((a, b) => {
    const timeDiff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    if (timeDiff !== 0) return timeDiff
    return b.id.localeCompare(a.id)
  })
}

/**
 * Counts unread notifications cleanly.
 */
export function countUnreadNotifications(
  notifications: CommunityNotification[]
): number {
  let count = 0
  for (const item of notifications) {
    if (!item.isRead) count += 1
  }
  return count
}

/**
 * Builds a concise human-readable description for each supported notification event.
 */
export function formatNotificationDescription(
  notification: CommunityNotification
): string {
  if (!notification.hasAccess) {
    return 'This conversation is no longer accessible.'
  }

  if (notification.notificationType === 'added_to_group') {
    return notification.conversationTitle
      ? `Added you to "${notification.conversationTitle}"`
      : notification.summary || 'Added you to a group'
  }

  if (notification.notificationType === 'group_message') {
    const snippet = notification.summary || 'Sent a new message'
    return notification.conversationTitle
      ? `In ${notification.conversationTitle}: ${snippet}`
      : snippet
  }

  return notification.summary
    ? `Sent you a message: ${notification.summary}`
    : 'Sent you a direct message'
}

/**
 * Fetches notifications belonging exclusively to the signed-in user.
 */
export async function fetchMyNotifications(
  limit: number = 40,
  options?: { signal?: AbortSignal }
): Promise<{
  notifications: CommunityNotification[]
  error: string | null
  isPendingSchema: boolean
}> {
  if (!isSupabaseConfigured()) {
    return {
      notifications: [],
      error: 'Supabase is not configured.',
      isPendingSchema: false,
    }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return {
        notifications: [],
        error: 'Authentication required to view notifications.',
        isPendingSchema: false,
      }
    }

    let query = supabase.rpc('get_my_notifications', {
      p_limit: limit,
    })
    if (options?.signal) {
      query = query.abortSignal(options.signal)
    }

    const { data, error } = await query
    if (error) {
      if (isMissingNotificationsSchemaError(error)) {
        return { notifications: [], error: null, isPendingSchema: true }
      }
      return { notifications: [], error: error.message, isPendingSchema: false }
    }

    const notifications = ((data || []) as RawNotificationRpcRow[]).map(
      mapNotificationRow
    )
    return { notifications, error: null, isPendingSchema: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { notifications: [], error: msg, isPendingSchema: false }
  }
}

/**
 * Marks a single notification belonging to `auth.uid()` as read.
 */
export async function markNotificationRead(notificationId: string): Promise<{
  error: string | null
}> {
  const validId = normalizeUuid(notificationId)
  if (!validId || !isSupabaseConfigured()) {
    return { error: 'Invalid notification ID.' }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return { error: 'Authentication required.' }
    }

    const { error } = await supabase.rpc('mark_notification_read', {
      p_notification_id: validId,
    })
    return { error: error ? error.message : null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Marks all unread notifications belonging to `auth.uid()` as read.
 */
export async function markAllNotificationsRead(): Promise<{
  updatedCount: number
  error: string | null
}> {
  if (!isSupabaseConfigured()) {
    return { updatedCount: 0, error: 'Supabase is not configured.' }
  }

  try {
    const supabase = getSupabase()
    const { data: authData, error: authErr } = await supabase.auth.getUser()
    if (authErr || !authData?.user) {
      return { updatedCount: 0, error: 'Authentication required.' }
    }

    const { data, error } = await supabase.rpc('mark_all_notifications_read')
    if (error) {
      return { updatedCount: 0, error: error.message }
    }
    return { updatedCount: Number(data ?? 0), error: null }
  } catch (err) {
    return {
      updatedCount: 0,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

let notificationChannelCounter = 0

/**
 * Subscribes strictly to the signed-in user's own `public.notifications` changes
 * (`filter: recipient_id=eq.<userId>`). Supports live inserts, cross-tab read sync,
 * and automatic resync after reconnection without duplicate entries or channel collisions.
 */
export function subscribeToNotificationsRealtime(params: {
  userId: string
  onRefreshRequested: () => void
  onReadStateSynced: (notificationId: string, isRead: boolean, readAt: string | null) => void
  onStatusChange?: (status: NotificationRealtimeStatus) => void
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

  let hadDisconnect = false
  const channelTopic = `notifications:${validUserId}:${++notificationChannelCounter}`

  const channel = supabase
    .channel(channelTopic)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
        filter: `recipient_id=eq.${validUserId}`,
      },
      () => {
        // Re-fetch enriched notification rows (with actor profile + access flag)
        params.onRefreshRequested()
      }
    )
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'notifications',
        filter: `recipient_id=eq.${validUserId}`,
      },
      (payload) => {
        const updated = payload.new as RawRealtimeNotificationRow | undefined
        if (updated?.id) {
          params.onReadStateSynced(
            updated.id,
            Boolean(updated.is_read),
            updated.read_at || null
          )
        }
      }
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        params.onStatusChange?.('subscribed')
        if (hadDisconnect) {
          hadDisconnect = false
          params.onRefreshRequested()
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        hadDisconnect = true
        params.onStatusChange?.('reconnecting')
      } else if (status === 'CLOSED') {
        hadDisconnect = true
        params.onStatusChange?.('closed')
      }
    })

  return () => {
    void supabase.removeChannel(channel)
  }
}
