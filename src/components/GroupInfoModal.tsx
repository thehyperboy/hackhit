/**
 * HackhIt — Phase 10, Step 10.2: Group Management & Members Modal
 *
 * Displays group administrator info, full member roster, role badges,
 * admin-only actions (rename, upload/clear avatar, add/remove members,
 * transfer ownership), and safe group departure with automatic ownership transfer.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  Check,
  ImagePlus,
  Loader2,
  LogOut,
  Search,
  Shield,
  Trash2,
  User,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import {
  addGroupMembers,
  deriveStudentHandle,
  fetchGroupMembers,
  leaveGroupConversation,
  removeGroupMember,
  renameGroupConversation,
  searchRegisteredStudents,
  transferGroupAdmin,
  updateGroupAvatar,
  uploadGroupImage,
  type GroupMember,
  type InboxConversation,
  type InboxPeer,
} from '../lib/inbox'
import {
  MSG_BTN_PRIMARY_PILL,
  MSG_BTN_SECONDARY_ICON,
  MSG_BTN_SECONDARY_PILL,
  MSG_BTN_SELECTED_PILL,
} from './messagesButtonStyles'

interface GroupInfoModalProps {
  isOpen: boolean
  conversation: InboxConversation
  currentUserId: string
  onClose: () => void
  onOpenStudentProfile: (userId: string) => void
  onGroupUpdated: () => Promise<void> | void
  onGroupLeft: (conversationId: string) => void
}

function getInitial(name: string | null | undefined): string {
  const clean = (name || '').trim()
  return (clean.charAt(0) || 'S').toUpperCase()
}

export function GroupInfoModal({
  isOpen,
  conversation,
  currentUserId,
  onClose,
  onOpenStudentProfile,
  onGroupUpdated,
  onGroupLeft,
}: GroupInfoModalProps) {
  const [members, setMembers] = useState<GroupMember[]>([])
  const [isLoadingMembers, setIsLoadingMembers] = useState<boolean>(true)
  const [membersError, setMembersError] = useState<string | null>(null)

  const [titleInput, setTitleInput] = useState<string>(conversation.title || '')
  const [isSavingTitle, setIsSavingTitle] = useState<boolean>(false)
  const [isUpdatingImage, setIsUpdatingImage] = useState<boolean>(false)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  // Add Members Search
  const [showAddMembers, setShowAddMembers] = useState<boolean>(false)
  const [addSearchQuery, setAddSearchQuery] = useState<string>('')
  const [candidateStudents, setCandidateStudents] = useState<InboxPeer[]>([])
  const [selectedNewIds, setSelectedNewIds] = useState<string[]>([])
  const [isSearchingCandidates, setIsSearchingCandidates] = useState<boolean>(false)
  const [isAddingMembers, setIsAddingMembers] = useState<boolean>(false)

  // Member removal / ownership transfer state
  const [busyUserId, setBusyUserId] = useState<string | null>(null)

  // Leave Group confirmation & successor choice (if sole admin)
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState<boolean>(false)
  const [successorAdminId, setSuccessorAdminId] = useState<string>('')
  const [isLeaving, setIsLeaving] = useState<boolean>(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const loadMembers = useCallback(async () => {
    const res = await fetchGroupMembers(conversation.conversationId)
    if (res.error) {
      setMembersError(res.error)
    } else {
      setMembersError(null)
      setMembers(res.members)
    }
    setIsLoadingMembers(false)
  }, [conversation.conversationId])

  useEffect(() => {
    if (!isOpen) return
    const controller = new AbortController()
    let active = true

    fetchGroupMembers(conversation.conversationId, { signal: controller.signal }).then(
      (res) => {
        if (!active || controller.signal.aborted) return
        if (res.error) {
          setMembersError(res.error)
        } else {
          setMembersError(null)
          setMembers(res.members)
        }
        setIsLoadingMembers(false)
      }
    )

    return () => {
      active = false
      controller.abort()
    }
  }, [isOpen, conversation.conversationId])

  // Debounced candidate search when Add Members section is expanded
  useEffect(() => {
    if (!isOpen || !showAddMembers) return

    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setIsSearchingCandidates(true)
      searchRegisteredStudents(addSearchQuery, currentUserId, {
        signal: controller.signal,
      }).then((res) => {
        if (controller.signal.aborted) return
        const existingIds = new Set(members.map((m) => m.userId))
        setCandidateStudents(res.students.filter((s) => !existingIds.has(s.id)))
        setIsSearchingCandidates(false)
      })
    }, 180)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [isOpen, showAddMembers, addSearchQuery, currentUserId, members])

  const myMemberRecord = useMemo(
    () => members.find((m) => m.userId === currentUserId) || null,
    [members, currentUserId]
  )
  const isAdmin =
    myMemberRecord ? myMemberRecord.role === 'admin' : conversation.myRole === 'admin'

  const admins = useMemo(() => members.filter((m) => m.role === 'admin'), [members])
  const otherMembers = useMemo(
    () => members.filter((m) => m.userId !== currentUserId),
    [members, currentUserId]
  )
  const isSoleAdmin = isAdmin && admins.length <= 1 && otherMembers.length > 0

  if (!isOpen) return null

  const handleRenameGroup = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isAdmin || isSavingTitle) return
    setIsSavingTitle(true)
    setActionError(null)
    setActionMessage(null)

    const res = await renameGroupConversation(conversation.conversationId, titleInput)
    setIsSavingTitle(false)

    if (res.error) {
      setActionError(res.error)
      return
    }

    setActionMessage('Group name updated.')
    await onGroupUpdated()
  }

  const handleUploadNewImage = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !isAdmin || isUpdatingImage) return

    setIsUpdatingImage(true)
    setActionError(null)
    setActionMessage(null)

    const uploadRes = await uploadGroupImage(file)
    if (uploadRes.error || !uploadRes.url) {
      setIsUpdatingImage(false)
      setActionError(uploadRes.error || 'Could not upload image.')
      return
    }

    const saveRes = await updateGroupAvatar(conversation.conversationId, uploadRes.url)
    setIsUpdatingImage(false)

    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }

    if (saveRes.error) {
      setActionError(saveRes.error)
      return
    }

    setActionMessage('Group image updated.')
    await onGroupUpdated()
  }

  const handleClearGroupImage = async () => {
    if (!isAdmin || isUpdatingImage) return
    setIsUpdatingImage(true)
    setActionError(null)
    setActionMessage(null)

    const saveRes = await updateGroupAvatar(conversation.conversationId, null)
    setIsUpdatingImage(false)

    if (saveRes.error) {
      setActionError(saveRes.error)
      return
    }

    setActionMessage('Group image removed.')
    await onGroupUpdated()
  }

  const handleToggleCandidate = (id: string) => {
    setSelectedNewIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  const handleConfirmAddMembers = async () => {
    if (!isAdmin || selectedNewIds.length === 0 || isAddingMembers) return
    setIsAddingMembers(true)
    setActionError(null)
    setActionMessage(null)

    const res = await addGroupMembers(conversation.conversationId, selectedNewIds)
    setIsAddingMembers(false)

    if (res.error) {
      setActionError(res.error)
      return
    }

    setSelectedNewIds([])
    setShowAddMembers(false)
    setActionMessage(
      res.addedCount > 0
        ? `Added ${res.addedCount} new member${res.addedCount === 1 ? '' : 's'}.`
        : 'Selected students are already in this group.'
    )
    await Promise.all([loadMembers(), onGroupUpdated()])
  }

  const handleRemoveMember = async (member: GroupMember) => {
    if (!isAdmin || busyUserId) return
    setBusyUserId(member.userId)
    setActionError(null)
    setActionMessage(null)

    const res = await removeGroupMember(conversation.conversationId, member.userId)
    setBusyUserId(null)

    if (res.error) {
      setActionError(res.error)
      return
    }

    setActionMessage(`Removed ${member.fullName} from the group.`)
    await Promise.all([loadMembers(), onGroupUpdated()])
  }

  const handleTransferAdmin = async (member: GroupMember) => {
    if (!isAdmin || busyUserId) return
    setBusyUserId(member.userId)
    setActionError(null)
    setActionMessage(null)

    const res = await transferGroupAdmin(conversation.conversationId, member.userId)
    setBusyUserId(null)

    if (res.error) {
      setActionError(res.error)
      return
    }

    setActionMessage(`Transferred group admin ownership to ${member.fullName}.`)
    await Promise.all([loadMembers(), onGroupUpdated()])
  }

  const handleLeaveGroup = async () => {
    if (isLeaving) return
    setIsLeaving(true)
    setActionError(null)

    const res = await leaveGroupConversation(
      conversation.conversationId,
      isSoleAdmin && successorAdminId ? successorAdminId : null
    )

    setIsLeaving(false)

    if (res.error || !res.left) {
      setActionError(res.error || 'Could not leave group.')
      return
    }

    onGroupLeft(conversation.conversationId)
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="group-info-modal-title"
    >
      <div
        className="w-full max-w-xl rounded-[26px] border-[2.5px] border-[#050505] bg-[#fffef8] shadow-[8px_8px_0_#050505] overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b-[2px] border-[#050505] bg-[#F5F04A] flex items-center justify-between gap-3">
          <h2
            id="group-info-modal-title"
            className="display-font text-xl uppercase tracking-tight text-[#050505]"
          >
            Group Details
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close group details"
            className={MSG_BTN_SECONDARY_ICON}
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {actionError && (
            <div className="rounded-xl border-[2px] border-[#050505] bg-[#F5F04A] px-3.5 py-2.5 text-xs font-bold text-[#050505]">
              {actionError}
            </div>
          )}

          {actionMessage && (
            <div className="rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8] px-3.5 py-2.5 text-xs font-bold text-[#050505]">
              {actionMessage}
            </div>
          )}

          {/* Group Identity Summary + Admin Settings */}
          <div className="rounded-2xl border-[2px] border-[#050505] bg-[#E9E7D8]/55 p-4 space-y-4">
            <div className="flex items-center gap-4">
              {conversation.avatarUrl ? (
                <img
                  src={conversation.avatarUrl}
                  alt={conversation.title || 'Group avatar'}
                  className="h-16 w-16 shrink-0 rounded-2xl border-[2px] border-[#050505] object-cover bg-[#FFFFFF]"
                />
              ) : (
                <div className="h-16 w-16 shrink-0 rounded-2xl border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] grid place-items-center">
                  <Users size={28} />
                </div>
              )}

              <div className="min-w-0 flex-1">
                <h3 className="truncate text-lg font-black text-[#050505]">
                  {conversation.title || 'Campus Group'}
                </h3>
                <p className="text-xs font-bold text-[#050505]/70">
                  {members.length || conversation.memberCount} participants
                  {admins.length > 0 &&
                    ` • Admin: ${admins.map((a) => a.fullName).join(', ')}`}
                </p>
                <span className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-[#050505] bg-[#F5F04A] px-2.5 py-0.5 text-[10px] font-black uppercase text-[#050505]">
                  <Shield size={10} />
                  <span>{isAdmin ? 'You are Group Admin' : 'Member'}</span>
                </span>
              </div>
            </div>

            {isAdmin && (
              <div className="pt-3 border-t border-[#050505]/15 space-y-3">
                <form onSubmit={handleRenameGroup} className="flex items-center gap-2">
                  <input
                    type="text"
                    maxLength={80}
                    value={titleInput}
                    onChange={(e) => setTitleInput(e.target.value)}
                    placeholder="Group name..."
                    aria-label="Edit group name"
                    className="flex-1 min-w-0 rounded-xl border-[2px] border-[#050505] bg-[#FFFFFF] px-3 py-1.5 text-xs font-bold text-[#050505] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isSavingTitle || !titleInput.trim()}
                    className={`${MSG_BTN_PRIMARY_PILL} shrink-0`}
                  >
                    {isSavingTitle ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Check size={14} />
                    )}
                    <span>Rename</span>
                  </button>
                </form>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    onChange={handleUploadNewImage}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isUpdatingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className={MSG_BTN_SECONDARY_PILL}
                  >
                    {isUpdatingImage ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <ImagePlus size={14} />
                    )}
                    <span>Update Image</span>
                  </button>

                  {conversation.avatarUrl && (
                    <button
                      type="button"
                      disabled={isUpdatingImage}
                      onClick={() => void handleClearGroupImage()}
                      className={MSG_BTN_SECONDARY_PILL}
                    >
                      <Trash2 size={14} />
                      <span>Remove Image</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setAddSearchQuery('')
                      setSelectedNewIds([])
                      setShowAddMembers((prev) => !prev)
                    }}
                    className={`${
                      showAddMembers ? MSG_BTN_SELECTED_PILL : MSG_BTN_PRIMARY_PILL
                    } ml-auto`}
                  >
                    <UserPlus size={14} />
                    <span>{showAddMembers ? 'Close Add' : 'Add Members'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Admin-only Add Members Picker */}
          {isAdmin && showAddMembers && (
            <div className="rounded-2xl border-[2px] border-[#050505] bg-[#fffef8] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-[#050505]">
                  Add Registered Students
                </h4>
                <span className="text-[11px] font-semibold text-[#050505]/65">
                  New members only see messages sent after joining
                </span>
              </div>

              <div className="relative flex items-center">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 text-[#050505]/60"
                />
                <input
                  type="search"
                  value={addSearchQuery}
                  onChange={(e) => setAddSearchQuery(e.target.value)}
                  placeholder="Search students by name or university..."
                  aria-label="Search students to add to group"
                  className="w-full rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8]/70 pl-8 pr-3 py-1.5 text-xs font-semibold text-[#050505] focus:bg-[#FFFFFF] focus:outline-none"
                />
              </div>

              <div className="max-h-44 overflow-y-auto space-y-1.5">
                {isSearchingCandidates ? (
                  <div className="py-5 text-center">
                    <Loader2 size={18} className="mx-auto animate-spin text-[#050505]" />
                  </div>
                ) : candidateStudents.length === 0 ? (
                  <p className="py-4 text-center text-xs font-semibold text-[#050505]/65">
                    No additional registered students match your search.
                  </p>
                ) : (
                  candidateStudents.map((student) => {
                    const checked = selectedNewIds.includes(student.id)
                    return (
                      <button
                        key={student.id}
                        type="button"
                        onClick={() => handleToggleCandidate(student.id)}
                        className={`w-full flex items-center justify-between gap-2 rounded-xl border-[1.5px] border-[#050505] px-3 py-2 text-left cursor-pointer ${
                          checked ? 'bg-[#FBF6BE]' : 'bg-[#E9E7D8]/50 hover:bg-[#E9E7D8]'
                        }`}
                      >
                        <div className="min-w-0">
                          <span className="text-xs font-black text-[#050505]">
                            {student.fullName}
                          </span>
                          <span className="ml-1.5 text-[11px] font-semibold text-[#050505]/65">
                            {deriveStudentHandle(student.fullName)}
                          </span>
                        </div>
                        <span
                          className={`h-5 w-5 rounded-full border border-[#050505] grid place-items-center ${
                            checked ? 'bg-[#050505] text-[#F5F04A]' : 'bg-[#FFFFFF]'
                          }`}
                        >
                          {checked && <Check size={11} />}
                        </span>
                      </button>
                    )
                  })
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={selectedNewIds.length === 0 || isAddingMembers}
                  onClick={() => void handleConfirmAddMembers()}
                  className={MSG_BTN_PRIMARY_PILL}
                >
                  {isAddingMembers ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <UserPlus size={14} />
                  )}
                  <span>
                    Add Selected ({selectedNewIds.length})
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Member Roster */}
          <div>
            <h4 className="text-[11px] font-black uppercase tracking-wider text-[#050505]/75 mb-2">
              Group Members ({members.length})
            </h4>

            {isLoadingMembers ? (
              <div className="py-8 text-center">
                <Loader2 size={22} className="mx-auto animate-spin text-[#050505]" />
              </div>
            ) : membersError ? (
              <div className="rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8] p-4 text-xs font-bold text-[#050505]">
                {membersError}
              </div>
            ) : (
              <ul className="space-y-2">
                {members.map((member) => {
                  const isMe = member.userId === currentUserId
                  const isMemberAdmin = member.role === 'admin'
                  const isBusy = busyUserId === member.userId

                  return (
                    <li
                      key={member.userId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-[2px] border-[#050505] bg-[#E9E7D8]/45 px-3 py-2.5"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {member.avatarUrl ? (
                          <img
                            src={member.avatarUrl}
                            alt={member.fullName}
                            className="h-9 w-9 shrink-0 rounded-full border-[1.5px] border-[#050505] object-cover bg-[#FFFFFF]"
                          />
                        ) : (
                          <div className="h-9 w-9 shrink-0 rounded-full border-[1.5px] border-[#050505] bg-[#F5F04A] text-[#050505] font-black text-xs grid place-items-center">
                            {getInitial(member.fullName)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-black text-[#050505]">
                              {member.fullName}
                              {isMe ? ' (You)' : ''}
                            </span>
                            <span className="truncate text-[11px] font-semibold text-[#050505]/65">
                              {deriveStudentHandle(member.fullName)}
                            </span>
                          </div>
                          <p className="truncate text-[11px] font-semibold text-[#050505]/65">
                            {member.university || 'HackhIt Student'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`rounded-full border border-[#050505] px-2 py-0.5 text-[10px] font-black uppercase ${
                            isMemberAdmin
                              ? 'bg-[#050505] text-[#F5F04A]'
                              : 'bg-[#FFFFFF] text-[#050505]'
                          }`}
                        >
                          {isMemberAdmin ? 'Admin' : 'Member'}
                        </span>

                        <button
                          type="button"
                          onClick={() => onOpenStudentProfile(member.userId)}
                          title={`View ${member.fullName} profile`}
                          aria-label={`View ${member.fullName} profile`}
                          className={MSG_BTN_SECONDARY_ICON}
                        >
                          <User size={15} />
                        </button>

                        {isAdmin && !isMe && !isMemberAdmin && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleTransferAdmin(member)}
                              title={`Transfer Admin to ${member.fullName}`}
                              className={`${MSG_BTN_PRIMARY_PILL} !px-3`}
                            >
                              Make Admin
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRemoveMember(member)}
                              title={`Remove ${member.fullName}`}
                              aria-label={`Remove ${member.fullName}`}
                              className={MSG_BTN_SECONDARY_ICON}
                            >
                              {isBusy ? (
                                <Loader2 size={14} className="animate-spin" />
                              ) : (
                                <UserMinus size={15} />
                              )}
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* Leave Group Section */}
          <div className="pt-3 border-t border-[#050505]/15">
            {!confirmLeaveOpen ? (
              <button
                type="button"
                onClick={() => setConfirmLeaveOpen(true)}
                className={MSG_BTN_SECONDARY_PILL}
              >
                <LogOut size={14} />
                <span>Leave Group</span>
              </button>
            ) : (
              <div className="rounded-2xl border-[2px] border-[#050505] bg-[#E9E7D8] p-4 space-y-3">
                <p className="text-xs font-black text-[#050505]">
                  {isSoleAdmin
                    ? 'You are currently the only Group Admin. Leaving transfers admin ownership safely to a remaining member.'
                    : otherMembers.length === 0
                      ? 'You are the last member. Leaving will delete this empty group.'
                      : 'Are you sure you want to leave this group? You will stop receiving new messages here.'}
                </p>

                {isSoleAdmin && (
                  <div>
                    <label
                      htmlFor="next-admin-select"
                      className="block text-[11px] font-bold text-[#050505]/75 mb-1"
                    >
                      New Group Admin (optional — defaults to longest-standing member):
                    </label>
                    <select
                      id="next-admin-select"
                      value={successorAdminId}
                      onChange={(e) => setSuccessorAdminId(e.target.value)}
                      className="w-full rounded-xl border-[2px] border-[#050505] bg-[#FFFFFF] px-3 py-1.5 text-xs font-bold text-[#050505]"
                    >
                      <option value="">Auto-assign longest-standing member</option>
                      {otherMembers.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.fullName} ({deriveStudentHandle(m.fullName)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isLeaving}
                    onClick={() => void handleLeaveGroup()}
                    className={MSG_BTN_PRIMARY_PILL}
                  >
                    {isLeaving ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <LogOut size={14} />
                    )}
                    <span>{isLeaving ? 'Leaving...' : 'Confirm Leave'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isLeaving}
                    onClick={() => setConfirmLeaveOpen(false)}
                    className={MSG_BTN_SECONDARY_PILL}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
