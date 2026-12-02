/**
 * Verification Suite — HackhIt Phase 10, Steps 10.1, 10.2 & 10.3
 * (Direct Messaging, Group Management, and Real-Time Delivery/Presence/Receipts)
 *
 * Run via Vite SSR:
 *   node -e "import('vite').then(async ({createServer}) => { const s = await createServer({ server: { middlewareMode: true }, appType: 'custom' }); try { await s.ssrLoadModule('/scripts/verify_community_inbox.mjs'); } finally { await s.close(); } })"
 */

import {
  acknowledgeConversationDelivered,
  acknowledgeInboxDelivery,
  addGroupMembers,
  computeMessageDeliveryReceipt,
  createGroupConversation,
  createMessageNonce,
  deriveStudentHandle,
  extractActiveOnlineUserIds,
  fetchConversationMessages,
  fetchConversationReceipts,
  fetchGroupMembers,
  fetchInboxConversations,
  filterConversations,
  formatInboxTimestamp,
  formatMessageTime,
  leaveGroupConversation,
  mergeMessageChronologically,
  normalizeGroupMemberIds,
  removeGroupMember,
  renameGroupConversation,
  searchRegisteredStudents,
  sendDirectMessage,
  startDirectConversation,
  transferGroupAdmin,
  updateGroupAvatar,
} from '../src/lib/inbox.ts'
import { supabase, isSupabaseConfigured } from '../src/lib/supabase.ts'

const results = []

function record(name, status, detail = '') {
  results.push({ name, status, detail })
  console.log(`[${status}] ${name}${detail ? ` — ${detail}` : ''}`)
}

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

// 1. Optimistic message reconciliation & duplicate prevention
try {
  const creatorId = '4180631e-8d0c-4fd7-aa77-804074fde8f8'
  const peerB = 'b91a2e73-e458-465b-a23b-e17d5433ec89'
  const convId = '00000000-0000-0000-0000-000000000010'
  const nonce = createMessageNonce()

  const optimistic = {
    id: `optimistic:${nonce}`,
    conversationId: convId,
    senderId: creatorId,
    senderName: 'koushik',
    senderAvatarUrl: null,
    content: 'Hello realtime!',
    clientNonce: nonce,
    createdAt: '2026-12-02T10:00:00.000Z',
    optimisticStatus: 'sending',
  }

  // Case A: Optimistic added, then confirmed DB row arrives via Realtime
  let list = mergeMessageChronologically([], optimistic)
  assert(list.length === 1 && list[0].optimisticStatus === 'sending', 'Expected optimistic sending row')

  const confirmedFromRealtime = {
    id: '00000000-0000-0000-0000-000000000101',
    conversationId: convId,
    senderId: creatorId,
    senderName: null,
    senderAvatarUrl: null,
    content: 'Hello realtime!',
    clientNonce: nonce,
    createdAt: '2026-12-02T10:00:01.000Z',
  }
  list = mergeMessageChronologically(list, confirmedFromRealtime)
  assert(list.length === 1, 'Optimistic row must be reconciled in place, not duplicated')
  assert(list[0].id === confirmedFromRealtime.id && !list[0].optimisticStatus, 'Row must become confirmed')
  assert(list[0].senderName === 'koushik', 'Sender name should stay preserved during reconciliation')

  // Case B: HTTP .single() resolves after Realtime already reconciled
  const confirmedFromHttp = { ...confirmedFromRealtime, senderName: 'koushik' }
  list = mergeMessageChronologically(list, confirmedFromHttp)
  assert(list.length === 1, 'HTTP response must not duplicate Realtime-reconciled row')

  // Case C: Failed optimistic retry overwrites failed status -> sending -> confirmed
  const failNonce = createMessageNonce()
  list = mergeMessageChronologically(list, {
    id: `optimistic:${failNonce}`,
    conversationId: convId,
    senderId: creatorId,
    senderName: 'koushik',
    senderAvatarUrl: null,
    content: 'Retry me',
    clientNonce: failNonce,
    createdAt: '2026-12-02T10:01:00.000Z',
    optimisticStatus: 'failed',
    optimisticError: 'Network error',
  })
  list = mergeMessageChronologically(list, {
    id: `optimistic:${failNonce}`,
    conversationId: convId,
    senderId: creatorId,
    senderName: 'koushik',
    senderAvatarUrl: null,
    content: 'Retry me',
    clientNonce: failNonce,
    createdAt: '2026-12-02T10:01:01.000Z',
    optimisticStatus: 'sending',
  })
  assert(list.length === 2 && list[1].optimisticStatus === 'sending', 'Retry must reuse same item')

  const deduped = normalizeGroupMemberIds([creatorId, peerB, peerB, 'bad-id'], creatorId)
  assert(deduped.length === 1 && deduped[0] === peerB, 'Group member dedupe mismatch')
  assert(deriveStudentHandle('Kaushik Aila') === '@kaushikaila', 'Handle derivation mismatch')

  record('Optimistic reconciliation, deduplication & member helpers', 'PASS')
} catch (err) {
  record('Optimistic reconciliation, deduplication & member helpers', 'FAIL', err.message)
}

