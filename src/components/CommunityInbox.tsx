/**
 * HackhIt — Phase 10, Step 10.1: Instagram-Style Community Direct Messaging Inbox
 *
 * Full-screen 1:1 student messaging workspace preserving the HackhIt brutalist palette:
 * - #E9E7D8 Warm Ivory
 * - #050505 Carbon Black
 * - #F5F04A Lemon Yellow
 * - #FFFFFF Crisp White
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquare,
  Newspaper,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Settings,
  SquarePen,
  User,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react'
import { TopNav } from './TopNav'
import { StudentProfileModal } from './StudentProfileModal'
import { CreateGroupModal } from './CreateGroupModal'
import { GroupInfoModal } from './GroupInfoModal'
import { ChatAttachmentPreview } from './ChatAttachmentPreview'
import { ensureProfileExists, normalizeUuid, type Profile } from '../lib/community'
import {
  acknowledgeConversationDelivered,
  acknowledgeInboxDelivery,
  ALLOWED_ATTACHMENT_MIME_TYPES,
  CHAT_ATTACHMENTS_BUCKET,
  computeMessageDeliveryReceipt,
  createMessageNonce,
  deleteOrphanChatAttachment,
  deriveStudentHandle,
  fetchConversationMessages,
  fetchConversationReceipts,
  fetchGroupMembers,
  fetchInboxConversations,
  fetchMessageWithAttachments,
  filterConversations,
  formatAttachmentSize,
  formatInboxTimestamp,
  formatMessageTime,
  markConversationRead,
  mergeMessageChronologically,
  searchRegisteredStudents,
  sendAttachmentMessage,
  sendDirectMessage,
  startDirectConversation,
  subscribeToCampusPresence,
  subscribeToConversationRealtime,
  subscribeToInboxSummaryRealtime,
  uploadChatAttachment,
  validateChatAttachment,
  type GroupMember,
  type InboxConversation,
  type InboxMessage,
  type InboxPeer,
  type InboxRealtimeStatus,
  type ParticipantReceipt,
  type TypingUserInfo,
} from '../lib/inbox'
import {
  MSG_BTN_PRIMARY_ICON,
  MSG_BTN_PRIMARY_PILL,
  MSG_BTN_SECONDARY_ICON,
  MSG_BTN_SECONDARY_PILL,
} from './messagesButtonStyles'

export interface CommunityInboxProps {
  session: Session | null
  initialPeerId?: string | null
  initialConversationId?: string | null
  onClearInitialPeer?: () => void
  onClearInitialConversation?: () => void
  onNavigateToConversation?: (conversationId: string) => void
  onNavigateToHome: () => void
  onNavigateToFeed: () => void
  onNavigateToHackathons: () => void
  onNavigateToMyRegistrations?: () => void
  onNavigateToProfile?: (id?: string) => void
  onNavigateToLogin: (redirect?: string) => void
  onNavigateToSignup: () => void
  onSignOut: () => void
}

interface PendingAttachmentDraft {
  file: File
  normalizedMime: string
  kind: 'image' | 'document'
  localPreviewUrl: string | null
  progress: number
  status: 'ready' | 'uploading' | 'failed'
  error: string | null
}

function getInitial(name: string | null | undefined): string {
  const clean = (name || '').trim()
  return (clean.charAt(0) || 'S').toUpperCase()
}

function AvatarCircle({
  name,
  avatarUrl,
  sizeClass = 'h-11 w-11 text-sm',
}: {
  name: string | null | undefined
  avatarUrl: string | null | undefined
  sizeClass?: string
}) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name || 'Student avatar'}
        className={`${sizeClass} shrink-0 rounded-full border-[2px] border-[#050505] object-cover bg-[#FFFFFF]`}
      />
    )
  }

  return (
    <div
      aria-hidden="true"
      className={`${sizeClass} shrink-0 rounded-full border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] font-black grid place-items-center uppercase`}
    >
      {getInitial(name)}
    </div>
  )
}

export function CommunityInbox({
  session,
  initialPeerId = null,
  initialConversationId = null,
  onClearInitialPeer,
  onClearInitialConversation,
  onNavigateToConversation,
  onNavigateToHome,
  onNavigateToFeed,
  onNavigateToHackathons,
  onNavigateToMyRegistrations,
  onNavigateToProfile,
  onNavigateToLogin,
  onNavigateToSignup,
  onSignOut,
}: CommunityInboxProps) {
  const currentUserId = session?.user?.id || null

  const [currentUserProfile, setCurrentUserProfile] = useState<Profile | null>(null)
  const [conversations, setConversations] = useState<InboxConversation[]>([])
  const [isLoadingInbox, setIsLoadingInbox] = useState<boolean>(Boolean(currentUserId))
  const [inboxError, setInboxError] = useState<string | null>(null)
  const [isPendingSchema, setIsPendingSchema] = useState<boolean>(false)

  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null)
  const [conversationSearch, setConversationSearch] = useState<string>('')

  const [messages, setMessages] = useState<InboxMessage[]>([])
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(false)
  const [messagesError, setMessagesError] = useState<string | null>(null)

  const [draft, setDraft] = useState<string>('')
  const [sendError, setSendError] = useState<string | null>(null)
  const [conversationAccessNotice, setConversationAccessNotice] = useState<string | null>(
    null
  )
  const [pendingAttachment, setPendingAttachment] =
    useState<PendingAttachmentDraft | null>(null)
  const [optimisticPreviewByNonce, setOptimisticPreviewByNonce] = useState<
    Record<string, string>
  >({})
  const [lightboxImage, setLightboxImage] = useState<{
    url: string
    fileName: string
  } | null>(null)

  const [summaryRealtimeStatus, setSummaryRealtimeStatus] =
    useState<InboxRealtimeStatus>('connecting')
  const [threadRealtimeStatus, setThreadRealtimeStatus] =
    useState<InboxRealtimeStatus>('connecting')
  const [presenceStatus, setPresenceStatus] = useState<InboxRealtimeStatus>('connecting')
  const [isBrowserOnline, setIsBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  )
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(() => new Set())
  const [typingUsers, setTypingUsers] = useState<Record<string, TypingUserInfo>>({})
  const [activeReceipts, setActiveReceipts] = useState<ParticipantReceipt[]>([])

  // New Message / Student Search Modal
  const [isNewMessageOpen, setIsNewMessageOpen] = useState<boolean>(false)
  const [studentQuery, setStudentQuery] = useState<string>('')
  const [studentResults, setStudentResults] = useState<InboxPeer[]>([])
  const [isSearchingStudents, setIsSearchingStudents] = useState<boolean>(false)
  const [studentSearchError, setStudentSearchError] = useState<string | null>(null)
  const [startingPeerId, setStartingPeerId] = useState<string | null>(null)

  // Group creation & management modals + active group member lookup
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState<boolean>(false)
  const [isGroupInfoOpen, setIsGroupInfoOpen] = useState<boolean>(false)
  const [activeGroupMembers, setActiveGroupMembers] = useState<GroupMember[]>([])

  // Profile modal for viewing another student from Inbox
  const [profileModalUserId, setProfileModalUserId] = useState<string | null>(null)

  const selectedConversationIdRef = useRef<string | null>(null)
  const activeGroupMembersRef = useRef<Record<string, GroupMember>>({})
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const composerInputRef = useRef<HTMLInputElement | null>(null)
  const attachmentInputRef = useRef<HTMLInputElement | null>(null)
  const uploadAbortRef = useRef<(() => void) | null>(null)
  const handledInitialPeerRef = useRef<string | null>(null)
  const handledInitialConvRef = useRef<string | null>(null)
  const sendTypingRef = useRef<((isTyping: boolean) => void) | null>(null)
  const lastTypingSentAtRef = useRef<number>(0)
  const typingStopTimerRef = useRef<number | null>(null)
  const wasDisconnectedRef = useRef<boolean>(false)

  const activeGroupMembersMap = useMemo(() => {
    const map: Record<string, GroupMember> = {}
    for (const m of activeGroupMembers) {
      map[m.userId] = m
    }
    return map
  }, [activeGroupMembers])

  useEffect(() => {
    selectedConversationIdRef.current = selectedConversationId
  }, [selectedConversationId])

  useEffect(() => {
    activeGroupMembersRef.current = activeGroupMembersMap
  }, [activeGroupMembersMap])

  const refreshConversations = useCallback(async (signal?: AbortSignal) => {
    const result = await fetchInboxConversations({ signal })
    if (signal?.aborted) return

    setIsPendingSchema(result.isPendingSchema)
    setInboxError(result.error)
    if (!result.error && !result.isPendingSchema) {
      setConversations(result.conversations)
      if (result.conversations.length > 0) {
        void acknowledgeInboxDelivery(
          result.conversations.map((c) => c.conversationId)
        )
      }
    }
    setIsLoadingInbox(false)
  }, [])

  const refreshReceipts = useCallback(async (conversationId: string, signal?: AbortSignal) => {
    const res = await fetchConversationReceipts(conversationId, { signal })
    if (signal?.aborted) return
    if (!res.error && !res.isPendingSchema) {
      setActiveReceipts(res.receipts)
    }
  }, [])

  const loadMessagesForConversation = useCallback(
    async (conversationId: string, options?: { silent?: boolean; signal?: AbortSignal }) => {
      if (!options?.silent) {
        setIsLoadingMessages(true)
        setMessagesError(null)
      }

      const [result, receiptResult] = await Promise.all([
        fetchConversationMessages(conversationId, { signal: options?.signal }),
        fetchConversationReceipts(conversationId, { signal: options?.signal }),
      ])

      if (options?.signal?.aborted) return

      if (result.isPendingSchema) {
        setIsPendingSchema(true)
      }
      if (result.error) {
        setMessagesError(result.error)
      } else {
        setMessagesError(null)
        // Preserve any locally failed optimistic bubbles so the user can retry them
        setMessages((prev) => {
          const failedOptimistic = prev.filter(
            (m) => m.conversationId === conversationId && m.optimisticStatus === 'failed'
          )
          let merged = [...result.messages]
          for (const item of failedOptimistic) {
            merged = mergeMessageChronologically(merged, item)
          }
          return merged
        })
      }
      if (!receiptResult.error && !receiptResult.isPendingSchema) {
        setActiveReceipts(receiptResult.receipts)
      }
      setIsLoadingMessages(false)

      // Confirm delivery always on fetch; only mark READ when user actually sees the thread
      if (!result.error) {
        void acknowledgeConversationDelivered(conversationId)
        const isPageVisible =
          typeof document === 'undefined' || document.visibilityState === 'visible'
        if (isPageVisible) {
          void markConversationRead(conversationId)
          setConversations((prev) =>
            prev.map((c) =>
              c.conversationId === conversationId ? { ...c, unreadCount: 0 } : c
            )
          )
        }
      }
    },
    []
  )

  const loadGroupRoster = useCallback(async (conversationId: string) => {
    const res = await fetchGroupMembers(conversationId)
    if (!res.error) {
      setActiveGroupMembers(res.members)
    }
  }, [])

  // Initial load: ensure profile exists & fetch conversations
  useEffect(() => {
    if (!currentUserId || !session?.user) return

    const controller = new AbortController()
    let active = true

    Promise.all([
      ensureProfileExists(session.user),
      fetchInboxConversations({ signal: controller.signal }),
    ]).then(([profile, inboxResult]) => {
      if (!active || controller.signal.aborted) return

      if (profile) {
        setCurrentUserProfile(profile)
      }

      setIsPendingSchema(inboxResult.isPendingSchema)
      setInboxError(inboxResult.error)
      if (!inboxResult.error && !inboxResult.isPendingSchema) {
        setConversations(inboxResult.conversations)
        if (inboxResult.conversations.length > 0) {
          void acknowledgeInboxDelivery(
            inboxResult.conversations.map((c) => c.conversationId)
          )
        }
      }
      setIsLoadingInbox(false)
    })

    return () => {
      active = false
      controller.abort()
    }
  }, [currentUserId, session?.user])

  // Support deep-linking into a DM via initialPeerId (e.g., #community/<uuid>)
  useEffect(() => {
    if (!currentUserId || !initialPeerId || isPendingSchema) return
    const validPeerId = normalizeUuid(initialPeerId)
    if (!validPeerId || validPeerId === currentUserId) return
    if (handledInitialPeerRef.current === validPeerId) return

    handledInitialPeerRef.current = validPeerId
    let active = true

    startDirectConversation(validPeerId).then(async (res) => {
      if (!active) return
      if (res.isPendingSchema) {
        setIsPendingSchema(true)
        return
      }
      if (res.error || !res.conversationId) {
        setInboxError(res.error || 'Could not open conversation.')
        return
      }
      await refreshConversations()
      if (!active) return
      setSelectedConversationId(res.conversationId)
      void loadMessagesForConversation(res.conversationId)
      onClearInitialPeer?.()
    })

    return () => {
      active = false
    }
  }, [
    currentUserId,
    initialPeerId,
    isPendingSchema,
    loadMessagesForConversation,
    onClearInitialPeer,
    refreshConversations,
  ])

  // Network connectivity & tab-visibility recovery (only marks read when visible)
  useEffect(() => {
    const handleOnline = () => {
      setIsBrowserOnline(true)
      if (currentUserId && !isPendingSchema) {
        void refreshConversations()
        const activeId = selectedConversationIdRef.current
        if (activeId) {
          void loadMessagesForConversation(activeId, { silent: true })
        }
      }
    }
    const handleOffline = () => {
      setIsBrowserOnline(false)
      wasDisconnectedRef.current = true
      setOnlineUserIds(new Set())
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      const activeId = selectedConversationIdRef.current
      if (activeId && currentUserId && !isPendingSchema) {
        void markConversationRead(activeId)
        setConversations((prev) =>
          prev.map((c) =>
            c.conversationId === activeId ? { ...c, unreadCount: 0 } : c
          )
        )
      }
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [
    currentUserId,
    isPendingSchema,
    loadMessagesForConversation,
    refreshConversations,
  ])

  // Support deep-linking into a specific DM or Group conversation via notification click
  useEffect(() => {
    if (!currentUserId || !initialConversationId || isLoadingInbox || isPendingSchema) {
      return
    }
    const validConvId = normalizeUuid(initialConversationId)
    if (!validConvId) return
    if (handledInitialConvRef.current === validConvId) return

    handledInitialConvRef.current = validConvId
    let active = true

    Promise.resolve().then(async () => {
      if (!active) return
      let target = conversations.find((c) => c.conversationId === validConvId)

      if (!target) {
        const refreshed = await fetchInboxConversations()
        if (!active) return
        if (!refreshed.error && !refreshed.isPendingSchema) {
          setConversations(refreshed.conversations)
          target = refreshed.conversations.find((c) => c.conversationId === validConvId)
        }
      }

      if (!active) return

      if (!target) {
        setSelectedConversationId(null)
        setConversationAccessNotice(
          'This conversation is no longer accessible. You may have left or been removed from it.'
        )
        onClearInitialConversation?.()
        return
      }

      setConversationAccessNotice(null)
      setSelectedConversationId(target.conversationId)
      void loadMessagesForConversation(target.conversationId)
      if (target.type === 'group') {
        void loadGroupRoster(target.conversationId)
      } else {
        setActiveGroupMembers([])
      }
      onClearInitialConversation?.()
    })

    return () => {
      active = false
    }
  }, [
    conversations,
    currentUserId,
    initialConversationId,
    isLoadingInbox,
    isPendingSchema,
    loadGroupRoster,
    loadMessagesForConversation,
    onClearInitialConversation,
  ])

  // Subscribe to user's own `conversation_participants` updates (unread & inbox sync)
  useEffect(() => {
    if (!currentUserId || isPendingSchema) return

    const unsubscribe = subscribeToInboxSummaryRealtime({
      userId: currentUserId,
      onStatusChange: (status) => {
        setSummaryRealtimeStatus(status)
        if (status === 'disconnected' || status === 'reconnecting' || status === 'closed') {
          wasDisconnectedRef.current = true
        } else if (status === 'subscribed' && wasDisconnectedRef.current) {
          wasDisconnectedRef.current = false
          void refreshConversations()
          const activeId = selectedConversationIdRef.current
          if (activeId) {
            void loadMessagesForConversation(activeId, { silent: true })
          }
        }
      },
      onInboxChange: () => {
        void refreshConversations()
      },
    })

    return () => {
      unsubscribe()
    }
  }, [
    currentUserId,
    isPendingSchema,
    loadMessagesForConversation,
    refreshConversations,
  ])

  // Subscribe to Supabase Realtime Presence for online students
  useEffect(() => {
    if (!currentUserId || isPendingSchema) return

    const fullName =
      currentUserProfile?.full_name || session?.user?.email || 'Campus Student'

    const unsubscribe = subscribeToCampusPresence({
      userId: currentUserId,
      fullName,
      onStatusChange: (status) => {
        setPresenceStatus(status)
      },
      onOnlineUsersChange: (onlineSet) => {
        setOnlineUserIds(onlineSet)
      },
    })

    return () => {
      unsubscribe()
    }
  }, [currentUserId, currentUserProfile?.full_name, isPendingSchema, session?.user?.email])

  // Subscribe STRICTLY to the currently selected conversation (messages + receipts + typing)
  useEffect(() => {
    if (!currentUserId || !selectedConversationId || isPendingSchema) return

    const senderDisplayName =
      currentUserProfile?.full_name || session?.user?.email || 'Student'

    const sub = subscribeToConversationRealtime({
      conversationId: selectedConversationId,
      userId: currentUserId,
      senderName: senderDisplayName,
      onStatusChange: (status) => {
        setThreadRealtimeStatus(status)
        if (status === 'disconnected' || status === 'reconnecting' || status === 'closed') {
          wasDisconnectedRef.current = true
        } else if (status === 'subscribed' && wasDisconnectedRef.current) {
          wasDisconnectedRef.current = false
          void loadMessagesForConversation(selectedConversationId, { silent: true })
        }
      },
      onMessageInsert: (incoming) => {
        const cachedSender = activeGroupMembersRef.current[incoming.senderId]
        const enriched: InboxMessage = {
          ...incoming,
          senderName: incoming.senderName || cachedSender?.fullName || null,
          senderAvatarUrl: incoming.senderAvatarUrl || cachedSender?.avatarUrl || null,
        }
        setMessages((prev) => mergeMessageChronologically(prev, enriched))
        if (
          incoming.hasAttachment &&
          (!incoming.attachments || incoming.attachments.length === 0)
        ) {
          void fetchMessageWithAttachments(incoming.id).then((hydrated) => {
            if (
              hydrated &&
              selectedConversationIdRef.current === hydrated.conversationId
            ) {
              setMessages((prev) => mergeMessageChronologically(prev, hydrated))
            }
          })
        }
        setTypingUsers((prev) => {
          if (!prev[incoming.senderId]) return prev
          const next = { ...prev }
          delete next[incoming.senderId]
          return next
        })

        if (incoming.senderId !== currentUserId) {
          void acknowledgeConversationDelivered(selectedConversationId)
          const isPageVisible =
            typeof document === 'undefined' || document.visibilityState === 'visible'
          if (isPageVisible) {
            void markConversationRead(selectedConversationId)
            setConversations((prev) =>
              prev.map((c) =>
                c.conversationId === selectedConversationId ? { ...c, unreadCount: 0 } : c
              )
            )
          }
        }
      },
      onReceiptUpdate: () => {
        void refreshReceipts(selectedConversationId)
      },
      onTypingEvent: (senderId, senderName, isTyping) => {
        setTypingUsers((prev) => {
          if (!isTyping) {
            if (!prev[senderId]) return prev
            const next = { ...prev }
            delete next[senderId]
            return next
          }
          const resolvedName =
            activeGroupMembersRef.current[senderId]?.fullName || senderName
          return {
            ...prev,
            [senderId]: {
              userId: senderId,
              fullName: resolvedName,
              expiresAt: Date.now() + 3500,
            },
          }
        })
      },
    })

    sendTypingRef.current = sub.sendTyping

    return () => {
      if (typingStopTimerRef.current !== null) {
        window.clearTimeout(typingStopTimerRef.current)
        typingStopTimerRef.current = null
      }
      sub.sendTyping(false)
      sendTypingRef.current = null
      sub.unsubscribe()
    }
  }, [
    currentUserId,
    currentUserProfile?.full_name,
    isPendingSchema,
    loadMessagesForConversation,
    refreshReceipts,
    selectedConversationId,
    session?.user?.email,
  ])

  // Auto-prune stale typing indicators every second while typing activity exists
  const activeTypingCount = Object.keys(typingUsers).length
  useEffect(() => {
    if (activeTypingCount === 0) return

    const timer = window.setInterval(() => {
      const now = Date.now()
      setTypingUsers((prev) => {
        let changed = false
        const next: Record<string, TypingUserInfo> = {}
        for (const [id, info] of Object.entries(prev)) {
          if (info.expiresAt > now) {
            next[id] = info
          } else {
            changed = true
          }
        }
        return changed ? next : prev
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [activeTypingCount])

  // Auto-scroll to latest message when thread changes
  useEffect(() => {
    if (!selectedConversationId || messages.length === 0) return
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, selectedConversationId])

  // Debounced student directory search while New Message modal is open
  useEffect(() => {
    if (!isNewMessageOpen || !currentUserId) return

    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setIsSearchingStudents(true)
      setStudentSearchError(null)
      searchRegisteredStudents(studentQuery, currentUserId, {
        signal: controller.signal,
      }).then((res) => {
        if (controller.signal.aborted) return
        setStudentResults(res.students)
        setStudentSearchError(res.error)
        setIsSearchingStudents(false)
      })
    }, 180)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [isNewMessageOpen, studentQuery, currentUserId])

  const filteredConversations = useMemo(
    () => filterConversations(conversations, conversationSearch),
    [conversations, conversationSearch]
  )

  const selectedConversation = useMemo(
    () =>
      conversations.find((c) => c.conversationId === selectedConversationId) || null,
    [conversations, selectedConversationId]
  )

  const totalUnreadCount = useMemo(
    () => conversations.reduce((sum, conv) => sum + conv.unreadCount, 0),
    [conversations]
  )

  const effectiveOnlineIds = useMemo(
    () => (isBrowserOnline ? onlineUserIds : new Set<string>()),
    [isBrowserOnline, onlineUserIds]
  )

  const combinedConnectionStatus: InboxRealtimeStatus = useMemo(() => {
    if (!isBrowserOnline) return 'disconnected'
    if (selectedConversationId) {
      if (threadRealtimeStatus === 'subscribed') return 'subscribed'
      if (threadRealtimeStatus === 'disconnected') return 'reconnecting'
      return threadRealtimeStatus
    }
    if (summaryRealtimeStatus === 'subscribed' || presenceStatus === 'subscribed') {
      return 'subscribed'
    }
    return summaryRealtimeStatus
  }, [
    isBrowserOnline,
    presenceStatus,
    selectedConversationId,
    summaryRealtimeStatus,
    threadRealtimeStatus,
  ])

  const typingLabel = useMemo(() => {
    const active = Object.values(typingUsers)
    if (active.length === 0) return null
    if (active.length === 1) return `${active[0].fullName} is typing...`
    if (active.length === 2) {
      return `${active[0].fullName} and ${active[1].fullName} are typing...`
    }
    return `${active.length} students are typing...`
  }, [typingUsers])

  const clearPendingAttachment = useCallback(() => {
    uploadAbortRef.current?.()
    uploadAbortRef.current = null
    setPendingAttachment((prev) => {
      if (prev?.localPreviewUrl && prev.localPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(prev.localPreviewUrl)
      }
      return null
    })
    if (attachmentInputRef.current) {
      attachmentInputRef.current.value = ''
    }
  }, [])

  const handleSelectConversation = (conversationId: string) => {
    if (typingStopTimerRef.current !== null) {
      window.clearTimeout(typingStopTimerRef.current)
      typingStopTimerRef.current = null
    }
    sendTypingRef.current?.(false)
    clearPendingAttachment()
    setTypingUsers({})
    setActiveReceipts([])
    setSelectedConversationId(conversationId)
    setSendError(null)
    setIsGroupInfoOpen(false)
    void loadMessagesForConversation(conversationId)

    const targetConv = conversations.find((c) => c.conversationId === conversationId)
    if (targetConv?.type === 'group') {
      void loadGroupRoster(conversationId)
    } else {
      setActiveGroupMembers([])
    }

    window.setTimeout(() => {
      composerInputRef.current?.focus()
    }, 50)
  }

  const handleGroupCreated = async (conversationId: string) => {
    setTypingUsers({})
    setActiveReceipts([])
    setSelectedConversationId(conversationId)
    setSendError(null)
    await refreshConversations()
    await Promise.all([
      loadMessagesForConversation(conversationId),
      loadGroupRoster(conversationId),
    ])
    window.setTimeout(() => {
      composerInputRef.current?.focus()
    }, 50)
  }

  const handleGroupUpdated = async () => {
    await refreshConversations()
    if (selectedConversationId) {
      await Promise.all([
        loadGroupRoster(selectedConversationId),
        refreshReceipts(selectedConversationId),
      ])
    }
  }

  const handleGroupLeft = (conversationId: string) => {
    setConversations((prev) =>
      prev.filter((c) => c.conversationId !== conversationId)
    )
    if (selectedConversationId === conversationId) {
      setSelectedConversationId(null)
      setMessages([])
      setActiveGroupMembers([])
      setActiveReceipts([])
      setTypingUsers({})
    }
  }

  const handleOpenNewMessage = () => {
    setStudentQuery('')
    setStudentSearchError(null)
    setIsNewMessageOpen(true)
  }

  const handleStartDirectChat = async (peer: InboxPeer) => {
    if (startingPeerId) return
    setStartingPeerId(peer.id)
    setStudentSearchError(null)

    const res = await startDirectConversation(peer.id)
    setStartingPeerId(null)

    if (res.isPendingSchema) {
      setIsPendingSchema(true)
      setIsNewMessageOpen(false)
      return
    }

    if (res.error || !res.conversationId) {
      setStudentSearchError(res.error || 'Could not start conversation.')
      return
    }

    setIsNewMessageOpen(false)
    setTypingUsers({})
    setActiveReceipts([])
    setSelectedConversationId(res.conversationId)
    await refreshConversations()
    await loadMessagesForConversation(res.conversationId)
    window.setTimeout(() => {
      composerInputRef.current?.focus()
    }, 50)
  }

  const handleDraftChange = (nextValue: string) => {
    setDraft(nextValue)

    if (!selectedConversationId || !sendTypingRef.current) return

    if (!nextValue.trim()) {
      lastTypingSentAtRef.current = 0
      if (typingStopTimerRef.current !== null) {
        window.clearTimeout(typingStopTimerRef.current)
        typingStopTimerRef.current = null
      }
      sendTypingRef.current(false)
      return
    }

    const now = Date.now()
    if (now - lastTypingSentAtRef.current >= 1200) {
      lastTypingSentAtRef.current = now
      sendTypingRef.current(true)
    }

    if (typingStopTimerRef.current !== null) {
      window.clearTimeout(typingStopTimerRef.current)
    }
    typingStopTimerRef.current = window.setTimeout(() => {
      lastTypingSentAtRef.current = 0
      sendTypingRef.current?.(false)
    }, 2500)
  }

  const submitMessageAttempt = async (
    conversationId: string,
    text: string,
    nonce: string
  ) => {
    if (!currentUserId) return

    const optimisticMsg: InboxMessage = {
      id: `optimistic:${nonce}`,
      conversationId,
      senderId: currentUserId,
      senderName: currentUserProfile?.full_name || null,
      senderAvatarUrl: currentUserProfile?.avatar_url || null,
      content: text,
      clientNonce: nonce,
      createdAt: new Date().toISOString(),
      optimisticStatus: 'sending',
      optimisticError: null,
    }

    setMessages((prev) => mergeMessageChronologically(prev, optimisticMsg))
    setSendError(null)

    const result = await sendDirectMessage(conversationId, text, nonce)

    if (result.error || !result.message) {
      const errorMsg = result.error || 'Message could not be sent. Check connection and retry.'
      setMessages((prev) =>
        prev.map((m) =>
          m.clientNonce === nonce && m.optimisticStatus
            ? { ...m, optimisticStatus: 'failed', optimisticError: errorMsg }
            : m
        )
      )
      setSendError(errorMsg)
      return
    }

    const savedMessage = result.message
    setMessages((prev) => mergeMessageChronologically(prev, savedMessage))
    void refreshReceipts(conversationId)

    setConversations((prev) => {
      const updated = prev.map((c) =>
        c.conversationId === conversationId
          ? {
              ...c,
              lastMessageAt: savedMessage.createdAt,
              lastMessagePreview: savedMessage.content.slice(0, 120),
              unreadCount: 0,
            }
          : c
      )
      return updated.sort((a, b) => {
        const aTime = new Date(a.lastMessageAt || a.createdAt).getTime()
        const bTime = new Date(b.lastMessageAt || b.createdAt).getTime()
        return bTime - aTime
      })
    })
  }

  const handleAttachmentFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const check = validateChatAttachment(file)
    if (!check.valid || !check.kind) {
      setSendError(check.error || 'Unsupported attachment.')
      if (attachmentInputRef.current) {
        attachmentInputRef.current.value = ''
      }
      return
    }

    setSendError(null)
    setPendingAttachment((prev) => {
      if (prev?.localPreviewUrl && prev.localPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(prev.localPreviewUrl)
      }
      return {
        file,
        normalizedMime: check.normalizedMime,
        kind: check.kind as 'image' | 'document',
        localPreviewUrl: check.kind === 'image' ? URL.createObjectURL(file) : null,
        progress: 0,
        status: 'ready',
        error: null,
      }
    })

    if (attachmentInputRef.current) {
      attachmentInputRef.current.value = ''
    }
  }

  const sendAttachmentAttempt = async (
    conversationId: string,
    attachmentDraft: PendingAttachmentDraft,
    captionText: string,
    nonce: string
  ) => {
    if (!currentUserId) return

    const previewBlobUrl = attachmentDraft.localPreviewUrl
    if (previewBlobUrl) {
      setOptimisticPreviewByNonce((prev) => ({ ...prev, [nonce]: previewBlobUrl }))
    }

    const optimisticAttachmentMsg: InboxMessage = {
      id: `optimistic:${nonce}`,
      conversationId,
      senderId: currentUserId,
      senderName: currentUserProfile?.full_name || null,
      senderAvatarUrl: currentUserProfile?.avatar_url || null,
      content: captionText,
      hasAttachment: true,
      attachments: [
        {
          id: `optimistic-att:${nonce}`,
          messageId: `optimistic:${nonce}`,
          conversationId,
          uploaderId: currentUserId,
          fileName: attachmentDraft.file.name,
          mimeType: attachmentDraft.normalizedMime,
          fileSize: attachmentDraft.file.size,
          storageBucket: CHAT_ATTACHMENTS_BUCKET,
          storagePath: '',
          createdAt: new Date().toISOString(),
        },
      ],
      clientNonce: nonce,
      createdAt: new Date().toISOString(),
      optimisticStatus: 'sending',
      optimisticError: null,
    }

    setMessages((prev) => mergeMessageChronologically(prev, optimisticAttachmentMsg))
    setPendingAttachment((prev) =>
      prev ? { ...prev, status: 'uploading', progress: 0, error: null } : null
    )

    const uploadRes = await uploadChatAttachment({
      conversationId,
      file: attachmentDraft.file,
      onProgress: (pct) => {
        setPendingAttachment((prev) =>
          prev ? { ...prev, progress: pct } : null
        )
      },
      registerAbort: (abortFn) => {
        uploadAbortRef.current = abortFn
      },
    })
    uploadAbortRef.current = null

    if (uploadRes.cancelled) {
      setMessages((prev) => prev.filter((m) => m.clientNonce !== nonce))
      setPendingAttachment((prev) =>
        prev ? { ...prev, status: 'ready', progress: 0, error: 'Upload cancelled.' } : null
      )
      return
    }

    if (uploadRes.error || !uploadRes.storagePath) {
      const uploadErrMsg = uploadRes.error || 'Attachment upload failed.'
      setMessages((prev) => prev.filter((m) => m.clientNonce !== nonce))
      setPendingAttachment((prev) =>
        prev ? { ...prev, status: 'failed', error: uploadErrMsg } : null
      )
      setSendError(uploadErrMsg)
      return
    }

    const persistRes = await sendAttachmentMessage({
      conversationId,
      caption: captionText,
      clientNonce: nonce,
      fileName: uploadRes.fileName,
      mimeType: uploadRes.mimeType,
      fileSize: uploadRes.fileSize,
      storagePath: uploadRes.storagePath,
    })

    if (persistRes.error || !persistRes.message) {
      // Clean up orphaned file in Storage whenever message record creation fails
      await deleteOrphanChatAttachment(uploadRes.storagePath)
      const saveErrMsg = persistRes.error || 'Could not save attachment message.'
      setMessages((prev) => prev.filter((m) => m.clientNonce !== nonce))
      setPendingAttachment((prev) =>
        prev ? { ...prev, status: 'failed', error: saveErrMsg } : null
      )
      setSendError(saveErrMsg)
      return
    }

    const savedMessage = persistRes.message
    setMessages((prev) => mergeMessageChronologically(prev, savedMessage))
    setPendingAttachment(null)
    if (previewBlobUrl && previewBlobUrl.startsWith('blob:')) {
      window.setTimeout(() => URL.revokeObjectURL(previewBlobUrl), 3000)
    }
    setOptimisticPreviewByNonce((prev) => {
      if (!prev[nonce]) return prev
      const next = { ...prev }
      delete next[nonce]
      return next
    })
    void refreshReceipts(conversationId)

    const previewLabel = savedMessage.content.trim()
      ? `Attachment: ${savedMessage.content.trim().slice(0, 100)}`
      : `Attachment: ${uploadRes.fileName}`

    setConversations((prev) => {
      const updated = prev.map((c) =>
        c.conversationId === conversationId
          ? {
              ...c,
              lastMessageAt: savedMessage.createdAt,
              lastMessagePreview: previewLabel.slice(0, 120),
              unreadCount: 0,
            }
          : c
      )
      return updated.sort((a, b) => {
        const aTime = new Date(a.lastMessageAt || a.createdAt).getTime()
        const bTime = new Date(b.lastMessageAt || b.createdAt).getTime()
        return bTime - aTime
      })
    })
  }

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedConversationId || !currentUserId) return
    if (pendingAttachment?.status === 'uploading') return

    const trimmed = draft.trim()
    if (!trimmed && !pendingAttachment) return

    if (typingStopTimerRef.current !== null) {
      window.clearTimeout(typingStopTimerRef.current)
      typingStopTimerRef.current = null
    }
    lastTypingSentAtRef.current = 0
    sendTypingRef.current?.(false)

    setDraft('')
    const nonce = createMessageNonce()

    if (pendingAttachment) {
      await sendAttachmentAttempt(
        selectedConversationId,
        pendingAttachment,
        trimmed,
        nonce
      )
      return
    }

    await submitMessageAttempt(selectedConversationId, trimmed, nonce)
  }

  const handleRetryFailedMessage = (msg: InboxMessage) => {
    if (!msg.clientNonce) return
    void submitMessageAttempt(msg.conversationId, msg.content, msg.clientNonce)
  }

  const handleDismissFailedMessage = (msgId: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== msgId))
  }

  const handleOpenPeerProfile = (peerId: string | null | undefined) => {
    if (!peerId) return
    setProfileModalUserId(peerId)
  }

  const handleManualRefresh = () => {
    if (!currentUserId) return
    setIsLoadingInbox(true)
    void refreshConversations()
    if (selectedConversationId) {
      void loadMessagesForConversation(selectedConversationId, { silent: true })
    }
  }

  return (
    <div className="h-[100dvh] w-full overflow-hidden bg-[#E9E7D8] text-[#050505] flex flex-col">
      <TopNav
        currentView="community"
        session={session}
        userDisplayName={currentUserProfile?.full_name}
        onNavigateToHome={onNavigateToHome}
        onNavigateToCommunity={() => setSelectedConversationId(null)}
        onNavigateToConversation={(convId) => {
          handledInitialConvRef.current = null
          if (onNavigateToConversation) {
            onNavigateToConversation(convId)
          } else {
            const exists = conversations.find((c) => c.conversationId === convId)
            if (exists) {
              setConversationAccessNotice(null)
              handleSelectConversation(convId)
            } else {
              setConversationAccessNotice(
                'This conversation is no longer accessible. You may have left or been removed from it.'
              )
            }
          }
        }}
        onNavigateToHackathons={onNavigateToHackathons}
        onNavigateToMyRegistrations={onNavigateToMyRegistrations}
        onNavigateToProfile={onNavigateToProfile}
        onOpenProfile={onNavigateToProfile}
        onNavigateToLogin={() => onNavigateToLogin('community')}
        onNavigateToSignup={onNavigateToSignup}
        onSignOut={onSignOut}
      />

      {/* Full-viewport workspace below TopNav (reserves space above mobile bottom nav bar) */}
      <main className="flex-1 min-h-0 w-full flex overflow-hidden border-t-[2.5px] border-[#050505] pb-[62px] md:pb-0">
        {!currentUserId ? (
          /* Unauthenticated Guard — Private student messaging requires login */
          <section className="flex-1 flex items-center justify-center p-6 bg-[#E9E7D8]">
            <div className="w-full max-w-lg rounded-[28px] border-[2.5px] border-[#050505] bg-[#fffef8] p-8 text-center shadow-[6px_6px_0_#050505]">
              <div className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-2xl border-[2.5px] border-[#050505] bg-[#F5F04A] text-[#050505] shadow-[3px_3px_0_#050505]">
                <MessageSquare size={30} />
              </div>
              <h1 className="display-font text-3xl uppercase tracking-tight text-[#050505]">
                Campus Direct Messages
              </h1>
              <p className="mt-3 text-sm font-medium text-[#050505]/75 leading-relaxed">
                Sign in with your HackhIt student account to message fellow builders,
                teammates, and competitors privately.
              </p>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => onNavigateToLogin('community')}
                  className={MSG_BTN_PRIMARY_PILL}
                >
                  Sign In to Inbox
                </button>
                <button
                  type="button"
                  onClick={onNavigateToSignup}
                  className={MSG_BTN_SECONDARY_PILL}
                >
                  Create Student Account
                </button>
                <button
                  type="button"
                  onClick={onNavigateToFeed}
                  className={MSG_BTN_SECONDARY_PILL}
                >
                  <Newspaper size={14} />
                  <span>Campus Feed</span>
                </button>
              </div>
            </div>
          </section>
        ) : isPendingSchema ? (
          /* Pending Database Migration Notice */
          <section className="flex-1 flex items-center justify-center p-6 bg-[#E9E7D8]">
            <div className="w-full max-w-xl rounded-[28px] border-[2.5px] border-[#050505] bg-[#fffef8] p-8 shadow-[6px_6px_0_#050505]">
              <div className="flex items-start gap-4">
                <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505]">
                  <AlertTriangle size={24} />
                </div>
                <div className="min-w-0">
                  <h1 className="display-font text-2xl uppercase text-[#050505]">
                    Messaging Schema Setup Required
                  </h1>
                  <p className="mt-2 text-sm text-[#050505]/80 leading-relaxed">
                    Your inbox UI is ready, but the Supabase messaging tables (
                    <code className="rounded bg-[#E9E7D8] px-1.5 py-0.5 text-xs font-bold">
                      conversations
                    </code>
                    ,{' '}
                    <code className="rounded bg-[#E9E7D8] px-1.5 py-0.5 text-xs font-bold">
                      conversation_participants
                    </code>
                    ,{' '}
                    <code className="rounded bg-[#E9E7D8] px-1.5 py-0.5 text-xs font-bold">
                      messages
                    </code>
                    ) are not yet deployed on this Supabase project.
                  </p>
                  <p className="mt-2 text-xs font-bold text-[#050505]/70">
                    Run{' '}
                    <code className="rounded bg-[#E9E7D8] px-1.5 py-0.5">
                      supabase/migrations/20260406000000_community_inbox.sql
                    </code>{' '}
                    in the Supabase SQL Editor, then click Check Schema Again.
                  </p>
                </div>
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  className={MSG_BTN_PRIMARY_PILL}
                >
                  <RefreshCw size={14} />
                  <span>Check Schema Again</span>
                </button>
                <button
                  type="button"
                  onClick={onNavigateToFeed}
                  className={MSG_BTN_SECONDARY_PILL}
                >
                  <Newspaper size={14} />
                  <span>Open Campus Feed</span>
                </button>
              </div>
            </div>
          </section>
        ) : (
          /* Instagram-DM Split Inbox Layout */
          <>
            {/* LEFT SIDEBAR: Profile Header + Search + Conversation List */}
            <aside
              aria-label="Conversations sidebar"
              className={`${
                selectedConversationId ? 'hidden md:flex' : 'flex'
              } w-full md:w-[360px] lg:w-[410px] shrink-0 flex-col min-h-0 bg-[#fffef8] md:border-r-[2.5px] border-[#050505]`}
            >
              {/* Sidebar Profile & Actions Header */}
              <div className="h-[72px] px-3 sm:px-4 border-b-[2.5px] border-[#050505] bg-[#fffef8] flex items-center justify-between gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigateToProfile?.(currentUserId)}
                  className="flex items-center gap-2.5 min-w-0 text-left group cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#050505] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f6f04a]"
                  title="Open your student profile"
                >
                  <AvatarCircle
                    name={currentUserProfile?.full_name || session?.user?.email}
                    avatarUrl={currentUserProfile?.avatar_url}
                    sizeClass="h-10 w-10 text-xs"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-black text-[#050505] group-hover:underline">
                        {currentUserProfile?.full_name || 'Student Inbox'}
                      </span>
                      {totalUnreadCount > 0 && (
                        <span className="rounded-full border border-[#050505] bg-[#f6f04a] px-1.5 py-0.5 text-[10px] font-black leading-none text-[#050505]">
                          {totalUnreadCount}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] font-semibold text-[#050505]/65">
                      {currentUserProfile?.university || 'HackhIt Messages'}
                    </p>
                  </div>
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={onNavigateToFeed}
                    title="Open Campus Feed"
                    aria-label="Feed"
                    className={`${MSG_BTN_SECONDARY_PILL} min-w-[68px] sm:min-w-[74px] !px-2.5 text-[11px]`}
                  >
                    <Newspaper size={14} className="shrink-0" />
                    <span>Feed</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCreateGroupOpen(true)}
                    title="Create Group"
                    aria-label="Create Group"
                    className={`${MSG_BTN_SECONDARY_PILL} min-w-[68px] sm:min-w-[74px] !px-2.5 text-[11px]`}
                  >
                    <Users size={14} className="shrink-0" />
                    <span>Group</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenNewMessage}
                    title="New Message"
                    aria-label="New Message"
                    className={`${MSG_BTN_PRIMARY_PILL} min-w-[68px] sm:min-w-[74px] !px-2.5 text-[11px]`}
                  >
                    <SquarePen size={14} className="shrink-0" />
                    <span>New</span>
                  </button>
                </div>
              </div>

              {/* Search Conversations Input */}
              <div className="px-4 py-3 border-b border-[#050505]/15 bg-[#fffef8]">
                <div className="relative flex items-center">
                  <Search
                    size={15}
                    className="pointer-events-none absolute left-3.5 text-[#050505]/65"
                  />
                  <input
                    type="search"
                    value={conversationSearch}
                    onChange={(e) => setConversationSearch(e.target.value)}
                    placeholder="Search conversations..."
                    aria-label="Search conversations"
                    className="h-10 w-full rounded-full border-[2.5px] border-[#050505] bg-[#E9E7D8] pl-9 pr-10 text-xs font-semibold text-[#050505] placeholder:text-[#050505]/50 focus:bg-[#FFFFFF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#050505] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f6f04a] transition-colors"
                  />
                  {conversationSearch && (
                    <button
                      type="button"
                      onClick={() => setConversationSearch('')}
                      aria-label="Clear search"
                      className="absolute right-2 grid h-6 w-6 place-items-center rounded-full border-[1.5px] border-[#050505] bg-[#f6f04a] text-[#050505] hover:bg-[#050505] hover:text-[#f6f04a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#050505] cursor-pointer"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>

              {/* Conversation List */}
              <div className="flex-1 overflow-y-auto min-h-0">
                {conversationAccessNotice && (
                  <div className="m-3 flex items-start justify-between gap-2 rounded-2xl border-[2px] border-[#050505] bg-[#F5F04A] p-3 text-xs font-bold text-[#050505]">
                    <span>{conversationAccessNotice}</span>
                    <button
                      type="button"
                      onClick={() => setConversationAccessNotice(null)}
                      aria-label="Dismiss access notice"
                      className="shrink-0 grid h-5 w-5 place-items-center rounded-full hover:bg-[#050505] hover:text-[#F5F04A] cursor-pointer"
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
                {isLoadingInbox ? (
                  <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
                    <Loader2 size={26} className="animate-spin text-[#050505]" />
                    <p className="mt-2.5 text-xs font-bold uppercase tracking-wider text-[#050505]/70">
                      Loading messages...
                    </p>
                  </div>
                ) : inboxError ? (
                  <div className="m-4 rounded-2xl border-[2px] border-[#050505] bg-[#E9E7D8] p-4 text-center">
                    <p className="text-xs font-bold text-[#050505]">{inboxError}</p>
                    <button
                      type="button"
                      onClick={handleManualRefresh}
                      className={`${MSG_BTN_PRIMARY_PILL} mt-3`}
                    >
                      <RefreshCw size={13} />
                      <span>Retry</span>
                    </button>
                  </div>
                ) : conversations.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-14 px-6 text-center">
                    <div className="grid h-14 w-14 place-items-center rounded-2xl border-[2.5px] border-[#050505] bg-[#f6f04a] text-[#050505] shadow-[3px_3px_0_#050505]">
                      <MessageSquare size={24} />
                    </div>
                    <h2 className="mt-4 text-sm font-black uppercase tracking-wide text-[#050505]">
                      No Conversations Yet
                    </h2>
                    <p className="mt-1.5 text-xs font-medium text-[#050505]/70 leading-relaxed">
                      Search registered students for 1:1 chats or create a group.
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={handleOpenNewMessage}
                        className={MSG_BTN_PRIMARY_PILL}
                      >
                        <SquarePen size={14} />
                        <span>Start a Chat</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsCreateGroupOpen(true)}
                        className={MSG_BTN_SECONDARY_PILL}
                      >
                        <Users size={14} />
                        <span>Create Group</span>
                      </button>
                    </div>
                  </div>
                ) : filteredConversations.length === 0 ? (
                  <div className="py-12 px-6 text-center">
                    <p className="text-xs font-bold text-[#050505]/70">
                      No conversations match &ldquo;{conversationSearch}&rdquo;.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-[#050505]/10">
                    {filteredConversations.map((conv) => {
                      const isActive = conv.conversationId === selectedConversationId
                      const isGroup = conv.type === 'group'
                      const isPeerOnline =
                        !isGroup &&
                        Boolean(conv.otherUser?.id && effectiveOnlineIds.has(conv.otherUser.id))
                      const displayTitle = isGroup
                        ? conv.title || 'Campus Group'
                        : conv.otherUser?.fullName || conv.title || 'Campus Student'
                      const displayAvatar = isGroup
                        ? conv.avatarUrl
                        : conv.otherUser?.avatarUrl
                      const previewText =
                        conv.lastMessagePreview || 'No messages yet — say hello'

                      return (
                        <li key={conv.conversationId}>
                          <button
                            type="button"
                            onClick={() => handleSelectConversation(conv.conversationId)}
                            className={`w-full px-4 py-3.5 flex items-center gap-3 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#050505] ${
                              isActive
                                ? 'bg-[#FBF6BE] text-[#050505] border-l-[4px] border-l-[#050505]'
                                : 'bg-[#fffef8] text-[#050505] hover:bg-[#E9E7D8]/70'
                            }`}
                          >
                            <div className="relative shrink-0">
                              {isGroup && !displayAvatar ? (
                                <div
                                  aria-hidden="true"
                                  className="h-12 w-12 shrink-0 rounded-full border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] grid place-items-center"
                                >
                                  <Users size={20} />
                                </div>
                              ) : (
                                <AvatarCircle
                                  name={displayTitle}
                                  avatarUrl={displayAvatar}
                                  sizeClass="h-12 w-12 text-sm"
                                />
                              )}
                              {isPeerOnline && (
                                <span
                                  title="Online now"
                                  aria-label="Online now"
                                  className="absolute bottom-0 right-0 h-3.5 w-3.5 rounded-full border-[2px] border-[#050505] bg-[#F5F04A]"
                                />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className={`truncate text-sm ${
                                      conv.unreadCount > 0 ? 'font-black' : 'font-bold'
                                    } text-[#050505]`}
                                  >
                                    {displayTitle}
                                  </span>
                                  {isGroup && (
                                    <span className="shrink-0 rounded-full border border-[#050505] bg-[#FFFFFF] px-1.5 py-0.5 text-[9px] font-black uppercase leading-none text-[#050505]">
                                      {conv.memberCount}
                                    </span>
                                  )}
                                </div>
                                <span className="shrink-0 text-[11px] font-bold text-[#050505]/65">
                                  {formatInboxTimestamp(conv.lastMessageAt)}
                                </span>
                              </div>
                              <div className="mt-0.5 flex items-center justify-between gap-2">
                                <p
                                  className={`truncate text-xs ${
                                    conv.unreadCount > 0
                                      ? 'font-bold text-[#050505]'
                                      : 'font-medium text-[#050505]/70'
                                  }`}
                                >
                                  {previewText}
                                </p>
                                {conv.unreadCount > 0 && (
                                  <span
                                    aria-label={`${conv.unreadCount} unread messages`}
                                    className="shrink-0 min-w-[20px] h-5 px-1.5 rounded-full border border-[#050505] bg-[#050505] text-[#F5F04A] text-[10px] font-black grid place-items-center"
                                  >
                                    {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </aside>

            {/* MAIN CHAT AREA */}
            <section
              aria-label="Active conversation"
              className={`${
                selectedConversationId ? 'flex' : 'hidden md:flex'
              } flex-1 flex-col min-w-0 min-h-0 bg-[#E9E7D8]`}
            >
              {!selectedConversation ? (
                /* Empty Conversation State */
                <div className="flex-1 flex items-center justify-center p-6">
                  <div className="max-w-md text-center">
                    {conversationAccessNotice && (
                      <div className="mb-5 flex items-center justify-between gap-2 rounded-2xl border-[2px] border-[#050505] bg-[#F5F04A] px-4 py-3 text-left text-xs font-bold text-[#050505] shadow-[3px_3px_0_#050505]">
                        <span>{conversationAccessNotice}</span>
                        <button
                          type="button"
                          onClick={() => setConversationAccessNotice(null)}
                          aria-label="Dismiss access notice"
                          className="shrink-0 grid h-6 w-6 place-items-center rounded-full hover:bg-[#050505] hover:text-[#F5F04A] cursor-pointer"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    )}
                    <div className="mx-auto mb-5 grid h-20 w-20 place-items-center rounded-full border-[2.5px] border-[#050505] bg-[#F5F04A] text-[#050505] shadow-[5px_5px_0_#050505]">
                      <MessageSquare size={36} />
                    </div>
                    <h1 className="display-font text-3xl uppercase tracking-tight text-[#050505]">
                      Your Messages
                    </h1>
                    <p className="mt-2.5 text-sm font-medium text-[#050505]/75 leading-relaxed">
                      Send private messages to registered HackhIt students to form hackathon
                      teams, coordinate builds, or connect across campuses.
                    </p>
                    <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={handleOpenNewMessage}
                        className={MSG_BTN_PRIMARY_PILL}
                      >
                        <SquarePen size={14} />
                        <span>Send Message</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsCreateGroupOpen(true)}
                        className={MSG_BTN_SECONDARY_PILL}
                      >
                        <Users size={14} />
                        <span>Create Group</span>
                      </button>
                      <button
                        type="button"
                        onClick={onNavigateToFeed}
                        className={MSG_BTN_SECONDARY_PILL}
                      >
                        <Newspaper size={14} />
                        <span>Browse Campus Feed</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                /* Selected Conversation Chat View */
                <>
                  {/* Conversation Header */}
                  <header className="h-[72px] px-3 sm:px-5 border-b-[2.5px] border-[#050505] bg-[#fffef8] flex items-center justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => setSelectedConversationId(null)}
                        aria-label="Back to conversations"
                        className={`${MSG_BTN_SECONDARY_ICON} md:hidden`}
                      >
                        <ArrowLeft size={16} />
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          selectedConversation.type === 'group'
                            ? setIsGroupInfoOpen(true)
                            : handleOpenPeerProfile(selectedConversation.otherUser?.id)
                        }
                        className="flex items-center gap-3 min-w-0 text-left group cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#050505] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f6f04a]"
                      >
                        {selectedConversation.type === 'group' &&
                        !selectedConversation.avatarUrl ? (
                          <div className="h-10 w-10 shrink-0 rounded-full border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] grid place-items-center">
                            <Users size={18} />
                          </div>
                        ) : (
                          <AvatarCircle
                            name={
                              selectedConversation.type === 'group'
                                ? selectedConversation.title
                                : selectedConversation.otherUser?.fullName ||
                                  selectedConversation.title
                            }
                            avatarUrl={
                              selectedConversation.type === 'group'
                                ? selectedConversation.avatarUrl
                                : selectedConversation.otherUser?.avatarUrl
                            }
                            sizeClass="h-10 w-10 text-xs"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h2 className="truncate text-sm sm:text-base font-black text-[#050505] group-hover:underline">
                              {selectedConversation.type === 'group'
                                ? selectedConversation.title || 'Campus Group'
                                : selectedConversation.otherUser?.fullName ||
                                  selectedConversation.title ||
                                  'Campus Student'}
                            </h2>
                            {selectedConversation.type === 'direct' &&
                              selectedConversation.otherUser?.id &&
                              effectiveOnlineIds.has(selectedConversation.otherUser.id) && (
                                <span className="shrink-0 inline-flex items-center gap-1 rounded-full border border-[#050505] bg-[#F5F04A] px-2 py-0.5 text-[10px] font-black uppercase leading-none text-[#050505]">
                                  Online
                                </span>
                              )}
                          </div>
                          <p className="truncate text-[11px] font-semibold text-[#050505]/65">
                            {selectedConversation.type === 'group'
                              ? (() => {
                                  const onlineGroupMembersCount = activeGroupMembers.filter(
                                    (m) => m.userId !== currentUserId && effectiveOnlineIds.has(m.userId)
                                  ).length
                                  const onlinePart =
                                    onlineGroupMembersCount > 0
                                      ? ` • ${onlineGroupMembersCount} online`
                                      : ''
                                  return `${selectedConversation.memberCount} members${onlinePart} • ${
                                    selectedConversation.myRole === 'admin'
                                      ? 'Group Admin'
                                      : 'Member'
                                  }`
                                })()
                              : selectedConversation.otherUser?.university ||
                                'HackhIt Student'}
                          </p>
                        </div>
                      </button>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        role="status"
                        aria-live="polite"
                        title={
                          combinedConnectionStatus === 'subscribed'
                            ? 'Real-time updates connected'
                            : combinedConnectionStatus === 'disconnected'
                              ? 'Network offline — waiting to reconnect'
                              : 'Reconnecting real-time channel'
                        }
                        className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border-[2px] border-[#050505] px-3 py-1 text-[10px] font-black uppercase tracking-wider select-none pointer-events-none cursor-default ${
                          combinedConnectionStatus === 'subscribed'
                            ? 'bg-[#FBF6BE] text-[#050505]'
                            : combinedConnectionStatus === 'disconnected'
                              ? 'bg-[#050505] text-[#f6f04a]'
                              : 'bg-[#E9E7D8] text-[#050505]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 rounded-full ${
                            combinedConnectionStatus === 'subscribed'
                              ? 'bg-[#050505]'
                              : combinedConnectionStatus === 'disconnected'
                                ? 'bg-[#f6f04a]'
                                : 'bg-[#050505]/50'
                          }`}
                        />
                        {combinedConnectionStatus === 'subscribed' ? (
                          <Wifi size={11} />
                        ) : (
                          <WifiOff size={11} />
                        )}
                        <span>
                          {combinedConnectionStatus === 'subscribed'
                            ? 'Live'
                            : combinedConnectionStatus === 'disconnected'
                              ? 'Offline'
                              : 'Syncing'}
                        </span>
                      </span>

                      <button
                        type="button"
                        onClick={() => {
                          void loadMessagesForConversation(
                            selectedConversation.conversationId,
                            { silent: true }
                          )
                          if (selectedConversation.type === 'group') {
                            void loadGroupRoster(selectedConversation.conversationId)
                          }
                        }}
                        aria-label="Refresh chat"
                        title="Refresh chat"
                        className={MSG_BTN_SECONDARY_ICON}
                      >
                        <RefreshCw size={15} />
                      </button>

                      {selectedConversation.type === 'group' ? (
                        <button
                          type="button"
                          onClick={() => setIsGroupInfoOpen(true)}
                          aria-label="Group Info"
                          className={`${MSG_BTN_SECONDARY_PILL} !w-10 sm:!w-auto !px-0 sm:!px-3.5 !rounded-[12px] sm:!rounded-full text-xs`}
                        >
                          <Settings size={14} className="shrink-0" />
                          <span className="hidden sm:inline">Group Info</span>
                        </button>
                      ) : (
                        selectedConversation.otherUser?.id && (
                          <button
                            type="button"
                            onClick={() =>
                              handleOpenPeerProfile(selectedConversation.otherUser?.id)
                            }
                            aria-label="Profile"
                            className={`${MSG_BTN_SECONDARY_PILL} !w-10 sm:!w-auto !px-0 sm:!px-3.5 !rounded-[12px] sm:!rounded-full text-xs`}
                          >
                            <User size={14} className="shrink-0" />
                            <span className="hidden sm:inline">Profile</span>
                          </button>
                        )
                      )}
                    </div>
                  </header>

                  {/* Chronological Message Thread */}
                  <div className="flex-1 overflow-y-auto min-h-0 px-3 sm:px-6 py-4 space-y-2.5">
                    {isLoadingMessages ? (
                      <div className="flex flex-col items-center justify-center py-20 text-center">
                        <Loader2 size={28} className="animate-spin text-[#050505]" />
                        <p className="mt-2.5 text-xs font-bold uppercase tracking-wider text-[#050505]/70">
                          Loading conversation...
                        </p>
                      </div>
                    ) : messagesError ? (
                      <div className="mx-auto my-8 max-w-md rounded-2xl border-[2px] border-[#050505] bg-[#fffef8] p-5 text-center shadow-[3px_3px_0_#050505]">
                        <p className="text-xs font-bold text-[#050505]">{messagesError}</p>
                        <button
                          type="button"
                          onClick={() =>
                            void loadMessagesForConversation(
                              selectedConversation.conversationId
                            )
                          }
                          className={`${MSG_BTN_PRIMARY_PILL} mt-3`}
                        >
                          <RefreshCw size={13} />
                          <span>Retry</span>
                        </button>
                      </div>
                    ) : messages.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
                        {selectedConversation.type === 'group' &&
                        !selectedConversation.avatarUrl ? (
                          <div className="h-16 w-16 rounded-full border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] grid place-items-center">
                            <Users size={28} />
                          </div>
                        ) : (
                          <AvatarCircle
                            name={
                              selectedConversation.type === 'group'
                                ? selectedConversation.title
                                : selectedConversation.otherUser?.fullName
                            }
                            avatarUrl={
                              selectedConversation.type === 'group'
                                ? selectedConversation.avatarUrl
                                : selectedConversation.otherUser?.avatarUrl
                            }
                            sizeClass="h-16 w-16 text-lg"
                          />
                        )}
                        <h3 className="mt-3 text-base font-black text-[#050505]">
                          {selectedConversation.type === 'group'
                            ? selectedConversation.title || 'Campus Group'
                            : selectedConversation.otherUser?.fullName ||
                              'Campus Student'}
                        </h3>
                        <p className="text-xs font-semibold text-[#050505]/65">
                          {selectedConversation.type === 'group'
                            ? `${selectedConversation.memberCount} members`
                            : selectedConversation.otherUser?.university || ''}
                        </p>
                        <p className="mt-3 max-w-xs text-xs font-medium text-[#050505]/75">
                          {selectedConversation.type === 'group'
                            ? 'No visible messages yet. Start the group conversation below!'
                            : 'No messages yet. Say hello to start your 1:1 conversation!'}
                        </p>
                      </div>
                    ) : (
                      messages.map((msg) => {
                        const isMine = msg.senderId === currentUserId
                        const isGroup = selectedConversation.type === 'group'
                        const cachedMember = activeGroupMembersMap[msg.senderId]
                        const senderDisplayName =
                          msg.senderName || cachedMember?.fullName || 'Group Member'
                        const senderAvatar =
                          msg.senderAvatarUrl || cachedMember?.avatarUrl || null
                        const receipt = isMine
                          ? computeMessageDeliveryReceipt(msg, currentUserId, activeReceipts)
                          : null

                        const readTooltip =
                          receipt && receipt.readBy.length > 0
                            ? `Read by ${receipt.readBy.map((r) => r.fullName).join(', ')}`
                            : receipt && receipt.deliveredTo.length > 0
                              ? `Delivered to ${receipt.deliveredTo
                                  .map((r) => r.fullName)
                                  .join(', ')}`
                              : undefined

                        return (
                          <div
                            key={msg.id}
                            className={`flex flex-col ${
                              isMine ? 'items-end' : 'items-start'
                            }`}
                          >
                            {isGroup && !isMine && (
                              <button
                                type="button"
                                onClick={() => handleOpenPeerProfile(msg.senderId)}
                                className="mb-1 flex items-center gap-1.5 text-left cursor-pointer group"
                              >
                                <AvatarCircle
                                  name={senderDisplayName}
                                  avatarUrl={senderAvatar}
                                  sizeClass="h-5 w-5 text-[9px]"
                                />
                                <span className="text-[11px] font-black text-[#050505]/80 group-hover:underline">
                                  {senderDisplayName}
                                </span>
                              </button>
                            )}
                            <div
                              className={`max-w-[82%] sm:max-w-[70%] rounded-2xl px-3.5 py-2.5 ${
                                isMine
                                  ? 'border-[2px] border-[#050505] shadow-[2px_2px_0_#050505] bg-[#F5F04A] text-[#050505] rounded-br-sm'
                                  : 'border-[2.5px] border-[#050505] shadow-[3px_3px_0_#050505] bg-[#E9E7D8] text-[#050505] rounded-bl-sm'
                              } ${msg.optimisticStatus === 'sending' ? 'opacity-85' : ''}`}
                            >
                              {msg.attachments &&
                                msg.attachments.map((att) => (
                                  <ChatAttachmentPreview
                                    key={att.id}
                                    attachment={att}
                                    localPreviewUrl={
                                      msg.clientNonce
                                        ? optimisticPreviewByNonce[msg.clientNonce] || null
                                        : null
                                    }
                                    isOptimistic={Boolean(msg.optimisticStatus)}
                                    onOpenImageLightbox={(url, fileName) =>
                                      setLightboxImage({ url, fileName })
                                    }
                                  />
                                ))}

                              {msg.content.trim().length > 0 && (
                                <p className="whitespace-pre-wrap break-words text-sm font-medium leading-relaxed text-[#050505]">
                                  {msg.content}
                                </p>
                              )}
                              <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] font-bold text-[#050505]/75">
                                <span>{formatMessageTime(msg.createdAt)}</span>
                                {isMine && receipt && (
                                  <span
                                    title={readTooltip}
                                    className="inline-flex items-center gap-0.5 text-[#050505]"
                                  >
                                    {receipt.state === 'sending' ? (
                                      <>
                                        <Clock size={11} />
                                        <span>Sending</span>
                                      </>
                                    ) : receipt.state === 'failed' ? (
                                      <>
                                        <AlertCircle size={11} />
                                        <span>Failed</span>
                                      </>
                                    ) : receipt.state === 'sent' ? (
                                      <>
                                        <Check size={11} />
                                        <span>Sent</span>
                                      </>
                                    ) : receipt.state === 'delivered' ? (
                                      <>
                                        <CheckCheck size={11} />
                                        <span>Delivered</span>
                                      </>
                                    ) : (
                                      <>
                                        <CheckCheck size={11} />
                                        <span>
                                          {isGroup
                                            ? receipt.readBy.length >= receipt.totalRecipients
                                              ? 'Read by All'
                                              : `Read by ${receipt.readBy.length}/${receipt.totalRecipients}`
                                            : 'Read'}
                                        </span>
                                      </>
                                    )}
                                  </span>
                                )}
                              </div>

                              {isMine && msg.optimisticStatus === 'failed' && (
                                <div className="mt-2 flex items-center justify-end gap-2 border-t border-[#050505]/20 pt-2">
                                  <button
                                    type="button"
                                    onClick={() => handleRetryFailedMessage(msg)}
                                    className={`${MSG_BTN_PRIMARY_PILL} !px-3.5`}
                                  >
                                    Retry
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDismissFailedMessage(msg.id)}
                                    className={`${MSG_BTN_SECONDARY_PILL} !px-3.5`}
                                  >
                                    Remove
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      })
                    )}
                    <div ref={messagesEndRef} />
                  </div>

                  {/* Message Composer Footer */}
                  <footer className="border-t-[2.5px] border-[#050505] bg-[#fffef8] px-3 sm:px-5 py-3 shrink-0">
                    {!isBrowserOnline && (
                      <div className="mb-2 flex items-center gap-2 rounded-xl border-[2px] border-[#050505] bg-[#050505] px-3 py-1.5 text-xs font-bold text-[#F5F04A]">
                        <WifiOff size={13} />
                        <span>Connection lost. Waiting to reconnect and sync messages...</span>
                      </div>
                    )}

                    {typingLabel && (
                      <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-[#050505] bg-[#F5F04A] px-3 py-1 text-[11px] font-black text-[#050505]">
                        <span className="inline-flex gap-0.5">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#050505] animate-bounce" />
                          <span className="h-1.5 w-1.5 rounded-full bg-[#050505] animate-bounce [animation-delay:120ms]" />
                          <span className="h-1.5 w-1.5 rounded-full bg-[#050505] animate-bounce [animation-delay:240ms]" />
                        </span>
                        <span>{typingLabel}</span>
                      </div>
                    )}

                    {sendError && (
                      <div className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border-[2px] border-[#050505] bg-[#F5F04A] px-3 py-1.5 text-xs font-bold text-[#050505]">
                        <span className="truncate">{sendError}</span>
                        <button
                          type="button"
                          onClick={() => setSendError(null)}
                          aria-label="Dismiss send error"
                          className="shrink-0 grid h-5 w-5 place-items-center rounded-full hover:bg-[#050505] hover:text-[#F5F04A] cursor-pointer"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    )}

                    {pendingAttachment && (
                      <div className="mb-2.5 rounded-2xl border-[2px] border-[#050505] bg-[#E9E7D8]/75 p-2.5 text-[#050505]">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {pendingAttachment.localPreviewUrl ? (
                              <img
                                src={pendingAttachment.localPreviewUrl}
                                alt={pendingAttachment.file.name}
                                className="h-11 w-11 shrink-0 rounded-xl border-[1.5px] border-[#050505] object-cover bg-[#FFFFFF]"
                              />
                            ) : (
                              <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border-[1.5px] border-[#050505] bg-[#F5F04A] text-[#050505]">
                                <FileText size={18} />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="truncate text-xs font-black text-[#050505]">
                                {pendingAttachment.file.name}
                              </p>
                              <p className="text-[11px] font-semibold text-[#050505]/70">
                                {formatAttachmentSize(pendingAttachment.file.size)}
                                {pendingAttachment.status === 'uploading' &&
                                  ` • Uploading ${pendingAttachment.progress}%`}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {pendingAttachment.status === 'failed' && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!selectedConversationId) return
                                  void sendAttachmentAttempt(
                                    selectedConversationId,
                                    pendingAttachment,
                                    draft.trim(),
                                    createMessageNonce()
                                  )
                                }}
                                className={`${MSG_BTN_PRIMARY_PILL} !px-3.5`}
                              >
                                <RefreshCw size={12} />
                                <span>Retry</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={clearPendingAttachment}
                              aria-label={
                                pendingAttachment.status === 'uploading'
                                  ? 'Cancel upload'
                                  : 'Remove attachment'
                              }
                              className={`${MSG_BTN_SECONDARY_PILL} !px-3.5`}
                            >
                              <X size={13} />
                              <span>
                                {pendingAttachment.status === 'uploading'
                                  ? 'Cancel'
                                  : 'Remove'}
                              </span>
                            </button>
                          </div>
                        </div>

                        {pendingAttachment.status === 'uploading' && (
                          <div className="mt-2 h-2 w-full overflow-hidden rounded-full border border-[#050505] bg-[#FFFFFF]">
                            <div
                              className="h-full bg-[#050505] transition-all duration-150"
                              style={{ width: `${pendingAttachment.progress}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    <form onSubmit={handleSendMessage} className="flex items-center gap-2.5">
                      <input
                        ref={attachmentInputRef}
                        type="file"
                        accept={[
                          '.jpg',
                          '.jpeg',
                          '.png',
                          '.webp',
                          '.pdf',
                          '.txt',
                          '.csv',
                          '.docx',
                          '.xlsx',
                          '.pptx',
                          ...ALLOWED_ATTACHMENT_MIME_TYPES,
                        ].join(',')}
                        onChange={handleAttachmentFileSelect}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={pendingAttachment?.status === 'uploading'}
                        onClick={() => attachmentInputRef.current?.click()}
                        title="Attach image, PDF, or document (max 10 MB)"
                        aria-label="Attach file"
                        className={MSG_BTN_SECONDARY_ICON}
                      >
                        <Paperclip size={16} />
                      </button>
                      <input
                        ref={composerInputRef}
                        type="text"
                        maxLength={2000}
                        value={draft}
                        onChange={(e) => handleDraftChange(e.target.value)}
                        placeholder={
                          pendingAttachment
                            ? 'Add an optional caption...'
                            : `Message ${
                                selectedConversation.type === 'group'
                                  ? selectedConversation.title || 'group'
                                  : selectedConversation.otherUser?.fullName || 'student'
                              }...`
                        }
                        aria-label="Message input"
                        className="h-10 flex-1 min-w-0 rounded-full border-[2.5px] border-[#050505] bg-[#E9E7D8] pl-4 pr-5 text-sm font-medium text-[#050505] placeholder:text-[#050505]/55 focus:bg-[#FFFFFF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#050505] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f6f04a] transition-colors"
                      />
                      <button
                        type="submit"
                        disabled={
                          pendingAttachment?.status === 'uploading' ||
                          (!draft.trim() && !pendingAttachment)
                        }
                        aria-label="Send message"
                        className={`${MSG_BTN_PRIMARY_PILL} !px-4 sm:!px-5 shrink-0`}
                      >
                        {pendingAttachment?.status === 'uploading' ? (
                          <Loader2 size={15} className="animate-spin shrink-0" />
                        ) : (
                          <Send size={15} className="shrink-0" />
                        )}
                        <span>Send</span>
                      </button>
                    </form>
                  </footer>
                </>
              )}
            </section>
          </>
        )}
      </main>

      {/* NEW MESSAGE STUDENT SEARCH MODAL */}
      {isNewMessageOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
          onClick={() => setIsNewMessageOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-message-modal-title"
        >
          <div
            className="w-full max-w-md rounded-[24px] border-[2.5px] border-[#050505] bg-[#fffef8] shadow-[8px_8px_0_#050505] overflow-hidden flex flex-col max-h-[82vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b-[2px] border-[#050505] bg-[#F5F04A] flex items-center justify-between gap-3">
              <h2
                id="new-message-modal-title"
                className="display-font text-xl uppercase tracking-tight text-[#050505]"
              >
                New Message
              </h2>
              <button
                type="button"
                onClick={() => setIsNewMessageOpen(false)}
                aria-label="Close new message dialog"
                className={MSG_BTN_SECONDARY_ICON}
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-4 border-b border-[#050505]/15">
              <div className="relative flex items-center">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 text-[#050505]/60"
                />
                <input
                  type="search"
                  autoFocus
                  value={studentQuery}
                  onChange={(e) => setStudentQuery(e.target.value)}
                  placeholder="Search registered students by name or college..."
                  aria-label="Search registered students"
                  className="w-full rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8]/70 pl-9 pr-3 py-2 text-xs font-semibold text-[#050505] placeholder:text-[#050505]/55 focus:bg-[#FFFFFF] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {isSearchingStudents ? (
                <div className="flex flex-col items-center justify-center py-10 text-center">
                  <Loader2 size={24} className="animate-spin text-[#050505]" />
                  <p className="mt-2 text-xs font-bold uppercase tracking-wider text-[#050505]/65">
                    Searching students...
                  </p>
                </div>
              ) : studentSearchError ? (
                <div className="rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8] p-4 text-center">
                  <p className="text-xs font-bold text-[#050505]">{studentSearchError}</p>
                </div>
              ) : studentResults.length === 0 ? (
                <div className="py-10 px-4 text-center">
                  <p className="text-xs font-bold text-[#050505]/70">
                    {studentQuery.trim()
                      ? `No registered students matched "${studentQuery}".`
                      : 'No other registered students found yet.'}
                  </p>
                </div>
              ) : (
                studentResults.map((student) => (
                  <div
                    key={student.id}
                    className="flex items-center justify-between gap-2.5 rounded-2xl border-[2px] border-[#050505] bg-[#E9E7D8]/50 p-2.5 hover:bg-[#E9E7D8] transition-colors"
                  >
                    <button
                      type="button"
                      disabled={startingPeerId === student.id}
                      onClick={() => void handleStartDirectChat(student)}
                      className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer"
                    >
                      <AvatarCircle
                        name={student.fullName}
                        avatarUrl={student.avatarUrl}
                        sizeClass="h-10 w-10 text-xs"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate text-sm font-black text-[#050505]">
                            {student.fullName}
                          </p>
                          <span className="truncate text-[11px] font-semibold text-[#050505]/65">
                            {deriveStudentHandle(student.fullName)}
                          </span>
                        </div>
                        <p className="truncate text-[11px] font-semibold text-[#050505]/65">
                          {student.university || 'HackhIt Student'}
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenPeerProfile(student.id)}
                        aria-label={`View ${student.fullName} profile`}
                        title="View Student Profile"
                        className={MSG_BTN_SECONDARY_ICON}
                      >
                        <User size={15} />
                      </button>
                      <button
                        type="button"
                        disabled={startingPeerId === student.id}
                        onClick={() => void handleStartDirectChat(student)}
                        className={`${MSG_BTN_PRIMARY_PILL} !px-3.5`}
                      >
                        {startingPeerId === student.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <span>Message</span>
                        )}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* CREATE GROUP MODAL */}
      {isCreateGroupOpen && currentUserId && (
        <CreateGroupModal
          isOpen={true}
          currentUserId={currentUserId}
          currentUserName={
            currentUserProfile?.full_name || session?.user?.email || 'You'
          }
          onClose={() => setIsCreateGroupOpen(false)}
          onGroupCreated={(convId) => void handleGroupCreated(convId)}
          onSchemaPending={() => setIsPendingSchema(true)}
        />
      )}

      {/* GROUP MANAGEMENT & MEMBERS MODAL */}
      {isGroupInfoOpen &&
        currentUserId &&
        selectedConversation &&
        selectedConversation.type === 'group' && (
          <GroupInfoModal
            key={`${selectedConversation.conversationId}:${selectedConversation.title || ''}:${selectedConversation.avatarUrl || ''}`}
            isOpen={true}
            conversation={selectedConversation}
            currentUserId={currentUserId}
            onClose={() => setIsGroupInfoOpen(false)}
            onOpenStudentProfile={(peerId) => handleOpenPeerProfile(peerId)}
            onGroupUpdated={handleGroupUpdated}
            onGroupLeft={handleGroupLeft}
          />
        )}

      {/* STUDENT PROFILE MODAL */}
      {profileModalUserId && (
        <StudentProfileModal
          userId={profileModalUserId}
          currentUserId={currentUserId || undefined}
          isOpen={true}
          onClose={() => setProfileModalUserId(null)}
          onProfileUpdated={(updated) => {
            if (updated.id === currentUserId) {
              setCurrentUserProfile(updated)
            }
          }}
        />
      )}

      {/* PRIVATE IMAGE LIGHTBOX */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs"
          onClick={() => setLightboxImage(null)}
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.fileName}
        >
          <div
            className="relative max-w-4xl max-h-[90vh] rounded-[24px] border-[2.5px] border-[#050505] bg-[#fffef8] p-3 sm:p-4 shadow-[8px_8px_0_#050505] flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="truncate text-xs sm:text-sm font-black text-[#050505]">
                {lightboxImage.fileName}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={lightboxImage.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={MSG_BTN_SECONDARY_PILL}
                >
                  <ExternalLink size={13} />
                  <span>Open Tab</span>
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxImage(null)}
                  aria-label="Close image preview"
                  className={MSG_BTN_PRIMARY_ICON}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <img
              src={lightboxImage.url}
              alt={lightboxImage.fileName}
              className="max-h-[75vh] w-auto object-contain rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8]"
            />
          </div>
        </div>
      )}
    </div>
  )
}
