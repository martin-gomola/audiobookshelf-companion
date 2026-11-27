import { useEffect, useRef } from 'react'

import type { PersistedPlaybackState } from '../../lib/types'
import type { AudiobookshelfClient } from '../../lib/api'
import { cachePlayedTrack } from '../../lib/offlineMedia'
import { enableBackgroundAudio, revokePlaybackSources, totalTimeFromTrack, withPlaybackTrack, type ActivePlayback } from './shared'

interface UsePlaybackEffectsOptions {
  activePlayback: ActivePlayback | null
  setActivePlayback: React.Dispatch<React.SetStateAction<ActivePlayback | null>>
  audioRef: React.RefObject<HTMLAudioElement | null>
  playbackStateRef: React.RefObject<PersistedPlaybackState | null>
  playbackRate: number
  setPlaybackTime: React.Dispatch<React.SetStateAction<number>>
  setCurrentTrackDuration: React.Dispatch<React.SetStateAction<number>>
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>
  scheduleProgressCommit: () => void
  flushProgress: (isFinished?: boolean) => void
  client: AudiobookshelfClient
  seekBy: (delta: number) => void
  seekTo: (seconds: number) => void
  jumpToPreviousTrack: () => void
  jumpToNextTrack: () => void
  drainProgressQueue: () => Promise<void>
  playbackTimeRef: React.RefObject<number>
  setPlaybackState: React.Dispatch<React.SetStateAction<PersistedPlaybackState | null>>
  refreshOfflineBooks?: () => Promise<void>
  skipSeconds?: number
  onPlaybackFailure?: (error: unknown, audio: HTMLAudioElement) => void
  playAudio?: (audio: HTMLAudioElement) => Promise<void>
}