// 2. Delivery & Read Receipt State Machine (Direct + Group)
try {
  const me = '4180631e-8d0c-4fd7-aa77-804074fde8f8'
  const peerB = 'b91a2e73-e458-465b-a23b-e17d5433ec89'
  const peerC = '11111111-2222-4333-8444-555555555555'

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

  // Sent only (recipients neither delivered nor read after msg time)
  const sentOnly = computeMessageDeliveryReceipt(baseMsg, me, [
    {
      userId: peerB,
      fullName: 'KaushikAila',
      avatarUrl: null,
      lastDeliveredAt: '2026-12-02T11:59:00.000Z',
      lastReadAt: '2026-12-02T11:59:00.000Z',
      joinedAt: '2026-12-02T10:00:00.000Z',
    },
  ])
  assert(sentOnly.state === 'sent', `Expected sent, got ${sentOnly.state}`)

  // Delivered (peerB acked delivery, NOT read)
  const deliveredOnly = computeMessageDeliveryReceipt(baseMsg, me, [
    {
      userId: peerB,
      fullName: 'KaushikAila',
      avatarUrl: null,
      lastDeliveredAt: '2026-12-02T12:00:05.000Z',
      lastReadAt: '2026-12-02T11:59:00.000Z',
      joinedAt: '2026-12-02T10:00:00.000Z',
    },
  ])
  assert(deliveredOnly.state === 'delivered', `Expected delivered, got ${deliveredOnly.state}`)

  // Group partial read: 1 of 2 read
  const groupPartialRead = computeMessageDeliveryReceipt(baseMsg, me, [
    {
      userId: peerB,
      fullName: 'KaushikAila',
      avatarUrl: null,
      lastDeliveredAt: '2026-12-02T12:00:05.000Z',
      lastReadAt: '2026-12-02T12:00:10.000Z',
      joinedAt: '2026-12-02T10:00:00.000Z',
    },
    {
      userId: peerC,
      fullName: 'Student C',
      avatarUrl: null,
      lastDeliveredAt: '2026-12-02T12:00:05.000Z',
      lastReadAt: '2026-12-02T11:59:00.000Z',
      joinedAt: '2026-12-02T10:00:00.000Z',
    },
  ])
  assert(
    groupPartialRead.state === 'read' &&
      groupPartialRead.readBy.length === 1 &&
      groupPartialRead.totalRecipients === 2,
    'Group partial read tracking mismatch'
  )

  record('Delivery & per-participant Read receipt state machine', 'PASS')
} catch (err) {
  record('Delivery & per-participant Read receipt state machine', 'FAIL', err.message)
}

// 3. Stale online presence filtering
try {
  const now = Date.parse('2026-12-02T12:05:00.000Z')
  const onlineSet = extractActiveOnlineUserIds(
    {
      '4180631e-8d0c-4fd7-aa77-804074fde8f8': [
        { user_id: '4180631e-8d0c-4fd7-aa77-804074fde8f8', online_at: '2026-12-02T12:04:30.000Z' },
      ],
      'b91a2e73-e458-465b-a23b-e17d5433ec89': [
        { user_id: 'b91a2e73-e458-465b-a23b-e17d5433ec89', online_at: '2026-12-02T12:00:00.000Z' }, // 5m old -> stale
      ],
      bad: [{ user_id: 'not-a-uuid', online_at: '2026-12-02T12:04:50.000Z' }],
    },
    now,
    120_000
  )

  assert(onlineSet.has('4180631e-8d0c-4fd7-aa77-804074fde8f8'), 'Fresh user should be online')
  assert(!onlineSet.has('b91a2e73-e458-465b-a23b-e17d5433ec89'), 'Stale presence must be excluded')
  assert(onlineSet.size === 1, 'Invalid UUID must be ignored')

  record('Presence stale-entry filtering', 'PASS')
} catch (err) {
  record('Presence stale-entry filtering', 'FAIL', err.message)
}

