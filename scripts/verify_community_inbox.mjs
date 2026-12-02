/**
 * Verification Suite — HackhIt Phase 10, Steps 10.1–10.5
 * (DM Inbox, Group Chats, Real-Time Delivery/Presence, Attachments, and Community Notifications)
 *
 * Run via Vite SSR:
 *   node -e "import('vite').then(async ({createServer}) => { const s = await createServer({ server: { middlewareMode: true }, appType: 'custom' }); try { await s.ssrLoadModule('/scripts/verify_community_inbox.mjs'); } finally { await s.close(); } })"
 */

import {
  MAX_CHAT_ATTACHMENT_BYTES,
  acknowledgeConversationDelivered,
  acknowledgeInboxDelivery,
  addGroupMembers,
  buildConversationAttachmentPath,
  computeMessageDeliveryReceipt,
  createAttachmentSignedUrl,
  createGroupConversation,
  createMessageNonce,
  deriveStudentHandle,
  extractActiveOnlineUserIds,
  fetchConversationMessages,
  fetchConversationReceipts,
  fetchGroupMembers,
  fetchInboxConversations,
  filterConversations,
  formatAttachmentSize,
  formatInboxTimestamp,
  formatMessageTime,
  isImageAttachmentMime,
  leaveGroupConversation,
  mergeMessageChronologically,
  normalizeGroupMemberIds,
  removeGroupMember,
  renameGroupConversation,
  searchRegisteredStudents,
  sendAttachmentMessage,
  sendDirectMessage,
  startDirectConversation,
  transferGroupAdmin,
  updateGroupAvatar,
  uploadChatAttachment,
  validateChatAttachment,
} from '../src/lib/inbox.ts'
import {
  countUnreadNotifications,
  fetchMyNotifications,
  formatNotificationDescription,
  markAllNotificationsRead,
  markNotificationRead,
  mergeNotificationsDeduplicated,
} from '../src/lib/notifications.ts'
import { supabase, isSupabaseConfigured } from '../src/lib/supabase.ts'

const results = []

function record(name, status, detail = '') {
  results.push({ name, status, detail })
  console.log(`[${status}] ${name}${detail ? ` — ${detail}` : ''}`)
}

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

// 1. Optimistic message reconciliation & attachment hydration
try {
  const creatorId = '4180631e-8d0c-4fd7-aa77-804074fde8f8'
  const peerB = 'b91a2e73-e458-465b-a23b-e17d5433ec89'
  const convId = '00000000-0000-0000-0000-000000000010'
  const nonce = createMessageNonce()

  let list = mergeMessageChronologically([], {
    id: `optimistic:${nonce}`,
    conversationId: convId,
    senderId: creatorId,
    senderName: 'koushik',
    senderAvatarUrl: null,
    content: '',
    hasAttachment: true,
    clientNonce: nonce,
    createdAt: '2026-12-02T10:00:00.000Z',
    optimisticStatus: 'sending',
  })
  list = mergeMessageChronologically(list, {
    id: '00000000-0000-0000-0000-000000000101',
    conversationId: convId,
    senderId: creatorId,
    senderName: null,
    senderAvatarUrl: null,
    content: '',
    hasAttachment: true,
    attachments: [],
    clientNonce: nonce,
    createdAt: '2026-12-02T10:00:01.000Z',
  })
  assert(list.length === 1 && list[0].id === '00000000-0000-0000-0000-000000000101', 'Reconcile failed')

  const deduped = normalizeGroupMemberIds([creatorId, peerB, peerB, 'bad-id'], creatorId)
  assert(deduped.length === 1 && deduped[0] === peerB, 'Group member dedupe mismatch')
  assert(deriveStudentHandle('Kaushik Aila') === '@kaushikaila', 'Handle derivation mismatch')

  record('Optimistic reconciliation & member helpers', 'PASS')
} catch (err) {
  record('Optimistic reconciliation & member helpers', 'FAIL', err.message)
}