export function usePlaybackEffects({
  activePlayback,
  setActivePlayback,
  audioRef,
  playbackStateRef,
  playbackRate,
  setPlaybackTime,
  setCurrentTrackDuration,
  setIsPlaying,
  scheduleProgressCommit,
  flushProgress,
  client,
  seekBy,
  seekTo,
  jumpToPreviousTrack,
  jumpToNextTrack,
  drainProgressQueue,
  playbackTimeRef,
  setPlaybackState,
  refreshOfflineBooks,
  skipSeconds = 30,
  onPlaybackFailure,
  playAudio,
}: UsePlaybackEffectsOptions) {
  const activePlaybackCleanupRef = useRef<ActivePlayback | null>(activePlayback)
  const autoplayPlaybackRef = useRef<ActivePlayback | null>(null)
  const prefetchedSourcesRef = useRef(new Map<string, string>())

  useEffect(() => {
    if (!activePlayback || !audioRef.current) {
      return
    }

    const playbackChanged = activePlayback !== autoplayPlaybackRef.current
    autoplayPlaybackRef.current = activePlayback
    const audio = audioRef.current
    audio.preload = 'auto'
    const currentSource = activePlayback.sources[activePlayback.trackIndex]
    const sourceChanged = audio.src !== currentSource
    if (sourceChanged) {
      const playbackState = playbackStateRef.current
      audio.src = currentSource
      audio.currentTime = Math.max(
        0,
        (playbackState?.itemId === activePlayback.item.id ? playbackState.currentTime : activePlayback.item.currentTime)
          - (activePlayback.session.audioTracks[activePlayback.trackIndex]?.startOffset ?? 0),
      )
    }

    audio.playbackRate = playbackRate

    const baseTitle = document.title.replace(/^▶\s+/, '')
    const playingTitle = `▶ ${activePlayback.item.title} — ${baseTitle}`
    const onPlay = () => {
      // iOS can return the audio session to an ambient category after a
      // lock-screen pause. Its native Media Session handler restarts the
      // media clock, so reassert the playback category from the resulting
      // play event to restore the audible route as well.
      enableBackgroundAudio()
      setIsPlaying(true)
      document.title = playingTitle
      syncMediaSession(activePlayback, audio)
    }
    const onPause = () => {
      setIsPlaying(false)
      flushProgress(false)
      document.title = baseTitle
      syncMediaSession(activePlayback, audio)
    }
    const onLoaded = () => {
      setCurrentTrackDuration(audio.duration || 0)
      syncMediaSession(activePlayback, audio)
    }
    const onMediaStateChange = () => syncMediaSession(activePlayback, audio)
    const onAudioError = () => {
      if (audio.error) {
        onPlaybackFailure?.(audio.error, audio)
      }
    }
    const onEnded = () => {
      const finishedSource = activePlayback.sources[activePlayback.trackIndex]
      if (finishedSource && !finishedSource.startsWith('blob:')) {
        void cachePlayedTrack(client, activePlayback, activePlayback.trackIndex)
          .then(() => refreshOfflineBooks?.())
          .catch(() => {})
      }

      const nextIndex = activePlayback.trackIndex + 1
      if (nextIndex < activePlayback.sources.length) {
        // iOS may suspend the PWA again as soon as this ended callback
        // returns. Start the next source synchronously instead of waiting for
        // loadedmetadata in the interactive track-navigation path.
        const nextKey = prefetchedSourceKey(activePlayback.session.id, nextIndex)
        const prefetchedSource = prefetchedSourcesRef.current.get(nextKey)
        if (prefetchedSource) {
          prefetchedSourcesRef.current.delete(nextKey)
        }
        const track = activePlayback.session.audioTracks[nextIndex]
        const source = prefetchedSource || activePlayback.sources[nextIndex]
          || (track.contentUrl ? client.streamUrl(track.contentUrl) : '')
        if (!source) {
          jumpToNextTrack()
          return
        }
        const next = withPlaybackTrack(activePlayback, nextIndex, source)
        autoplayPlaybackRef.current = next
        setActivePlayback(next)
        audio.src = next.sources[nextIndex]
        audio.currentTime = 0
        enableBackgroundAudio()
        audio.addEventListener('canplay', () => {
          enableBackgroundAudio()
          void attemptAudioPlayback(audio, playAudio, onPlaybackFailure)
        }, { once: true })
        void attemptAudioPlayback(audio, playAudio, onPlaybackFailure)
        return
      }
      setIsPlaying(false)
      flushProgress(true)
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'none'
      }
    }
    const onTimeUpdate = () => {
      if (audio.getAttribute('src') && audio.getAttribute('src') !== currentSource && audio.src !== currentSource) return
      const currentTime = totalTimeFromTrack(activePlayback, audio.currentTime)
      playbackTimeRef.current = currentTime
      setPlaybackTime(currentTime)
      scheduleProgressCommit()
      syncMediaSession(activePlayback, audio)
    }

    audio.addEventListener('play', onPlay)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('loadedmetadata', onLoaded)
    audio.addEventListener('ended', onEnded)
    audio.addEventListener('error', onAudioError)
    audio.addEventListener('timeupdate', onTimeUpdate)
    audio.addEventListener('durationchange', onMediaStateChange)
    audio.addEventListener('ratechange', onMediaStateChange)
    audio.addEventListener('seeked', onMediaStateChange)

    syncMediaSession(activePlayback, audio)

    if (playbackChanged && sourceChanged) {
      enableBackgroundAudio()
      void attemptAudioPlayback(audio, playAudio, onPlaybackFailure)
    }

    return () => {
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('pause', onPause)
      audio.removeEventListener('loadedmetadata', onLoaded)
      audio.removeEventListener('ended', onEnded)
      audio.removeEventListener('error', onAudioError)
      audio.removeEventListener('timeupdate', onTimeUpdate)
      audio.removeEventListener('durationchange', onMediaStateChange)
      audio.removeEventListener('ratechange', onMediaStateChange)
      audio.removeEventListener('seeked', onMediaStateChange)
      document.title = baseTitle
    }
  }, [
    activePlayback,
    audioRef,
    client,
    flushProgress,
    jumpToNextTrack,
    playbackRate,
    playbackStateRef,
    playbackTimeRef,
    refreshOfflineBooks,
    setActivePlayback,
    setCurrentTrackDuration,
    setIsPlaying,
    setPlaybackTime,
    onPlaybackFailure,
    playAudio,
    scheduleProgressCommit,
  ])

  useEffect(() => {
    if (!activePlayback) {
      return
    }

    const nextIndex = activePlayback.trackIndex + 1
    const nextSource = activePlayback.sources[nextIndex]
    if (nextIndex >= activePlayback.sources.length || nextSource?.startsWith('blob:')) {
      return
    }

    const key = prefetchedSourceKey(activePlayback.session.id, nextIndex)
    if (prefetchedSourcesRef.current.has(key)) {
      return
    }

    let cancelled = false
    const prefetchedSources = prefetchedSourcesRef.current
    let objectUrl: string | undefined
    void (async () => {
      const localBlob = await activePlayback.readTrack?.(nextIndex)
      if (localBlob || cancelled) return localBlob
      return cachePlayedTrack(client, activePlayback, nextIndex)
    })()
      .then((blob) => {
        if (!blob || cancelled) {
          return
        }
        objectUrl = URL.createObjectURL(blob)
        prefetchedSources.set(key, objectUrl)
        if (nextSource) void refreshOfflineBooks?.()
      })
      .catch(() => {})

    return () => {
      cancelled = true
      if (objectUrl && prefetchedSources.get(key) === objectUrl) {
        prefetchedSources.delete(key)
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [activePlayback, client, refreshOfflineBooks])

  const activeSessionId = activePlayback?.session.id ?? null
  useEffect(() => {
    const prefetchedSources = prefetchedSourcesRef.current
    return () => {
      for (const source of prefetchedSources.values()) {
        URL.revokeObjectURL(source)
      }
      prefetchedSources.clear()
    }
  }, [activeSessionId])

  useEffect(() => {
    if (!activePlayback || !audioRef.current) {
      return
    }

    const audio = audioRef.current
    const updatePlaybackTime = () => {
      const currentTime = totalTimeFromTrack(activePlayback, audio.currentTime)
      playbackTimeRef.current = currentTime
      setPlaybackTime(currentTime)
    }
    const interval = window.setInterval(() => {
      if (!audio.paused) {
        updatePlaybackTime()
        scheduleProgressCommit()
      }
    }, 1000)

    audio.addEventListener('seeked', updatePlaybackTime)

    return () => {
      window.clearInterval(interval)
      audio.removeEventListener('seeked', updatePlaybackTime)
    }
  }, [activePlayback, audioRef, playbackTimeRef, scheduleProgressCommit, setPlaybackTime])

  useEffect(() => {
    if (!activePlayback) {
      return
    }

    let hiddenAt = 0

    const handleVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now()
        flushProgress(false)
      } else if (hiddenAt > 0 && Date.now() - hiddenAt > 30_000) {
        void (async () => {
          try {
            const fresh = await client.getItem(activePlayback.item.id)
            if (fresh.currentTime > playbackTimeRef.current + 5) {
              setPlaybackState((prev) => prev
                ? {
                    ...prev,
                    currentTime: fresh.currentTime,
                    updatedAt: Date.now(),
                  }
                : prev)
            }
          } catch {
            // offline or server error — keep local state
          }
          void drainProgressQueue()
        })()
      }
    }

    const handleOnline = () => void drainProgressQueue()

    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('online', handleOnline)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('online', handleOnline)
    }
  }, [activePlayback, client, drainProgressQueue, flushProgress, playbackTimeRef, setPlaybackState])

  useEffect(() => {
    if (!activePlayback || !('mediaSession' in navigator)) {
      return
    }

    navigator.mediaSession.metadata = new MediaMetadata({
      title: activePlayback.item.title,
      artist: activePlayback.item.author,
      album: activePlayback.session.audioTracks[activePlayback.trackIndex]?.title,
      artwork: activePlayback.item.coverPath
        ? [{ src: client.coverUrl(activePlayback.item.id), sizes: '512x512', type: 'image/jpeg' }]
        : [],
    })

    const canGoPrevious = activePlayback.trackIndex > 0
    const canGoNext = activePlayback.trackIndex < activePlayback.session.audioTracks.length - 1

    const actions: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      // Use explicit remote handlers so lock-screen Play can restore iOS's
      // playback category before restarting the media element. The default
      // handler may advance the media clock silently while the PWA is locked.
      ['play', () => {
        enableBackgroundAudio()
        const audio = audioRef.current
        if (audio) void attemptAudioPlayback(audio, playAudio, onPlaybackFailure)
      }],
      ['pause', () => audioRef.current?.pause()],
      ['seekbackward', (details) => seekBy(-(details?.seekOffset ?? skipSeconds))],
      ['seekforward', (details) => seekBy(details?.seekOffset ?? skipSeconds)],
      ['seekto', (details) => {
        if (typeof details.seekTime !== 'number') {
          return
        }
        seekTo(details.seekTime)
      }],
      ['previoustrack', canGoPrevious ? () => jumpToPreviousTrack() : null],
      ['nexttrack', canGoNext ? () => jumpToNextTrack() : null],
    ]

    for (const [action, handler] of actions) {
      try {
        navigator.mediaSession.setActionHandler(action, handler)
      } catch {
        // action not supported
      }
    }

    return () => {
      for (const [action] of actions) {
        try {
          navigator.mediaSession.setActionHandler(action, null)
        } catch {
          // ignore
        }
      }
    }
  }, [activePlayback, audioRef, client, jumpToNextTrack, jumpToPreviousTrack, onPlaybackFailure, playAudio, seekBy, seekTo, skipSeconds])

  useEffect(() => {
    if (activePlayback || !('mediaSession' in navigator)) {
      return
    }
    navigator.mediaSession.metadata = null
    navigator.mediaSession.playbackState = 'none'
  }, [activePlayback])

  useEffect(() => {
    for (const source of activePlaybackCleanupRef.current?.sources ?? []) {
      if (source.startsWith('blob:') && !activePlayback?.sources.includes(source)) {
        URL.revokeObjectURL(source)
      }
    }
    activePlaybackCleanupRef.current = activePlayback
  }, [activePlayback])

  useEffect(() => {
    return () => {
      revokePlaybackSources(activePlaybackCleanupRef.current)
    }
  }, [])
}

function attemptAudioPlayback(
  audio: HTMLAudioElement,
  playAudio: ((audio: HTMLAudioElement) => Promise<void>) | undefined,
  onPlaybackFailure: ((error: unknown, audio: HTMLAudioElement) => void) | undefined,
) {
  if (playAudio) return playAudio(audio)
  return audio.play().catch((error) => onPlaybackFailure?.(error, audio))
}

function prefetchedSourceKey(sessionId: string, trackIndex: number) {
  return `${sessionId}:${trackIndex}`
}

function syncMediaSession(activePlayback: ActivePlayback, audio: HTMLAudioElement) {
  if (!('mediaSession' in navigator)) {
    return
  }

  navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing'
  if (!navigator.mediaSession.setPositionState || !Number.isFinite(activePlayback.duration) || activePlayback.duration <= 0) {
    return
  }

  const position = totalTimeFromTrack(activePlayback, audio.currentTime)
  if (!Number.isFinite(position)) {
    return
  }

  try {
    navigator.mediaSession.setPositionState({
      duration: activePlayback.duration,
      position: Math.min(Math.max(position, 0), activePlayback.duration),
      playbackRate: audio.playbackRate,
    })
  } catch {
    // Some browsers reject position state while media metadata is incomplete.
  }
}