// 4. Conversation filtering & timestamp utilities
try {
  assert(formatInboxTimestamp(new Date().toISOString()) === 'Now', 'Recent timestamp')
  assert(formatMessageTime('2026-12-01T10:00:00.000Z').length > 0, 'Message time')
  assert(filterConversations([], 'x').length === 0, 'Filter empty array')
  record('Timestamp & filter utilities', 'PASS')
} catch (err) {
  record('Timestamp & filter utilities', 'FAIL', err.message)
}

if (!isSupabaseConfigured() || !supabase) {
  record('Supabase client configured', 'FAIL', 'Missing VITE_SUPABASE_* env vars')
  process.exit(1)
} else {
  record('Supabase client configured', 'PASS')
}

// 5. Unauthenticated guards across Step 10.1 / 10.2 / 10.3 endpoints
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

  // Safe non-throwing fallback checks
  await acknowledgeConversationDelivered('00000000-0000-0000-0000-000000000001')
  await acknowledgeInboxDelivery(['00000000-0000-0000-0000-000000000001'])

  assert(Boolean(dmConv.error) && Boolean(dmMsgs.error), 'Unauth DM reads must reject')
  assert(Boolean(dmStart.error) && Boolean(dmSend.error), 'Unauth DM writes must reject')
  assert(Boolean(grpCreate.error) && Boolean(grpMembers.error), 'Unauth group calls must reject')
  assert(Boolean(receipts.error), 'Unauth receipt reads must reject')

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

  record('Unauthenticated messaging, group & receipt guards', 'PASS')
} catch (err) {
  record('Unauthenticated messaging, group & receipt guards', 'FAIL', err.message)
}

// 6. Live registered student directory lookup
try {
  const searchAll = await searchRegisteredStudents('')
  assert(searchAll.error === null && searchAll.students.length >= 1, 'Expected real students')
  record('Registered student search (live public.profiles)', 'PASS', `${searchAll.students.length} real students found`)
} catch (err) {
  record('Registered student search (live public.profiles)', 'FAIL', err.message)
}

// 7. Probe live Supabase schema + Realtime delivery/read RPCs
try {
  const missingTables = []
  for (const tbl of ['conversations', 'conversation_participants', 'messages']) {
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
    'acknowledge_conversation_delivered',
    'acknowledge_inbox_delivery',
  ]) {
    const { error } = await supabase.rpc(fn, {})
    if (error && (error.code === 'PGRST202' || error.status === 404)) {
      missingRpcs.push(fn)
    }
  }

  if (missingTables.length > 0 || missingRpcs.length > 0) {
    record(
      'Database messaging, group & realtime receipt schema check',
      'BLOCKED',
      `Remote Supabase missing tables [${missingTables.join(', ')}] and RPCs [${missingRpcs.join(', ')}]. Apply migrations 20260406000000, 20260407000000, and 20260408000000 first.`
    )
    record(
      'Live multi-session Realtime (simultaneous A<->B messages, group broadcasts, typing, presence, delivery/read receipts, reconnection, unauthorized channel rejection)',
      'BLOCKED',
      'Blocked until migrations 20260406000000, 20260407000000, and 20260408000000 are applied and authenticated sessions for Students A, B, and non-member C are available.'
    )
  } else {
    record('Database messaging, group & realtime receipt schema check', 'PASS', 'All tables & RPCs present')
    record(
      'Live multi-session Realtime (simultaneous A<->B messages, group broadcasts, typing, presence, delivery/read receipts, reconnection, unauthorized channel rejection)',
      'BLOCKED',
      'Requires interactive authenticated browser sessions for Students A, B, and C.'
    )
  }
} catch (err) {
  record('Database messaging, group & realtime receipt schema check', 'FAIL', err.message)
}

const failures = results.filter((r) => r.status === 'FAIL')
console.log(
  `\nSummary: ${results.filter((r) => r.status === 'PASS').length} PASS, ${results.filter((r) => r.status === 'BLOCKED').length} BLOCKED, ${failures.length} FAIL`
)
if (failures.length > 0) process.exit(1)
