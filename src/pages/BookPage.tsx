import { useRef, useState } from 'react'
import { useParams, Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'

import { useAppContext } from '../contexts/AppContext'
import { useClient } from '../contexts/ClientContext'
import { usePlayerContext } from '../contexts/PlayerContext'
import { useToast } from '../contexts/ToastContext'
import { bookItemFromOffline, estimateOfflineSpace, getOfflineBookSummary, isOfflineStorageFull } from '../lib/offlineMedia'
import type { AudioTrack, DownloadProgress } from '../lib/types'
import { formatDuration, formatProgress, formatBytes } from '../lib/utils'

function IconChevronLeft() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="15 18 9 12 15 6" />
    </svg>
  )
}

function IconDownload() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  )
}

function IconRefresh() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  )
}

function IconCheck() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function IconSquare() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="3" />
    </svg>
  )
}

function trackIndexForChapterStart(tracks: AudioTrack[], start: number, fallbackIndex: number) {
  if (tracks.length === 0) {
    return fallbackIndex
  }

  const track = tracks.find((entry) => start >= entry.startOffset && start < entry.startOffset + entry.duration)
  return track?.index ?? fallbackIndex
}

export function BookPage() {
  const { showToast } = useToast()
  const { itemId } = useParams() as { itemId: string }
  const client = useClient()
  const navigate = useNavigate()
  const { startBook, downloadCurrentBook, cancelDownload, removeOfflineTracks, offlineBooks, downloadingItemIds, isOnline } = useAppContext()
  const { activePlayback, seekTo } = usePlayerContext()
  const [descExpanded, setDescExpanded] = useState(false)
  const [showDownloadPicker, setShowDownloadPicker] = useState(false)
  const [selectedTrackIndices, setSelectedTrackIndices] = useState<number[]>([])
  const [downloadTracks, setDownloadTracks] = useState<AudioTrack[]>([])
  const [downloadPending, setDownloadPending] = useState(false)
  const [pendingDownloadTrackCount, setPendingDownloadTrackCount] = useState<number | null>(null)
  const [downloadProgress, setDownloadProgress] = useState<(DownloadProgress & { speedBytesPerSecond: number }) | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [storageFull, setStorageFull] = useState(false)
  const [availableSpace, setAvailableSpace] = useState<number>()
  const [isStartingPlayback, setIsStartingPlayback] = useState(false)
  const downloadSpeedRef = useRef<{ bytes: number, time: number, speedBytesPerSecond: number } | null>(null)
  const offline = offlineBooks.find((book) => book.itemId === itemId)
  const offlineItem = offline ? bookItemFromOffline(offline) : undefined
  const query = useQuery({
    queryKey: ['item', itemId],
    networkMode: 'always',
    queryFn: async () => {
      const localBook = offlineItem ? undefined : await getOfflineBookSummary(itemId)
      const localItem = offlineItem ?? (localBook ? bookItemFromOffline(localBook) : undefined)
      if (localItem && !isOnline) return localItem
      try {
        return await client.getItem(itemId)
      } catch (error) {
        if (localItem) return localItem
        throw error
      }
    },
    initialData: !isOnline ? offlineItem : undefined,
    initialDataUpdatedAt: !isOnline && offlineItem ? Date.now() : undefined,
    staleTime: 60 * 1000,
  })
  const item = query.data
  const isDownloaded = offline?.status === 'downloaded'
  const canPlay = item ? item.audioTracks.length > 0 || item.duration > 0 : false
  const canRead = item ? Boolean(item.ebookFormat) : false
  const completeAudio = Boolean(offline?.tracks.length && offline.tracks.length === offline.totalTracks)
  const playBlocked = !isOnline && !completeAudio

  if (query.isPending) {
    return <main className="screen"><p className="muted" style={{ textAlign: 'center', padding: '48px 0' }}>Loading…</p></main>
  }

  if (query.error || !item) {
    return (
      <main className="screen">
        <section className="card">
          <h2>Book unavailable</h2>
          <p className="muted">{(query.error as Error | null)?.message ?? 'The item could not be loaded.'}</p>
        </section>
      </main>
    )
  }

  const currentItem = item

  async function handleStartPlayback(startTime?: number) {
    setIsStartingPlayback(true)
    try {
      await startBook(currentItem, startTime)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not start playback.', 'error')
      setIsStartingPlayback(false)
    }
  }

  const progressPct = Math.round((item.progress ?? 0) * 100)
  const hasProgress = progressPct > 0
  const downloadedTrackIndices = new Set(offline?.tracks.map((track) => track.trackIndex) ?? [])
  const downloadedTrackCount = offline?.tracks.length ?? 0
  const knownDownloadableTrackCount = offline?.totalTracks
    ?? (currentItem.audioTracks.length > 0 ? currentItem.audioTracks.length : currentItem.chapters.length)
  const downloadableTrackCount = Math.max(knownDownloadableTrackCount, downloadedTrackCount)
  const progressTrackCount = offline
    ? downloadableTrackCount
    : Math.max(pendingDownloadTrackCount ?? 0, downloadedTrackCount)
  const offlineProgressPct = progressTrackCount > 0
    ? Math.min(100, Math.round((downloadedTrackCount / progressTrackCount) * 100))
    : isDownloaded ? 100 : 0
  const isDownloadInProgress = downloadPending || downloadingItemIds.includes(itemId)
  const isInterruptedDownload = offline?.status === 'error'
    || offline?.status === 'downloading' && !isDownloadInProgress
  const hasOfflineProgress = canPlay && (Boolean(offline) || downloadPending) && (isDownloadInProgress || downloadedTrackCount > 0)
  const downloadUnit = progressTrackCount === currentItem.chapters.length ? 'chapters' : 'tracks'
  const offlineProgressLabel = isDownloadInProgress
    ? `Downloading ${downloadedTrackCount} of ${progressTrackCount} ${downloadUnit}`
    : `${downloadedTrackCount} of ${progressTrackCount} ${downloadUnit} saved`
  const downloadBytes = downloadProgress?.completedBytes ?? offline?.totalBytes ?? 0
  const downloadTotalBytes = downloadProgress?.totalBytes ?? (isDownloadInProgress ? item.size : offline?.totalBytes) ?? 0
  const downloadSizeLabel = downloadBytes > 0 || downloadTotalBytes > 0
    ? downloadTotalBytes > downloadBytes
      ? `${formatBytes(downloadBytes)} of ${formatBytes(downloadTotalBytes)}`
      : formatBytes(downloadBytes)
    : ''
  const downloadSpeedLabel = isDownloadInProgress && downloadProgress && downloadProgress.speedBytesPerSecond > 0
    ? `${formatBytes(downloadProgress.speedBytesPerSecond)}/s`
    : ''
  const offlineTransferLabel = [downloadSizeLabel, downloadSpeedLabel].filter(Boolean).join(' · ')

  function toggleTrack(index: number) {
    setSelectedTrackIndices((current) => (
      current.includes(index)
        ? current.filter((value) => value !== index)
        : [...current, index].sort((a, b) => a - b)
    ))
  }

  async function handleDownload() {
    setDownloadError(null)
    setStorageFull(false)
    try {
      if (!canPlay) {
        await downloadCurrentBook(currentItem)
        return
      }

      const tracks = currentItem.audioTracks.length > 0
        ? currentItem.audioTracks
        : (await client.startPlayback(currentItem.id)).audioTracks

      setAvailableSpace(undefined)
      setDownloadTracks(tracks)
      setSelectedTrackIndices([])
      setShowDownloadPicker(true)
      setAvailableSpace(await estimateOfflineSpace())
    } catch (error) {
      showDownloadFailure(error)
    }
  }

  function showDownloadFailure(error: unknown) {
    const full = isOfflineStorageFull(error)
    setStorageFull(full)
    setDownloadError(full
      ? 'Offline storage is full. Remove some downloads to free up space, then try again.'
      : error instanceof Error ? error.message : 'The download was interrupted.')
  }

  async function confirmSelectedDownload() {
    const tracksToDownload = selectedTrackIndices
    setDownloadPending(true)
    setPendingDownloadTrackCount(tracksToDownload.length)
    setDownloadProgress(null)
    setDownloadError(null)
    setStorageFull(false)
    downloadSpeedRef.current = null
    setShowDownloadPicker(false)
    setSelectedTrackIndices([])
    setDownloadTracks([])
    try {
      await downloadCurrentBook(currentItem, {
        selectedTrackIndices: tracksToDownload,
        onProgress: handleDownloadProgress,
      })
    } catch (error) {
      showDownloadFailure(error)
    } finally {
      setDownloadPending(false)
      setPendingDownloadTrackCount(null)
      downloadSpeedRef.current = null
    }
  }

  function handleDownloadProgress(progress: DownloadProgress) {
    const now = performance.now()
    const previous = downloadSpeedRef.current
    const secondsSincePrevious = previous ? (now - previous.time) / 1000 : 0
    const bytesSincePrevious = previous ? progress.completedBytes - previous.bytes : 0
    const speedBytesPerSecond = secondsSincePrevious > 0 && bytesSincePrevious > 0
      ? bytesSincePrevious / secondsSincePrevious
      : previous?.speedBytesPerSecond ?? 0

    downloadSpeedRef.current = {
      bytes: progress.completedBytes,
      time: now,
      speedBytesPerSecond,
    }
    setDownloadProgress({ ...progress, speedBytesPerSecond })
  }

  async function handleRemoveDownloadedTrack(track: AudioTrack) {
    setSelectedTrackIndices((current) => current.filter((index) => downloadTracks[index]?.index !== track.index))
    await removeOfflineTracks(currentItem.id, [track.index])
  }

  return (
    <main className="screen book-detail">
      <button className="bd-back" onClick={() => navigate(-1)}>
        <IconChevronLeft />
        Back
      </button>

      {/* Cover hero — full-width, centered. Two <img> tags so non-1:1 covers
          get the same blurred-backdrop fill as the library grid and player,
          instead of the bare --surface-dark letterbox bars. */}
      <div className="bd-cover-wrap">
        <div className="bd-cover">
          {item.coverPath ? (
            <>
              <img className="cover-img-bg" src={client.coverUrl(item.id)} alt="" aria-hidden="true" />
              <img className="cover-img cover-img-loaded" src={client.coverUrl(item.id)} alt={item.title} />
            </>
          ) : null}
        </div>
      </div>

      {/* Title block */}
      <div className="bd-title-block">
        <h1 className="bd-title">{item.title}</h1>
        <p className="bd-author">{item.author}</p>
        <p className="bd-format">
          {canPlay ? formatDuration(item.duration) : 'Ebook'}
          {item.ebookFormat ? ` · ${item.ebookFormat.toUpperCase()}` : ''}
        </p>
      </div>

      {/* Actions */}
      <div className="bd-actions">
        {canPlay ? (
          <button
            className="primary-button bd-action-main"
            onClick={() => void handleStartPlayback()}
            disabled={playBlocked || isStartingPlayback}
            title={playBlocked ? 'Not available offline — download first' : undefined}
          >
            {isStartingPlayback
              ? 'Starting…'
              : playBlocked
              ? 'Offline — not downloaded'
              : item.currentTime > 0 ? `Resume · ${formatDuration(item.currentTime)}` : 'Play'}
          </button>
        ) : null}
        {canRead ? (
          playBlocked ? (
            <button
              className={clsx(canPlay ? 'ghost-button' : 'primary-button', 'bd-action-main')}
              disabled
              title="Not available offline — download first"
            >
              Offline — not downloaded
            </button>
          ) : (
            <Link className={clsx(canPlay ? 'ghost-button' : 'primary-button', 'bd-action-main')} to={`/read/${item.id}`} replace>
              {item.ebookLocation ? 'Continue reading' : 'Read'}
            </Link>
          )
        ) : null}
        {canPlay || canRead ? (
          showDownloadPicker ? (
            <div className="bd-download-actions">
              <button
                className="primary-button bd-action-secondary"
                disabled={selectedTrackIndices.length === 0}
                onClick={() => void confirmSelectedDownload()}
              >
                Download selected
              </button>
              <button
                className="ghost-button bd-action-secondary"
                onClick={() => {
                  setShowDownloadPicker(false)
                  setSelectedTrackIndices([])
                  setDownloadTracks([])
                }}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              className={clsx('ghost-button', 'bd-action-secondary', { 'danger-button': isDownloadInProgress })}
              onClick={() => {
                if (isDownloadInProgress) {
                  cancelDownload(itemId)
                } else {
                  void handleDownload()
                }
              }}
            >
              {isDownloadInProgress
                ? <><IconSquare /> Stop download</>
                : offline?.status === 'downloaded' ? <><IconRefresh /> Redownload</>
                  : isInterruptedDownload ? <><IconRefresh /> Retry download</>
                    : <><IconDownload /> Download</>}
            </button>
          )
        ) : null}
      </div>

      {downloadError || isInterruptedDownload ? (
        <p className="bd-download-error" role="status">
          {downloadError ?? 'The previous download was interrupted. Choose tracks to retry.'}
          {storageFull ? <> <Link to="/downloads">Manage downloads</Link></> : null}
        </p>
      ) : null}

      {canPlay && showDownloadPicker ? (
        <div className="bd-track-picker">
          <div className="section-heading">
            <h3 className="bd-section-title">Select tracks to download</h3>
            <span className="muted">
              {selectedTrackIndices.length} selected
              {downloadedTrackCount > 0 ? ` · ${downloadedTrackCount} downloaded` : ''}
            </span>
          </div>
          {availableSpace !== undefined ? (
            <p className="muted">Estimated available space: {formatBytes(availableSpace)}</p>
          ) : null}
          <div className="chapter-list">
            {downloadTracks.map((track, index) => {
              const isSelected = selectedTrackIndices.includes(index)
              const isSaved = downloadedTrackIndices.has(track.index)

              if (isSaved) {
                return (
                  <div
                    key={`${track.index}-${track.title}`}
                    className="chapter-row bd-download-row downloaded"
                  >
                    <span className="bd-download-copywrap">
                      <strong>{track.title}</strong>
                      <span>{formatDuration(track.duration)} · Downloaded</span>
                    </span>
                    <button
                      type="button"
                      className="ghost-button danger-button bd-download-remove"
                      onClick={() => void handleRemoveDownloadedTrack(track)}
                    >
                      Remove
                    </button>
                  </div>
                )
              }

              return (
                <button
                  key={`${track.index}-${track.title}`}
                  className={clsx('chapter-row', 'bd-download-row', {
                    active: isSelected,
                  })}
                  onClick={() => toggleTrack(index)}
                >
                  <span className="bd-download-copywrap">
                    <strong>{track.title}</strong>
                    <span>{formatDuration(track.duration)}</span>
                  </span>
                  <span className="bd-download-check" aria-hidden="true">
                    {isSelected ? <IconCheck /> : <IconSquare />}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      {hasOfflineProgress ? (
        <div className={clsx('bd-progress-section', 'bd-offline-progress-section', { downloading: isDownloadInProgress })} aria-label="Offline download progress">
          <div className="bd-progress-track">
            <div className="bd-progress-fill" style={{ width: `${offlineProgressPct}%` }} />
          </div>
          <span className="bd-progress-label">
            {offlineProgressPct}% offline · {offlineProgressLabel}
            {offlineTransferLabel ? ` · ${offlineTransferLabel}` : ''}
          </span>
          {!isDownloadInProgress && downloadedTrackCount > 0 ? (
            <span className="muted">{completeAudio ? 'Full audiobook available offline' : 'Partially downloaded'}</span>
          ) : null}
        </div>
      ) : null}

      {/* Progress bar (only if started) */}
      {hasProgress ? (
        <div className="bd-progress-section">
          <div className="bd-progress-track">
            <div className="bd-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <span className="bd-progress-label">{progressPct}% complete</span>
        </div>
      ) : null}

      {/* Stats strip */}
      <div className="bd-stats">
        <div className="bd-stat">
          <span className="bd-stat-value">{formatProgress(item.progress)}</span>
          <span className="bd-stat-label">Progress</span>
        </div>
        <div className="bd-stat-divider" />
        <div className="bd-stat">
          <span className="bd-stat-value">{canPlay ? item.chapters.length : item.ebookFormat?.toUpperCase()}</span>
          <span className="bd-stat-label">{canPlay ? 'Chapters' : 'Format'}</span>
        </div>
        <div className="bd-stat-divider" />
        <div className="bd-stat">
          <span className="bd-stat-value">
            {canPlay
              ? (hasOfflineProgress ? `${offlineProgressPct}%` : (offline?.status === 'downloaded' ? '✓' : '—'))
              : formatProgress(item.ebookProgress)}
          </span>
          <span className="bd-stat-label">{canPlay ? 'Offline' : 'Read'}</span>
        </div>
      </div>

      {/* Synopsis */}
      {item.description?.trim() ? (
        <div className={clsx('bd-description', { expanded: descExpanded })}>
          <h3 className="bd-section-title">Synopsis</h3>
          <p>{item.description.trim().replace(/\s+/g, ' ')}</p>
          <button className="bd-description-toggle" onClick={() => setDescExpanded(!descExpanded)}>
            {descExpanded ? 'Show less' : '... more'}
          </button>
        </div>
      ) : null}

      {/* Narration & Media */}
      {canPlay ? (
        <div className="bd-info-section">
          <h3 className="bd-section-title">Narration &amp; Media</h3>
          <dl className="bd-info-grid">
            {item.narrator ? (
              <div className="bd-info-row">
                <dt>Narrator</dt>
                <dd>{item.narrator}</dd>
              </div>
            ) : null}
            <div className="bd-info-row">
              <dt>Duration</dt>
              <dd>{formatDuration(item.duration)}</dd>
            </div>
            {item.size ? (
              <div className="bd-info-row">
                <dt>Size</dt>
                <dd>{formatBytes(item.size)}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}

      {/* Chapters */}
      {canPlay && item.chapters.length > 0 ? (
        <div className="bd-chapters">
          <h3 className="bd-section-title">Chapters</h3>
          <div className="chapter-list">
            {item.chapters.map((chapter, index) => {
              const chapterTrackIndex = trackIndexForChapterStart(currentItem.audioTracks, chapter.start, index)
              const isChapterSaved = downloadedTrackIndices.has(chapterTrackIndex)

              return (
                <button
                  key={`${chapter.start}-${index}`}
                  className={clsx('chapter-row', { downloaded: isChapterSaved })}
                  disabled={isStartingPlayback}
                  onClick={() => {
                    if (activePlayback?.item.id === item.id) {
                      seekTo(chapter.start)
                    } else {
                      void handleStartPlayback(chapter.start)
                    }
                  }}
                >
                  <strong>{chapter.title}</strong>
                  <span className="bd-chapter-meta">
                    {isChapterSaved ? (
                      <span className="bd-chapter-saved">
                        <IconCheck />
                        Downloaded
                      </span>
                    ) : null}
                    <span>{formatDuration(chapter.start)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </main>
  )
}
