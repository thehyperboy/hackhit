/**
 * HackhIt — Phase 10, Step 10.4: Private Chat Attachment Renderer
 *
 * Renders image thumbnails and PDF/document cards inside message bubbles,
 * resolving short-lived authenticated signed URLs on demand via Supabase Storage RLS.
 */

import { useEffect, useState } from 'react'
import {
  AlertCircle,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
} from 'lucide-react'
import {
  createAttachmentSignedUrl,
  formatAttachmentSize,
  isImageAttachmentMime,
  type MessageAttachment,
} from '../lib/inbox'
import { BTN_BLACK, BTN_WHITE } from '../lib/buttonStyles'

interface ChatAttachmentPreviewProps {
  attachment: MessageAttachment
  localPreviewUrl?: string | null
  isOptimistic?: boolean
  onOpenImageLightbox?: (url: string, fileName: string) => void
}

function getFileExtensionLabel(fileName: string, mimeType: string): string {
  const ext = fileName.split('.').pop()?.trim().toUpperCase()
  if (ext && ext.length <= 6) return ext
  if (mimeType === 'application/pdf') return 'PDF'
  return 'FILE'
}

export function ChatAttachmentPreview({
  attachment,
  localPreviewUrl = null,
  isOptimistic = false,
  onOpenImageLightbox,
}: ChatAttachmentPreviewProps) {
  const isImage = isImageAttachmentMime(attachment.mimeType)
  const [signedUrl, setSignedUrl] = useState<string | null>(null)
  const [isLoadingUrl, setIsLoadingUrl] = useState<boolean>(
    Boolean(isImage && !isOptimistic && !localPreviewUrl)
  )
  const [urlError, setUrlError] = useState<string | null>(null)
  const [isDownloading, setIsDownloading] = useState<boolean>(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState<number>(0)

  useEffect(() => {
    if (!isImage || isOptimistic || localPreviewUrl) return
    let active = true

    createAttachmentSignedUrl(attachment.storagePath, {
      expiresInSeconds: 300,
    }).then((res) => {
      if (!active) return
      if (res.error || !res.url) {
        setUrlError(res.error || 'Could not authorize image preview.')
        setSignedUrl(null)
      } else {
        setUrlError(null)
        setSignedUrl(res.url)
      }
      setIsLoadingUrl(false)
    })

    return () => {
      active = false
    }
  }, [attachment.storagePath, isImage, isOptimistic, localPreviewUrl, reloadToken])

  const effectiveImageUrl = localPreviewUrl || signedUrl

  const handleOpen = async () => {
    if (isOptimistic) return
    setActionError(null)

    if (effectiveImageUrl && isImage && onOpenImageLightbox) {
      onOpenImageLightbox(effectiveImageUrl, attachment.fileName)
      return
    }

    const res = await createAttachmentSignedUrl(attachment.storagePath, {
      expiresInSeconds: 300,
    })
    if (res.error || !res.url) {
      setActionError(res.error || 'Unable to open attachment.')
      return
    }
    if (isImage && onOpenImageLightbox) {
      setSignedUrl(res.url)
      onOpenImageLightbox(res.url, attachment.fileName)
    } else {
      window.open(res.url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleDownload = async () => {
    if (isOptimistic || isDownloading) return
    setIsDownloading(true)
    setActionError(null)

    const res = await createAttachmentSignedUrl(attachment.storagePath, {
      downloadFileName: attachment.fileName,
      expiresInSeconds: 180,
    })

    setIsDownloading(false)

    if (res.error || !res.url) {
      setActionError(res.error || 'Download unauthorized or failed.')
      return
    }

    const anchor = document.createElement('a')
    anchor.href = res.url
    anchor.download = attachment.fileName
    anchor.rel = 'noopener noreferrer'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
  }

  if (isImage) {
    return (
      <div className="mb-1.5 space-y-1.5">
        {isLoadingUrl ? (
          <div className="flex h-40 w-56 max-w-full flex-col items-center justify-center rounded-xl border-[2px] border-[#050505] bg-[#fffef8] text-[#050505]">
            <Loader2 size={20} className="animate-spin text-[#050505]" />
            <span className="mt-1.5 text-[10px] font-bold uppercase tracking-wider">
              Loading secure preview...
            </span>
          </div>
        ) : urlError ? (
          <div className="rounded-xl border-[2px] border-[#050505] bg-[#fffef8] p-3 text-[#050505]">
            <div className="flex items-center gap-1.5 text-xs font-bold">
              <AlertCircle size={14} />
              <span className="truncate">{attachment.fileName}</span>
            </div>
            <p className="mt-1 text-[11px] font-medium text-[#050505]/75">{urlError}</p>
            <button
              type="button"
              onClick={() => {
                setIsLoadingUrl(true)
                setUrlError(null)
                setReloadToken((n) => n + 1)
              }}
              className={`${BTN_BLACK} mt-2 px-2.5 py-1 text-[10px]`}
            >
              <RefreshCw size={11} />
              <span>Retry</span>
            </button>
          </div>
        ) : effectiveImageUrl ? (
          <button
            type="button"
            disabled={isOptimistic}
            onClick={() => void handleOpen()}
            className="block overflow-hidden rounded-xl border-[2px] border-[#050505] bg-[#FFFFFF] cursor-pointer focus:outline-none"
            title={`Open ${attachment.fileName}`}
          >
            <img
              src={effectiveImageUrl}
              alt={attachment.fileName}
              className="max-h-64 w-full max-w-[280px] object-cover"
            />
          </button>
        ) : null}

        <div className="flex items-center justify-between gap-2 text-[11px] text-[#050505]">
          <span className="truncate font-bold max-w-[170px]">{attachment.fileName}</span>
          <span className="shrink-0 font-semibold opacity-75">
            {formatAttachmentSize(attachment.fileSize)}
          </span>
        </div>

        {!isOptimistic && !urlError && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleOpen()}
              className={`${BTN_WHITE} px-2.5 py-1 text-[10px]`}
            >
              <ExternalLink size={11} />
              <span>Open</span>
            </button>
            <button
              type="button"
              disabled={isDownloading}
              onClick={() => void handleDownload()}
              className={`${BTN_BLACK} px-2.5 py-1 text-[10px]`}
            >
              {isDownloading ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <Download size={11} />
              )}
              <span>Download</span>
            </button>
          </div>
        )}

        {actionError && (
          <p className="text-[11px] font-bold text-[#050505]">{actionError}</p>
        )}
      </div>
    )
  }

  // Document / PDF card
  return (
    <div className="mb-1.5 rounded-xl border-[2px] border-[#050505] bg-[#fffef8] p-2.5 text-[#050505] shadow-[1.5px_1.5px_0_#050505]">
      <div className="flex items-center gap-2.5">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border-[1.5px] border-[#050505] bg-[#F5F04A] text-[#050505]">
          <FileText size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-black text-[#050505]">
            {attachment.fileName}
          </p>
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#050505]/70">
            {getFileExtensionLabel(attachment.fileName, attachment.mimeType)} •{' '}
            {formatAttachmentSize(attachment.fileSize)}
          </p>
        </div>
      </div>

      {!isOptimistic && (
        <div className="mt-2.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleOpen()}
            className={`${BTN_WHITE} px-2.5 py-1 text-[10px]`}
          >
            <ExternalLink size={11} />
            <span>Open</span>
          </button>
          <button
            type="button"
            disabled={isDownloading}
            onClick={() => void handleDownload()}
            className={`${BTN_BLACK} px-2.5 py-1 text-[10px]`}
          >
            {isDownloading ? (
              <Loader2 size={11} className="animate-spin" />
            ) : (
              <Download size={11} />
            )}
            <span>Download</span>
          </button>
        </div>
      )}

      {actionError && (
        <p className="mt-1.5 text-[11px] font-bold text-[#050505]">{actionError}</p>
      )}
    </div>
  )
}
