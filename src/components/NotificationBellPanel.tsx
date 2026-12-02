/**
 * HackhIt — Phase 10, Step 10.5: Community Notification Bell & Panel
 *
 * Displays unread notification badge inside TopNav and opens a real-time,
 * HackhIt-styled notification feed with Mark as Read, Mark All as Read,
 * safe empty/error states, and direct navigation to the target DM or group chat.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import {
  Bell,
  CheckCheck,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import { formatInboxTimestamp } from '../lib/inbox'
import {
  countUnreadNotifications,
  fetchMyNotifications,
  formatNotificationDescription,
  markAllNotificationsRead,
  markNotificationRead,
  mergeNotificationsDeduplicated,
  subscribeToNotificationsRealtime,
  type CommunityNotification,
} from '../lib/notifications'
import { BTN_BLACK, BTN_WHITE, BTN_YELLOW } from '../lib/buttonStyles'

interface NotificationBellPanelProps {
  session: Session | null
  onNavigateToConversation: (conversationId: string) => void
}

function getInitial(name: string | null | undefined): string {
  const clean = (name || '').trim()
  return (clean.charAt(0) || 'S').toUpperCase()
}

function getIsoTimestampNow(): string {
  return new Date().toISOString()
}

export function NotificationBellPanel({
  session,
  onNavigateToConversation,
}: NotificationBellPanelProps) {
  const userId = session?.user?.id || null

  const [isOpen, setIsOpen] = useState<boolean>(false)
  const [notifications, setNotifications] = useState<CommunityNotification[]>([])
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(userId))
  const [error, setError] = useState<string | null>(null)
  const [isPendingSchema, setIsPendingSchema] = useState<boolean>(false)
  const [isMarkingAll, setIsMarkingAll] = useState<boolean>(false)

  const containerRef = useRef<HTMLDivElement | null>(null)

  const refreshNotifications = useCallback(async (signal?: AbortSignal) => {
    const res = await fetchMyNotifications(40, { signal })
    if (signal?.aborted) return

    setIsPendingSchema(res.isPendingSchema)
    setError(res.error)
    if (!res.error && !res.isPendingSchema) {
      setNotifications((prev) => mergeNotificationsDeduplicated(prev, res.notifications))
    }
    setIsLoading(false)
  }, [])

  // Initial load + reset cleanly on account change
  useEffect(() => {
    if (!userId) return

    const controller = new AbortController()
    let active = true

    fetchMyNotifications(40, { signal: controller.signal }).then((res) => {
      if (!active || controller.signal.aborted) return
      setIsPendingSchema(res.isPendingSchema)
      setError(res.error)
      if (!res.error && !res.isPendingSchema) {
        setNotifications(mergeNotificationsDeduplicated([], res.notifications))
      } else {
        setNotifications([])
      }
      setIsLoading(false)
    })

    return () => {
      active = false
      controller.abort()
    }
  }, [userId])

  // Subscribe strictly to signed-in user's notifications in real time
  useEffect(() => {
    if (!userId || isPendingSchema) return

    const unsubscribe = subscribeToNotificationsRealtime({
      userId,
      onRefreshRequested: () => {
        void refreshNotifications()
      },
      onReadStateSynced: (notifId, isRead, readAt) => {
        setNotifications((prev) =>
          prev.map((n) => (n.id === notifId ? { ...n, isRead, readAt } : n))
        )
      },
    })

    return () => {
      unsubscribe()
    }
  }, [userId, isPendingSchema, refreshNotifications])

  // Close panel on outside click or Escape key
  useEffect(() => {
    if (!isOpen) return

    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false)
      }
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen])

  const unreadCount = useMemo(
    () => countUnreadNotifications(notifications),
    [notifications]
  )

  if (!userId) return null

  const handleTogglePanel = () => {
    const nextOpen = !isOpen
    setIsOpen(nextOpen)
    if (nextOpen) {
      void refreshNotifications()
    }
  }

  const handleNotificationClick = async (item: CommunityNotification) => {
    if (!item.isRead) {
      const nowIso = getIsoTimestampNow()
      setNotifications((prev) =>
        prev.map((n) =>
          n.id === item.id ? { ...n, isRead: true, readAt: nowIso } : n
        )
      )
      void markNotificationRead(item.id)
    }

    setIsOpen(false)
    onNavigateToConversation(item.conversationId)
  }

  const handleMarkAllRead = async () => {
    if (isMarkingAll || unreadCount === 0) return
    setIsMarkingAll(true)
    const nowIso = getIsoTimestampNow()
    setNotifications((prev) =>
      prev.map((n) => (n.isRead ? n : { ...n, isRead: true, readAt: nowIso }))
    )

    const res = await markAllNotificationsRead()
    setIsMarkingAll(false)

    if (res.error) {
      setError(res.error)
      void refreshNotifications()
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={handleTogglePanel}
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : 'Notifications'
        }
        aria-expanded={isOpen}
        title="Community Notifications"
        className={`relative grid h-9 w-9 place-items-center rounded-xl border transition-colors cursor-pointer ${
          isOpen
            ? 'border-[#050505] bg-[#F5F04A] text-[#050505] shadow-[2px_2px_0_#fff]'
            : 'border-[#F5F04A]/80 bg-[#050505] text-[#F5F04A] hover:bg-[#F5F04A] hover:text-[#050505]'
        }`}
      >
        <Bell size={16} />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full border border-[#050505] bg-[#F5F04A] text-[#050505] text-[10px] font-black leading-none grid place-items-center">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Community notifications"
          className="fixed sm:absolute right-3 sm:right-0 top-16 sm:top-12 z-50 w-[calc(100vw-1.5rem)] sm:w-[390px] max-h-[75vh] rounded-[22px] border-[2.5px] border-[#050505] bg-[#fffef8] text-[#050505] shadow-[8px_8px_0_#050505] overflow-hidden flex flex-col"
        >
          {/* Panel Header */}
          <div className="px-4 py-3 border-b-[2px] border-[#050505] bg-[#F5F04A] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bell size={16} className="shrink-0 text-[#050505]" />
              <h2 className="display-font text-lg uppercase tracking-tight text-[#050505]">
                Notifications
              </h2>
              {unreadCount > 0 && (
                <span className="rounded-full border border-[#050505] bg-[#050505] px-2 py-0.5 text-[10px] font-black text-[#F5F04A]">
                  {unreadCount}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={unreadCount === 0 || isMarkingAll}
                onClick={() => void handleMarkAllRead()}
                title="Mark all notifications as read"
                className={`${BTN_BLACK} px-2.5 py-1 text-[10px]`}
              >
                {isMarkingAll ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <CheckCheck size={11} />
                )}
                <span>Mark all read</span>
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close notifications"
                className={`${BTN_WHITE} h-7 w-7 p-0`}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {/* Panel Body */}
          <div className="flex-1 overflow-y-auto divide-y divide-[#050505]/10">
            {isLoading ? (
              <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
                <Loader2 size={22} className="animate-spin text-[#050505]" />
                <p className="mt-2 text-xs font-bold uppercase tracking-wider text-[#050505]/70">
                  Loading notifications...
                </p>
              </div>
            ) : isPendingSchema ? (
              <div className="p-5 text-center space-y-2.5">
                <p className="text-xs font-black uppercase text-[#050505]">
                  Notifications Schema Setup Required
                </p>
                <p className="text-xs font-medium text-[#050505]/75">
                  Apply migration{' '}
                  <code className="rounded bg-[#E9E7D8] px-1 py-0.5 text-[11px]">
                    supabase/migrations/20260410000000_community_notifications.sql
                  </code>{' '}
                  in the Supabase SQL Editor to enable real-time notifications.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setIsLoading(true)
                    void refreshNotifications()
                  }}
                  className={`${BTN_YELLOW} px-3.5 py-1.5 text-[11px]`}
                >
                  <RefreshCw size={12} />
                  <span>Check Again</span>
                </button>
              </div>
            ) : error ? (
              <div className="p-5 text-center space-y-2.5">
                <p className="text-xs font-bold text-[#050505]">{error}</p>
                <button
                  type="button"
                  onClick={() => {
                    setIsLoading(true)
                    void refreshNotifications()
                  }}
                  className={`${BTN_BLACK} px-3.5 py-1.5 text-[11px]`}
                >
                  <RefreshCw size={12} />
                  <span>Retry</span>
                </button>
              </div>
            ) : notifications.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 px-6 text-center">
                <div className="grid h-12 w-12 place-items-center rounded-2xl border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] shadow-[2px_2px_0_#050505]">
                  <Bell size={22} />
                </div>
                <p className="mt-3 text-sm font-black uppercase text-[#050505]">
                  All Caught Up
                </p>
                <p className="mt-1 text-xs font-medium text-[#050505]/70">
                  Direct messages, group messages, and group additions will appear here in real time.
                </p>
              </div>
            ) : (
              notifications.map((item) => {
                const TypeIcon = !item.hasAccess
                  ? Lock
                  : item.notificationType === 'added_to_group'
                    ? UserPlus
                    : item.notificationType === 'group_message'
                      ? Users
                      : MessageSquare

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void handleNotificationClick(item)}
                    className={`w-full px-4 py-3 flex items-start gap-3 text-left transition-colors cursor-pointer ${
                      item.isRead
                        ? 'bg-[#fffef8] hover:bg-[#E9E7D8]/70'
                        : 'bg-[#F5F04A]/30 hover:bg-[#F5F04A]/50'
                    }`}
                  >
                    <div className="relative shrink-0 mt-0.5">
                      {item.actorAvatarUrl ? (
                        <img
                          src={item.actorAvatarUrl}
                          alt={item.actorName}
                          className="h-10 w-10 rounded-full border-[2px] border-[#050505] object-cover bg-[#FFFFFF]"
                        />
                      ) : (
                        <div className="h-10 w-10 rounded-full border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] font-black text-xs grid place-items-center uppercase">
                          {getInitial(item.actorName)}
                        </div>
                      )}
                      <span
                        aria-hidden="true"
                        className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full border border-[#050505] bg-[#050505] text-[#F5F04A]"
                      >
                        <TypeIcon size={10} />
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-black text-[#050505]">
                          {item.actorName}
                        </span>
                        <span className="shrink-0 text-[10px] font-bold text-[#050505]/65">
                          {formatInboxTimestamp(item.createdAt)}
                        </span>
                      </div>

                      <p className="mt-0.5 line-clamp-2 text-xs font-medium text-[#050505]/85">
                        {formatNotificationDescription(item)}
                      </p>

                      <div className="mt-1.5 flex items-center gap-1.5">
                        <span className="inline-flex items-center rounded-full border border-[#050505] bg-[#E9E7D8] px-2 py-0.5 text-[9px] font-extrabold uppercase text-[#050505]">
                          {!item.hasAccess
                            ? 'Access Removed'
                            : item.conversationType === 'group'
                              ? item.conversationTitle || 'Group Chat'
                              : 'Direct Message'}
                        </span>
                        {!item.isRead && (
                          <span
                            aria-label="Unread notification"
                            className="h-2 w-2 rounded-full bg-[#050505]"
                          />
                        )}
                      </div>
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}