// 2. Attachment validation & safe path scoping
try {
  assert(validateChatAttachment({ name: 'photo.jpg', type: 'image/jpeg', size: 1024 }).valid, 'JPEG valid')
  assert(validateChatAttachment({ name: 'spec.pdf', type: 'application/pdf', size: 50000 }).valid, 'PDF valid')
  assert(!validateChatAttachment({ name: 'huge.pdf', type: 'application/pdf', size: MAX_CHAT_ATTACHMENT_BYTES + 1 }).valid, 'Oversized rejected')
  assert(!validateChatAttachment({ name: 'xss.svg', type: 'image/svg+xml', size: 100 }).valid, 'SVG rejected')

  const convId = '00000000-0000-0000-0000-000000000010'
  const userId = '4180631e-8d0c-4fd7-aa77-804074fde8f8'
  const builtPath = buildConversationAttachmentPath(convId, userId, '../spec.pdf', 'nonce123')
  assert(builtPath !== null && builtPath.startsWith(`${convId}/${userId}/`), 'Scoped path failed')
  assert(isImageAttachmentMime('image/webp') && !isImageAttachmentMime('application/pdf'), 'Image check failed')
  assert(formatAttachmentSize(1536) === '1.5 KB', 'Size format mismatch')

  record('Attachment validation, limits & safe paths', 'PASS')
} catch (err) {
  record('Attachment validation, limits & safe paths', 'FAIL', err.message)
}

// 3. Community Notifications deduplication, unread counter & access-safe descriptions
try {
  const n1 = {
    id: '00000000-0000-0000-0000-000000000301',
    recipientId: 'user-a',
    actorId: 'user-b',
    actorName: 'KaushikAila',
    actorAvatarUrl: null,
    notificationType: 'direct_message',
    conversationId: 'conv-1',
    messageId: 'msg-1',
    conversationType: 'direct',
    conversationTitle: null,
    hasAccess: true,
    summary: 'Ready for the hackathon?',
    isRead: false,
    readAt: null,
    createdAt: '2026-12-02T12:00:00.000Z',
  }
  const n2 = {
    id: '00000000-0000-0000-0000-000000000302',
    recipientId: 'user-a',
    actorId: 'user-b',
    actorName: 'KaushikAila',
    actorAvatarUrl: null,
    notificationType: 'added_to_group',
    conversationId: 'conv-2',
    messageId: null,
    conversationType: 'group',
    conversationTitle: 'AI Hackers',
    hasAccess: true,
    summary: 'Added you to AI Hackers',
    isRead: true,
    readAt: '2026-12-02T12:05:00.000Z',
    createdAt: '2026-12-02T12:04:00.000Z',
  }

  // Merge with duplicate ID (simulating reconnect resync)
  const merged = mergeNotificationsDeduplicated([n1], [n1, n2])
  assert(merged.length === 2, 'Reconnect merge must deduplicate notifications by ID')
  assert(merged[0].id === n2.id, 'Notifications must sort newest first')
  assert(countUnreadNotifications(merged) === 1, 'Expected 1 unread notification')

  assert(formatNotificationDescription(n1).includes('Ready for the hackathon?'), 'DM description failed')
  assert(formatNotificationDescription(n2).includes('AI Hackers'), 'Group add description failed')
  assert(
    formatNotificationDescription({ ...n2, hasAccess: false }) ===
      'This conversation is no longer accessible.',
    'Access-removed description must hide group details'
  )

  record('Notifications deduplication, unread counter & descriptions', 'PASS')
} catch (err) {
  record('Notifications deduplication, unread counter & descriptions', 'FAIL', err.message)
}

