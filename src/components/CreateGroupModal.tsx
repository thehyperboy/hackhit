/**
 * HackhIt — Phase 10, Step 10.2: Create Group Modal
 *
 * Multi-student group creation flow with live registered student search,
 * group name & optional image upload (via community-media), and confirmation review.
 */

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ImagePlus,
  Loader2,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import {
  createGroupConversation,
  deriveStudentHandle,
  searchRegisteredStudents,
  uploadGroupImage,
  type InboxPeer,
} from '../lib/inbox'
import { BTN_BLACK, BTN_WHITE, BTN_YELLOW } from '../lib/buttonStyles'

interface CreateGroupModalProps {
  isOpen: boolean
  currentUserId: string
  currentUserName: string
  onClose: () => void
  onGroupCreated: (conversationId: string) => void
  onSchemaPending: () => void
}

function getInitial(name: string | null | undefined): string {
  const clean = (name || '').trim()
  return (clean.charAt(0) || 'S').toUpperCase()
}

export function CreateGroupModal({
  isOpen,
  currentUserId,
  currentUserName,
  onClose,
  onGroupCreated,
  onSchemaPending,
}: CreateGroupModalProps) {
  const [step, setStep] = useState<'compose' | 'review'>('compose')
  const [groupTitle, setGroupTitle] = useState<string>('')
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null)

  const [searchQuery, setSearchQuery] = useState<string>('')
  const [searchResults, setSearchResults] = useState<InboxPeer[]>([])
  const [isSearching, setIsSearching] = useState<boolean>(false)
  const [searchError, setSearchError] = useState<string | null>(null)

  const [selectedMembers, setSelectedMembers] = useState<InboxPeer[]>([])
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Reset modal state whenever opened cleanly via close handler / unmount
  useEffect(() => {
    return () => {
      if (imagePreviewUrl && imagePreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(imagePreviewUrl)
      }
    }
  }, [imagePreviewUrl])

  // Debounced search of real registered students
  useEffect(() => {
    if (!isOpen || !currentUserId) return

    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setIsSearching(true)
      setSearchError(null)
      searchRegisteredStudents(searchQuery, currentUserId, {
        signal: controller.signal,
      }).then((res) => {
        if (controller.signal.aborted) return
        setSearchResults(res.students)
        setSearchError(res.error)
        setIsSearching(false)
      })
    }, 180)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [isOpen, searchQuery, currentUserId])

  const selectedIds = useMemo(
    () => new Set(selectedMembers.map((m) => m.id)),
    [selectedMembers]
  )

  if (!isOpen) return null

  const cleanTitle = groupTitle.trim().replace(/\s+/g, ' ')
  const canProceedToReview = cleanTitle.length >= 1 && selectedMembers.length >= 1

  const handleToggleStudent = (student: InboxPeer) => {
    setSubmitError(null)
    setSelectedMembers((prev) => {
      if (prev.some((m) => m.id === student.id)) {
        return prev.filter((m) => m.id !== student.id)
      }
      return [...prev, student]
    })
  }

  const handleImagePick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']
    if (!allowed.includes(file.type.toLowerCase())) {
      setSubmitError('Unsupported group image format. Use JPG, PNG, WebP, or GIF.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setSubmitError('Group image must be 5MB or smaller.')
      return
    }

    if (imagePreviewUrl && imagePreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(imagePreviewUrl)
    }

    setSubmitError(null)
    setImageFile(file)
    setImagePreviewUrl(URL.createObjectURL(file))
  }

  const handleClearImage = () => {
    if (imagePreviewUrl && imagePreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(imagePreviewUrl)
    }
    setImageFile(null)
    setImagePreviewUrl(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const handleConfirmCreate = async () => {
    if (isSubmitting || !canProceedToReview) return

    setIsSubmitting(true)
    setSubmitError(null)

    let uploadedAvatarUrl: string | null = null
    if (imageFile) {
      const uploadRes = await uploadGroupImage(imageFile)
      if (uploadRes.error || !uploadRes.url) {
        setIsSubmitting(false)
        setSubmitError(uploadRes.error || 'Failed to upload group image.')
        return
      }
      uploadedAvatarUrl = uploadRes.url
    }

    const res = await createGroupConversation({
      title: cleanTitle,
      memberIds: selectedMembers.map((m) => m.id),
      avatarUrl: uploadedAvatarUrl,
    })

    setIsSubmitting(false)

    if (res.isPendingSchema) {
      onSchemaPending()
      onClose()
      return
    }

    if (res.error || !res.conversationId) {
      setSubmitError(res.error || 'Could not create group conversation.')
      return
    }

    onGroupCreated(res.conversationId)
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-group-modal-title"
    >
      <div
        className="w-full max-w-lg rounded-[26px] border-[2.5px] border-[#050505] bg-[#fffef8] shadow-[8px_8px_0_#050505] overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b-[2px] border-[#050505] bg-[#F5F04A] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {step === 'review' && (
              <button
                type="button"
                onClick={() => {
                  setSubmitError(null)
                  setStep('compose')
                }}
                aria-label="Back to group setup"
                className={`${BTN_WHITE} h-8 w-8 p-0`}
              >
                <ArrowLeft size={14} />
              </button>
            )}
            <h2
              id="create-group-modal-title"
              className="display-font text-xl uppercase tracking-tight text-[#050505]"
            >
              {step === 'compose' ? 'Create Group' : 'Review Group'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close create group modal"
            className={`${BTN_WHITE} h-8 w-8 p-0`}
          >
            <X size={15} />
          </button>
        </div>

        {step === 'compose' ? (
          <>
            {/* Group Name & Optional Image */}
            <div className="p-4 sm:p-5 border-b border-[#050505]/15 space-y-4">
              <div className="flex items-center gap-3.5">
                <div className="relative shrink-0">
                  {imagePreviewUrl ? (
                    <img
                      src={imagePreviewUrl}
                      alt="Group preview"
                      className="h-16 w-16 rounded-2xl border-[2px] border-[#050505] object-cover bg-[#FFFFFF]"
                    />
                  ) : (
                    <div className="h-16 w-16 rounded-2xl border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] grid place-items-center">
                      <Users size={26} />
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <label
                    htmlFor="group-title-input"
                    className="block text-[11px] font-black uppercase tracking-wider text-[#050505]/75 mb-1"
                  >
                    Group Name *
                  </label>
                  <input
                    id="group-title-input"
                    type="text"
                    maxLength={80}
                    value={groupTitle}
                    onChange={(e) => setGroupTitle(e.target.value)}
                    placeholder="e.g., Campus AI Hackathon Squad"
                    className="w-full rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8]/70 px-3 py-2 text-sm font-bold text-[#050505] placeholder:text-[#050505]/45 focus:bg-[#FFFFFF] focus:outline-none"
                  />
                </div>
              </div>

              {/* Group Image Picker */}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  onChange={handleImagePick}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={`${BTN_WHITE} px-3 py-1.5 text-[11px]`}
                >
                  <ImagePlus size={13} />
                  <span>{imageFile ? 'Change Group Image' : 'Upload Group Image'}</span>
                </button>
                {imageFile && (
                  <button
                    type="button"
                    onClick={handleClearImage}
                    className={`${BTN_WHITE} px-3 py-1.5 text-[11px]`}
                  >
                    <Trash2 size={13} />
                    <span>Remove</span>
                  </button>
                )}
              </div>

              {/* Selected Members Chips */}
              {selectedMembers.length > 0 && (
                <div>
                  <p className="text-[11px] font-black uppercase tracking-wider text-[#050505]/70 mb-1.5">
                    Selected Members ({selectedMembers.length})
                  </p>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {selectedMembers.map((member) => (
                      <span
                        key={member.id}
                        className="inline-flex items-center gap-1.5 rounded-full border-[1.5px] border-[#050505] bg-[#F5F04A] pl-2 pr-1.5 py-1 text-xs font-black text-[#050505]"
                      >
                        <span>{member.fullName}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleStudent(member)}
                          aria-label={`Remove ${member.fullName}`}
                          className="grid h-4 w-4 place-items-center rounded-full bg-[#050505] text-[#F5F04A] cursor-pointer"
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Search Registered Students */}
              <div className="relative flex items-center">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 text-[#050505]/60"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search registered students to add..."
                  aria-label="Search registered students for group"
                  className="w-full rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8]/70 pl-9 pr-3 py-2 text-xs font-semibold text-[#050505] placeholder:text-[#050505]/55 focus:bg-[#FFFFFF] focus:outline-none"
                />
              </div>
            </div>

            {/* Student Selection List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-[180px]">
              {isSearching ? (
                <div className="flex flex-col items-center justify-center py-10 text-center">
                  <Loader2 size={24} className="animate-spin text-[#050505]" />
                  <p className="mt-2 text-xs font-bold uppercase tracking-wider text-[#050505]/65">
                    Loading registered students...
                  </p>
                </div>
              ) : searchError ? (
                <div className="rounded-xl border-[2px] border-[#050505] bg-[#E9E7D8] p-4 text-center">
                  <p className="text-xs font-bold text-[#050505]">{searchError}</p>
                </div>
              ) : searchResults.length === 0 ? (
                <div className="py-10 px-4 text-center">
                  <p className="text-xs font-bold text-[#050505]/70">
                    {searchQuery.trim()
                      ? `No registered students matched "${searchQuery}".`
                      : 'No other registered students found.'}
                  </p>
                </div>
              ) : (
                searchResults.map((student) => {
                  const isSelected = selectedIds.has(student.id)
                  return (
                    <button
                      key={student.id}
                      type="button"
                      onClick={() => handleToggleStudent(student)}
                      className={`w-full flex items-center justify-between gap-3 rounded-2xl border-[2px] border-[#050505] p-2.5 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#F5F04A] text-[#050505]'
                          : 'bg-[#E9E7D8]/50 text-[#050505] hover:bg-[#E9E7D8]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {student.avatarUrl ? (
                          <img
                            src={student.avatarUrl}
                            alt={student.fullName}
                            className="h-10 w-10 shrink-0 rounded-full border-[2px] border-[#050505] object-cover bg-[#FFFFFF]"
                          />
                        ) : (
                          <div className="h-10 w-10 shrink-0 rounded-full border-[2px] border-[#050505] bg-[#fffef8] text-[#050505] font-black text-xs grid place-items-center">
                            {getInitial(student.fullName)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-black text-[#050505]">
                              {student.fullName}
                            </span>
                            <span className="truncate text-[11px] font-bold text-[#050505]/65">
                              {deriveStudentHandle(student.fullName)}
                            </span>
                          </div>
                          <p className="truncate text-[11px] font-semibold text-[#050505]/70">
                            {student.university || 'HackhIt Student'}
                          </p>
                        </div>
                      </div>

                      <div
                        aria-hidden="true"
                        className={`h-6 w-6 shrink-0 rounded-full border-[2px] border-[#050505] grid place-items-center ${
                          isSelected
                            ? 'bg-[#050505] text-[#F5F04A]'
                            : 'bg-[#FFFFFF] text-[#050505]'
                        }`}
                      >
                        {isSelected && <Check size={13} />}
                      </div>
                    </button>
                  )
                })
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 border-t-[2px] border-[#050505] bg-[#fffef8] flex items-center justify-between gap-3">
              <span className="text-xs font-bold text-[#050505]/75">
                {selectedMembers.length} member{selectedMembers.length === 1 ? '' : 's'} selected
              </span>
              <button
                type="button"
                disabled={!canProceedToReview}
                onClick={() => {
                  setSubmitError(null)
                  setStep('review')
                }}
                className={`${BTN_BLACK} px-4 py-2 text-xs`}
              >
                <span>Review Group</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </>
        ) : (
          /* Step 2: Review & Confirm */
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {submitError && (
                <div className="rounded-xl border-[2px] border-[#050505] bg-[#F5F04A] p-3 text-xs font-bold text-[#050505]">
                  {submitError}
                </div>
              )}

              <div className="flex items-center gap-4 rounded-2xl border-[2px] border-[#050505] bg-[#E9E7D8]/60 p-4">
                {imagePreviewUrl ? (
                  <img
                    src={imagePreviewUrl}
                    alt={cleanTitle}
                    className="h-16 w-16 shrink-0 rounded-2xl border-[2px] border-[#050505] object-cover bg-[#FFFFFF]"
                  />
                ) : (
                  <div className="h-16 w-16 shrink-0 rounded-2xl border-[2px] border-[#050505] bg-[#F5F04A] text-[#050505] grid place-items-center">
                    <Users size={28} />
                  </div>
                )}
                <div className="min-w-0">
                  <span className="inline-block rounded-full border border-[#050505] bg-[#F5F04A] px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-[#050505]">
                    Group Conversation
                  </span>
                  <h3 className="mt-1 truncate text-lg font-black text-[#050505]">
                    {cleanTitle}
                  </h3>
                  <p className="text-xs font-semibold text-[#050505]/70">
                    {selectedMembers.length + 1} total participants (including you as Admin)
                  </p>
                </div>
              </div>

              <div>
                <h4 className="text-[11px] font-black uppercase tracking-wider text-[#050505]/75 mb-2">
                  Participants Roster
                </h4>
                <ul className="space-y-2">
                  <li className="flex items-center justify-between gap-2 rounded-xl border-[2px] border-[#050505] bg-[#F5F04A]/60 px-3 py-2">
                    <span className="truncate text-xs font-black text-[#050505]">
                      {currentUserName || 'You'}
                    </span>
                    <span className="shrink-0 rounded-full border border-[#050505] bg-[#050505] px-2 py-0.5 text-[10px] font-black uppercase text-[#F5F04A]">
                      Admin (Creator)
                    </span>
                  </li>
                  {selectedMembers.map((member) => (
                    <li
                      key={member.id}
                      className="flex items-center justify-between gap-2 rounded-xl border-[1.5px] border-[#050505] bg-[#E9E7D8]/50 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <span className="truncate text-xs font-bold text-[#050505]">
                          {member.fullName}
                        </span>
                        <span className="ml-1.5 text-[11px] font-semibold text-[#050505]/65">
                          {deriveStudentHandle(member.fullName)}
                        </span>
                      </div>
                      <span className="shrink-0 rounded-full border border-[#050505] bg-[#FFFFFF] px-2 py-0.5 text-[10px] font-bold uppercase text-[#050505]">
                        Member
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t-[2px] border-[#050505] bg-[#fffef8] flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setStep('compose')}
                className={`${BTN_WHITE} px-4 py-2 text-xs`}
              >
                <ArrowLeft size={14} />
                <span>Back</span>
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleConfirmCreate()}
                className={`${BTN_YELLOW} px-5 py-2 text-xs`}
              >
                {isSubmitting ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Check size={14} />
                )}
                <span>{isSubmitting ? 'Creating...' : 'Confirm & Create Group'}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
