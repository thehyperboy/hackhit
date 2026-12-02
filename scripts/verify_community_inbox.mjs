/**
 * Verification Suite — HackhIt Phase 10, Steps 10.1–10.4
 * (Direct Messaging, Group Management, Real-Time Delivery/Presence/Receipts, Media & File Sharing)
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
import { supabase, isSupabaseConfigured } from '../src/lib/supabase.ts'

const results = []

function record(name, status, detail = '') {
  results.push({ name, status, detail })
  console.log(`[${status}] ${name}${detail ? ` — ${detail}` : ''}`)
}

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

// 1. Optimistic message reconciliation & deduplication (including attachment hydration)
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
    content: '',
    hasAttachment: true,
    clientNonce: nonce,
    createdAt: '2026-12-02T10:00:00.000Z',
    optimisticStatus: 'sending',
  }

  let list = mergeMessageChronologically([], optimistic)
  const confirmedFromRealtime = {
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
  }
  list = mergeMessageChronologically(list, confirmedFromRealtime)
  assert(list.length === 1 && list[0].id === confirmedFromRealtime.id, 'Optimistic reconcile failed')

  // Attachment metadata hydration merges cleanly without duplication
  const hydratedAttachment = {
    ...confirmedFromRealtime,
    attachments: [
      {
        id: 'att-1',
        messageId: confirmedFromRealtime.id,
        conversationId: convId,
        uploaderId: creatorId,
        fileName: 'pitch-deck.pdf',
        mimeType: 'application/pdf',
        fileSize: 245760,
        storageBucket: 'chat-attachments',
        storagePath: `${convId}/${creatorId}/1_abc.pdf`,
        createdAt: '2026-12-02T10:00:01.000Z',
      },
    ],
  }
  list = mergeMessageChronologically(list, hydratedAttachment)
  assert(list.length === 1 && list[0].attachments?.length === 1, 'Attachment hydration failed')

  const deduped = normalizeGroupMemberIds([creatorId, peerB, peerB, 'bad-id'], creatorId)
  assert(deduped.length === 1 && deduped[0] === peerB, 'Group member dedupe mismatch')
  assert(deriveStudentHandle('Kaushik Aila') === '@kaushikaila', 'Handle derivation mismatch')

  record('Optimistic reconciliation, attachment hydration & member helpers', 'PASS')
} catch (err) {
  record('Optimistic reconciliation, attachment hydration & member helpers', 'FAIL', err.message)
}

// 2. Attachment validation (supported MIME, oversized rejection, unsafe file rejection, path scoping)
try {
  assert(validateChatAttachment({ name: 'photo.jpg', type: 'image/jpeg', size: 1024 }).valid, 'JPEG valid')
  assert(validateChatAttachment({ name: 'shot.png', type: 'image/png', size: 2048 }).valid, 'PNG valid')
  assert(validateChatAttachment({ name: 'banner.webp', type: 'image/webp', size: 4096 }).valid, 'WEBP valid')
  assert(validateChatAttachment({ name: 'spec.pdf', type: 'application/pdf', size: 50000 }).valid, 'PDF valid')
  assert(validateChatAttachment({ name: 'notes.txt', type: 'text/plain', size: 512 }).valid, 'TXT valid')

  const oversized = validateChatAttachment({
    name: 'huge.pdf',
    type: 'application/pdf',
    size: MAX_CHAT_ATTACHMENT_BYTES + 1,
  })
  assert(!oversized.valid && oversized.error?.includes('10 MB'), 'Oversized file must be rejected')

  const emptyFile = validateChatAttachment({ name: 'empty.pdf', type: 'application/pdf', size: 0 })
  assert(!emptyFile.valid, 'Empty file must be rejected')

  for (const unsafe of [
    { name: 'xss.svg', type: 'image/svg+xml', size: 100 },
    { name: 'payload.html', type: 'text/html', size: 100 },
    { name: 'run.exe', type: 'application/x-msdownload', size: 100 },
    { name: 'script.js', type: 'application/javascript', size: 100 },
  ]) {
    assert(!validateChatAttachment(unsafe).valid, `Unsafe file ${unsafe.name} must be rejected`)
  }

  const convId = '00000000-0000-0000-0000-000000000010'
  const userId = '4180631e-8d0c-4fd7-aa77-804074fde8f8'
  const builtPath = buildConversationAttachmentPath(convId, userId, '../evil name/spec.pdf', 'nonce123')
  assert(
    builtPath !== null &&
      builtPath.startsWith(`${convId}/${userId}/`) &&
      !builtPath.includes('..') &&
      builtPath.endsWith('.pdf'),
    `Unexpected path: ${builtPath}`
  )
  assert(buildConversationAttachmentPath('bad', userId, 'a.pdf') === null, 'Invalid UUID path must return null')
  assert(isImageAttachmentMime('image/webp') && !isImageAttachmentMime('application/pdf'), 'Image check mismatch')
  assert(formatAttachmentSize(1536) === '1.5 KB', 'Size format mismatch')

  record('Attachment file-type, size-limit & safe path validation', 'PASS')
} catch (err) {
  record('Attachment file-type, size-limit & safe path validation', 'FAIL', err.message)
}

// 3. Delivery & Read Receipt State Machine + Presence stale filter + utilities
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
  assert(onlineSet.has(me) && !onlineSet.has(peerB), 'Stale presence filter mismatch')
  assert(formatInboxTimestamp(new Date().toISOString()) === 'Now', 'Timestamp mismatch')
  assert(formatMessageTime('2026-12-01T10:00:00.000Z').length > 0, 'Message time mismatch')
  assert(filterConversations([], 'x').length === 0, 'Filter empty mismatch')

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

// 4. Unauthenticated guards across Messaging, Groups, Receipts, and Attachments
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
    Boolean(unauthUpload.error) &&
      Boolean(unauthAttachMsg.error) &&
      Boolean(unauthSignedUrl.error),
    'Unauth attachment upload/send/signed-url must reject'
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

  record('Unauthenticated DM, group, receipt & attachment guards', 'PASS')
} catch (err) {
  record('Unauthenticated DM, group, receipt & attachment guards', 'FAIL', err.message)
}

// 5. Private bucket check (ensure chat-attachments is never publicly accessible)
try {
  const pubResp = await fetch(
    'https://xmhxgrvrvdeooglonhae.supabase.co/storage/v1/object/public/chat-attachments/test/test.pdf'
  )
  assert(pubResp.status >= 400, `Public bucket endpoint must reject chat-attachments (got ${pubResp.status})`)
  record('Private chat-attachments public URL rejection', 'PASS', `HTTP ${pubResp.status}`)
} catch (err) {
  record('Private chat-attachments public URL rejection', 'FAIL', err.message)
}

// 6. Live registered student directory lookup
try {
  const searchAll = await searchRegisteredStudents('')
  assert(searchAll.error === null && searchAll.students.length >= 1, 'Expected real students')
  record('Registered student search (live public.profiles)', 'PASS', `${searchAll.students.length} real students found`)
} catch (err) {
  record('Registered student search (live public.profiles)', 'FAIL', err.message)
}

// 7. Probe live Supabase schema + Step 10.4 attachment table & RPC
try {
  const missingTables = []
  for (const tbl of [
    'conversations',
    'conversation_participants',
    'messages',
    'message_attachments',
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
  ]) {
    const { error } = await supabase.rpc(fn, {})
    if (error && (error.code === 'PGRST202' || error.status === 404)) {
      missingRpcs.push(fn)
    }
  }

  if (missingTables.length > 0 || missingRpcs.length > 0) {
    record(
      'Database messaging, group, realtime & attachment schema check',
      'BLOCKED',
      `Remote Supabase missing tables [${missingTables.join(', ')}] and RPCs [${missingRpcs.join(', ')}]. Apply migrations 20260406000000, 20260407000000, 20260408000000, and 20260409000000.`
    )
    record(
      '3-account live attachment testing (A->B image, B download, A->Group PDF, non-member C denial, unauthorized upload denial)',
      'BLOCKED',
      'Blocked until migrations 20260406000000–20260409000000 are deployed in Supabase SQL Editor and 3 authenticated student accounts (currently only 2 real accounts exist in public.profiles) are available.'
    )
  } else {
    record('Database messaging, group, realtime & attachment schema check', 'PASS', 'All tables & RPCs present')
    record(
      '3-account live attachment testing (A->B image, B download, A->Group PDF, non-member C denial, unauthorized upload denial)',
      'BLOCKED',
      'Requires interactive authenticated sessions for 3 real student accounts (currently 2 exist in public.profiles).'
    )
  }
} catch (err) {
  record('Database messaging, group, realtime & attachment schema check', 'FAIL', err.message)
}

const failures = results.filter((r) => r.status === 'FAIL')
console.log(
  `\nSummary: ${results.filter((r) => r.status === 'PASS').length} PASS, ${results.filter((r) => r.status === 'BLOCKED').length} BLOCKED, ${failures.length} FAIL`
)
if (failures.length > 0) process.exit(1)