// 4. Delivery/Read Receipts & Stale Presence
try {
  const me = '4180631e-8d0c-4fd7-aa77-804074fde8f8'
  const peerB = 'b91a2e73-e458-465b-a23b-e17d5433ec89'

  const baseMsg = {
    id: '00000000-0000-0000-0000-000000000200',
    conversationId: '00000000-0000-0000-0000-000000000010',
    senderId: me,
    senderName: 'koushik',
    senderAvatarUrl: null,
    content: 'Test status',
    clientNonce: 'n-1',
    createdAt: '2026-12-02T12:00:00.000Z',
  }

  assert(
    computeMessageDeliveryReceipt(baseMsg, me, [
      {
        userId: peerB,
        fullName: 'KaushikAila',
        avatarUrl: null,
        lastDeliveredAt: '2026-12-02T12:00:05.000Z',
        lastReadAt: '2026-12-02T11:59:00.000Z',
        joinedAt: '2026-12-02T10:00:00.000Z',
      },
    ]).state === 'delivered',
    'Expected delivered'
  )

  const now = Date.parse('2026-12-02T12:05:00.000Z')
  const onlineSet = extractActiveOnlineUserIds(
    {
      [me]: [{ user_id: me, online_at: '2026-12-02T12:04:30.000Z' }],
      [peerB]: [{ user_id: peerB, online_at: '2026-12-02T12:00:00.000Z' }],
    },
    now,
    120_000
  )
  assert(onlineSet.has(me) && !onlineSet.has(peerB), 'Stale presence mismatch')
  assert(formatInboxTimestamp(new Date().toISOString()) === 'Now', 'Timestamp mismatch')
  assert(formatMessageTime('2026-12-01T10:00:00.000Z').length > 0, 'Message time mismatch')
  assert(filterConversations([], 'x').length === 0, 'Filter mismatch')

  record('Delivery/Read receipts, stale presence & utilities', 'PASS')
} catch (err) {
  record('Delivery/Read receipts, stale presence & utilities', 'FAIL', err.message)
}

if (!isSupabaseConfigured() || !supabase) {
  record('Supabase client configured', 'FAIL', 'Missing VITE_SUPABASE_* env vars')
  process.exit(1)
} else {
  record('Supabase client configured', 'PASS')
}

// 5. Unauthenticated guards across all Phase 10 features including Notifications
try {
  const dmConv = await fetchInboxConversations()
  const dmMsgs = await fetchConversationMessages('00000000-0000-0000-0000-000000000001')
  const dmStart = await startDirectConversation('4180631e-8d0c-4fd7-aa77-804074fde8f8')
  const dmSend = await sendDirectMessage('00000000-0000-0000-0000-000000000001', 'Hello')
  const grpCreate = await createGroupConversation({
    title: 'Test Squad',
    memberIds: ['4180631e-8d0c-4fd7-aa77-804074fde8f8'],
  })
  const grpMembers = await fetchGroupMembers('00000000-0000-0000-0000-000000000001')
  const receipts = await fetchConversationReceipts('00000000-0000-0000-0000-000000000001')

  const notifList = await fetchMyNotifications()
  const notifRead = await markNotificationRead('00000000-0000-0000-0000-000000000301')
  const notifReadAll = await markAllNotificationsRead()

  const mockPdf = new File(['%PDF-1.4'], 'test.pdf', { type: 'application/pdf' })
  const unauthUpload = await uploadChatAttachment({
    conversationId: '00000000-0000-0000-0000-000000000001',
    file: mockPdf,
  })
  const unauthAttachMsg = await sendAttachmentMessage({
    conversationId: '00000000-0000-0000-0000-000000000001',
    caption: '',
    fileName: 'test.pdf',
    mimeType: 'application/pdf',
    fileSize: 8,
    storagePath: '00000000-0000-0000-0000-000000000001/4180631e-8d0c-4fd7-aa77-804074fde8f8/x.pdf',
  })
  const unauthSignedUrl = await createAttachmentSignedUrl(
    '00000000-0000-0000-0000-000000000001/4180631e-8d0c-4fd7-aa77-804074fde8f8/x.pdf'
  )

  await acknowledgeConversationDelivered('00000000-0000-0000-0000-000000000001')
  await acknowledgeInboxDelivery(['00000000-0000-0000-0000-000000000001'])

  assert(Boolean(dmConv.error) && Boolean(dmMsgs.error), 'Unauth DM reads must reject')
  assert(Boolean(dmStart.error) && Boolean(dmSend.error), 'Unauth DM writes must reject')
  assert(Boolean(grpCreate.error) && Boolean(grpMembers.error), 'Unauth group calls must reject')
  assert(Boolean(receipts.error), 'Unauth receipt reads must reject')
  assert(
    Boolean(notifList.error) && Boolean(notifRead.error) && Boolean(notifReadAll.error),
    'Unauth notifications reads/mutations must reject'
  )
  assert(
    Boolean(unauthUpload.error) &&
      Boolean(unauthAttachMsg.error) &&
      Boolean(unauthSignedUrl.error),
    'Unauth attachment operations must reject'
  )

  const renameRes = await renameGroupConversation('00000000-0000-0000-0000-000000000001', 'X')
  const avatarRes = await updateGroupAvatar('00000000-0000-0000-0000-000000000001', null)
  const addRes = await addGroupMembers('00000000-0000-0000-0000-000000000001', ['4180631e-8d0c-4fd7-aa77-804074fde8f8'])
  const removeRes = await removeGroupMember('00000000-0000-0000-0000-000000000001', '4180631e-8d0c-4fd7-aa77-804074fde8f8')
  const transferRes = await transferGroupAdmin('00000000-0000-0000-0000-000000000001', '4180631e-8d0c-4fd7-aa77-804074fde8f8')
  const leaveRes = await leaveGroupConversation('00000000-0000-0000-0000-000000000001')

  assert(
    Boolean(renameRes.error) &&
      Boolean(avatarRes.error) &&
      Boolean(addRes.error) &&
      Boolean(removeRes.error) &&
      Boolean(transferRes.error) &&
      Boolean(leaveRes.error),
    'Unauth group mutations must reject'
  )

  record('Unauthenticated DM, group, receipt, attachment & notification guards', 'PASS')
} catch (err) {
  record('Unauthenticated DM, group, receipt, attachment & notification guards', 'FAIL', err.message)
}

// 6. Private bucket public-URL rejection & live student search
try {
  const pubResp = await fetch(
    'https://xmhxgrvrvdeooglonhae.supabase.co/storage/v1/object/public/chat-attachments/test/test.pdf'
  )
  assert(pubResp.status >= 400, `Public URL must reject private bucket (got ${pubResp.status})`)

  const searchAll = await searchRegisteredStudents('')
  assert(searchAll.error === null && searchAll.students.length >= 1, 'Expected real students')

  record('Private storage check & live registered student search', 'PASS', `${searchAll.students.length} real students`)
} catch (err) {
  record('Private storage check & live registered student search', 'FAIL', err.message)
}

// 7. Probe live Supabase schema for Step 10.5 notifications & pending migrations
try {
  const missingTables = []
  for (const tbl of [
    'conversations',
    'conversation_participants',
    'messages',
    'message_attachments',
    'notifications',
  ]) {
    const { error } = await supabase.from(tbl).select('id').limit(1)
    if (error && (error.code === 'PGRST205' || error.code === '42P01' || error.status === 404)) {
      missingTables.push(tbl)
    }
  }

  const missingRpcs = []
  for (const fn of [
    'get_my_inbox_conversations',
    'create_group_conversation',
    'get_conversation_receipts',
    'create_attachment_message',
    'get_my_notifications',
    'mark_notification_read',
    'mark_all_notifications_read',
  ]) {
    const { error } = await supabase.rpc(fn, {})
    if (error && (error.code === 'PGRST202' || error.status === 404)) {
      missingRpcs.push(fn)
    }
  }

  if (missingTables.length > 0 || missingRpcs.length > 0) {
    record(
      'Database notifications & full Phase 10 schema deployment check',
      'BLOCKED',
      `Remote Supabase missing tables [${missingTables.join(', ')}] and RPCs [${missingRpcs.join(', ')}]. Apply pending migrations 20260407000000–20260410000000.`
    )
    record(
      'Multi-student live notification verification (DM notify, group notify, no self-notify, Mark Read/All Read, RLS isolation, Realtime reconnect)',
      'BLOCKED',
      'Blocked until migrations 20260407000000–20260410000000 are applied in Supabase SQL Editor and signed-in sessions for test students are available.'
    )
  } else {
    record('Database notifications & full Phase 10 schema deployment check', 'PASS', 'All tables & RPCs present')
    record(
      'Multi-student live notification verification (DM notify, group notify, no self-notify, Mark Read/All Read, RLS isolation, Realtime reconnect)',
      'BLOCKED',
      'Requires interactive authenticated student sessions in browser/CLI.'
    )
  }
} catch (err) {
  record('Database notifications & full Phase 10 schema deployment check', 'FAIL', err.message)
}

const failures = results.filter((r) => r.status === 'FAIL')
console.log(
  `\nSummary: ${results.filter((r) => r.status === 'PASS').length} PASS, ${results.filter((r) => r.status === 'BLOCKED').length} BLOCKED, ${failures.length} FAIL`
)
if (failures.length > 0) process.exit(1)
