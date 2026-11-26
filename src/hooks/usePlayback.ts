import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'

import type { AudiobookshelfClient } from '../lib/api'
import { getOfflineBook } from '../lib/offlineMedia'
import { loadBookRate, saveBookRate, savePlaybackState } from '../lib/appStorage'
import type { BookItem, PersistedPlaybackState, PlaybackSession } from '../lib/types'
import { clamp } from '../lib/utils'
import { buildOfflineSession, enableBackgroundAudio, hasCompleteOfflineTracks, playbackFailureMessage, PLAYBACK_START_TIMEOUT_MS, revokePlaybackSources, totalTimeFromTrack, trackForTime, type ActivePlayback } from './playback/shared'
import { usePlaybackEffects } from './playback/usePlaybackEffects'
import { usePlaybackProgress } from './playback/usePlaybackProgress'
import { useSkipSeconds } from './usePlaybackPrefs'

export type { ActivePlayback } from './playback/shared'

export function usePlayback(
  client: AudiobookshelfClient,
  session: { token: string } | null,
  playbackState: PersistedPlaybackState | null,
  setPlaybackState: React.Dispatch<React.SetStateAction<PersistedPlaybackState | null>>,
  refreshOfflineBooks?: () => Promise<void>,
  notifyPlaybackFailure?: (message: string) => void,
) {
  const [activePlayback, setActivePlayback] = useState<ActivePlayback | null>(null)
  const [playbackTime, setPlaybackTime] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [playbackRate, setPlaybackRateState] = useState(() => playbackState?.rate ?? 1)
  const [currentTrackDuration, setCurrentTrackDuration] = useState(0)
  const audioRef = useRef<HTMLAudioElement>(null)
  const isSeekingRef = useRef(false)
  const activePlaybackRef = useRef(activePlayback)
  const sessionRef = useRef(session)
  const playbackStateRef = useRef(playbackState)
  const playbackTimeRef = useRef(playbackTime)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const playbackRateRef = useRef(playbackRate)
  const pendingTrackLoadRef = useRef<(() => void) | null>(null)
  const playbackStartTimerRef = useRef<number | null>(null)
  const playAttemptRef = useRef(0)
  const reportPlaybackFailure = useCallback((error: unknown, audio: HTMLAudioElement) => {
    notifyPlaybackFailure?.(playbackFailureMessage(error, audio.error?.code))
  }, [notifyPlaybackFailure])
  const clearPlaybackStartTimer = useCallback(() => {
    if (playbackStartTimerRef.current !== null) {
      window.clearTimeout(playbackStartTimerRef.current)
      playbackStartTimerRef.current = null
    }
    playAttemptRef.current += 1
  }, [])
  const playAudio = useCallback(async (audio: HTMLAudioElement) => {
    clearPlaybackStartTimer()
    const attempt = playAttemptRef.current
    playbackStartTimerRef.current = window.setTimeout(() => {
      if (playAttemptRef.current !== attempt) return
      playbackStartTimerRef.current = null
      playAttemptRef.current += 1
      notifyPlaybackFailure?.('Audio did not start within 20 seconds. Check the connection and tap Play to try again.')
    }, PLAYBACK_START_TIMEOUT_MS)

    try {
      await audio.play()
    } catch (error) {
      if (playAttemptRef.current === attempt) {
        clearPlaybackStartTimer()
        reportPlaybackFailure(error, audio)
      }
    }
  }, [clearPlaybackStartTimer, notifyPlaybackFailure, reportPlaybackFailure])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return

    audio.addEventListener('playing', clearPlaybackStartTimer)
    audio.addEventListener('pause', clearPlaybackStartTimer)
    audio.addEventListener('error', clearPlaybackStartTimer)
    return () => {
      audio.removeEventListener('playing', clearPlaybackStartTimer)
      audio.removeEventListener('pause', clearPlaybackStartTimer)
      audio.removeEventListener('error', clearPlaybackStartTimer)
      clearPlaybackStartTimer()
    }
  }, [clearPlaybackStartTimer])

  useEffect(() => {
    activePlaybackRef.current = activePlayback
    sessionRef.current = session
    playbackStateRef.current = playbackState
    playbackTimeRef.current = playbackTime
    playbackRateRef.current = playbackRate
  }, [activePlayback, playbackRate, playbackState, playbackTime, session])

  const createSourcesForItem = useCallback((sessionValue: PlaybackSession, offline: Awaited<ReturnType<typeof getOfflineBook>>) => {
    if (offline?.status === 'downloaded') {
      return sessionValue.audioTracks.map((track) => {
        const stored = offline.tracks.find((savedTrack) => savedTrack.trackIndex === track.index)
        if (!stored) {
          return client.streamUrl(track.contentUrl)
        }
        if (!stored.blob) {
          return client.streamUrl(track.contentUrl)
        }
        return URL.createObjectURL(stored.blob)
      })
    }
    return sessionValue.audioTracks.map((track) => client.streamUrl(track.contentUrl))
  }, [client])

  const { drainProgressQueue, scheduleProgressCommit, flushProgress } = usePlaybackProgress({
    isSeekingRef,
    client,
    queryClient,
    setPlaybackState,
    activePlaybackRef,
    sessionRef,
    playbackStateRef,
    playbackTimeRef,
    playbackRateRef,
  })

  const togglePlayback = useCallback(async () => {
    const audio = audioRef.current
    if (!audio) {
      return
    }
    if (audio.paused) {
      enableBackgroundAudio()
      await playAudio(audio)
      return
    }
    audio.pause()
  }, [playAudio, reportPlaybackFailure])

  const seekTo = useCallback((seconds: number) => {
    const ap = activePlaybackRef.current
    const audio = audioRef.current
    if (!ap || !audio) {
      return
    }
    const clamped = clamp(seconds, 0, ap.duration)
    const nextTrackIndex = trackForTime(ap.session.audioTracks, clamped)
    const track = ap.session.audioTracks[nextTrackIndex]
    const nextSource = ap.sources[nextTrackIndex]
    const nextTime = clamped - track.startOffset
    const wasPlaying = !audio.paused
    const isChangingTrack = nextTrackIndex !== ap.trackIndex

    pendingTrackLoadRef.current?.()
    playbackTimeRef.current = clamped
    setPlaybackTime(clamped)

    if (!isChangingTrack) {
      audio.currentTime = nextTime
      return
    }

    // Cross-track seek: assigning a new src resets the element to readyState 0,
    // so currentTime/play must wait until media data is available. Avoid
    // assigning currentTime inside loadedmetadata: WebKit can then disable
    // future seeking on the element in an installed iOS PWA. We also defer the
    // setActivePlayback() call until after the source is wired up — calling it
    // first would re-run the main playback effect which unconditionally calls
    // audio.play(), producing a spurious play() on a still-loading element.
    if (sourcesMatch(audio.src, nextSource)) {
      setActivePlayback({ ...ap, trackIndex: nextTrackIndex })
      audio.currentTime = nextTime
      if (wasPlaying) {
        enableBackgroundAudio()
        void playAudio(audio)
      }
      return
    }

    const onLoaded = () => {
      if (pendingTrackLoadRef.current !== cancel) {
        return
      }
      pendingTrackLoadRef.current = null
      audio.currentTime = nextTime
      setActivePlayback({ ...ap, trackIndex: nextTrackIndex })
      if (wasPlaying) {
        enableBackgroundAudio()
        void playAudio(audio)
      }
    }
    const cancel = () => {
      audio.removeEventListener('loadeddata', onLoaded)
      if (pendingTrackLoadRef.current === cancel) {
        pendingTrackLoadRef.current = null
      }
    }
    pendingTrackLoadRef.current = cancel
    audio.addEventListener('loadeddata', onLoaded, { once: true })
    audio.src = nextSource
    audio.load()
  }, [playAudio])

  const seekBy = useCallback((delta: number) => {
    const ap = activePlaybackRef.current
    const audioTime = audioRef.current?.currentTime
    const currentTime = ap && audioTime != null && Number.isFinite(audioTime)
      ? totalTimeFromTrack(ap, audioTime)
      : playbackTimeRef.current
    seekTo(currentTime + delta)
  }, [seekTo])

  // jumpToTrack/jumpToPreviousTrack/jumpToNextTrack are memoised so the
  // Media Session effect (in usePlaybackEffects) keeps stable handler
  // identities across renders. They sit above usePlaybackEffects so they
  // can be passed in as stable callbacks rather than fresh arrow wrappers.
  const jumpToTrack = useCallback((index: number) => {
    const ap = activePlaybackRef.current
    const audio = audioRef.current
    if (!ap || !audio) {
      return
    }
    const track = ap.session.audioTracks[index]
    if (!track) {
      return
    }
    pendingTrackLoadRef.current?.()
    const next = { ...ap, trackIndex: index }
    if (sourcesMatch(audio.src, ap.sources[index])) {
      setActivePlayback(next)
      audio.currentTime = 0
      enableBackgroundAudio()
      void playAudio(audio)
      return
    }

    const onLoaded = () => {
      if (pendingTrackLoadRef.current !== cancel) {
        return
      }
      pendingTrackLoadRef.current = null
      audio.currentTime = 0
      setActivePlayback(next)
      enableBackgroundAudio()
      void playAudio(audio)
    }
    const cancel = () => {
      audio.removeEventListener('loadeddata', onLoaded)
      if (pendingTrackLoadRef.current === cancel) {
        pendingTrackLoadRef.current = null
      }
    }
    pendingTrackLoadRef.current = cancel
    audio.addEventListener('loadeddata', onLoaded, { once: true })
    audio.src = ap.sources[index]
    audio.load()
  }, [playAudio])

  const jumpToPreviousTrack = useCallback(() => {
    const ap = activePlaybackRef.current
    if (!ap) {
      return
    }
    jumpToTrack(Math.max(0, ap.trackIndex - 1))
  }, [jumpToTrack])

  const jumpToNextTrack = useCallback(() => {
    const ap = activePlaybackRef.current
    if (!ap) {
      return
    }
    jumpToTrack(Math.min(ap.session.audioTracks.length - 1, ap.trackIndex + 1))
  }, [jumpToTrack])

  const [skipSeconds] = useSkipSeconds()

  usePlaybackEffects({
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
    skipSeconds,
    onPlaybackFailure: reportPlaybackFailure,
    playAudio,
  })

  const startBook = useCallback(async (item: BookItem, startTime?: number) => {
    pendingTrackLoadRef.current?.()
    const offline = await getOfflineBook(item.id)
    let playbackSession
    if (offline && hasCompleteOfflineTracks(item, offline)) {
      playbackSession = buildOfflineSession(item, offline)
    } else {
      playbackSession = await client.startPlayback(item.id)
    }
    if (playbackSession.audioTracks.length === 0) {
      throw new Error('Audiobookshelf returned no playable audio tracks for this book.')
    }
    const sources = createSourcesForItem(playbackSession, offline)
    const hasSavedPosition = playbackState?.itemId === item.id && playbackState.currentTime > 0
    const initialTime = startTime != null
      ? startTime
      : hasSavedPosition
        ? playbackState.currentTime
        : item.currentTime
    const initialTrackIndex = trackForTime(playbackSession.audioTracks, initialTime)
    const nextPlayback: ActivePlayback = {
      item,
      session: playbackSession,
      sources,
      trackIndex: initialTrackIndex,
      duration: playbackSession.duration,
    }

    playbackTimeRef.current = initialTime
    setPlaybackTime(initialTime)
    setActivePlayback((current) => {
      revokePlaybackSources(current)
      return nextPlayback
    })
    // Per-book speed memory: prefer last-played rate (still in playbackState
    // for the recent book), then a previously-saved rate for this book,
    // then default 1×.
    const restoredRate = playbackState?.itemId === item.id
      ? playbackState.rate
      : loadBookRate(item.id) ?? 1
    setPlaybackRateState(restoredRate)
    setPlaybackState({
      itemId: item.id,
      sessionId: playbackSession.id,
      currentTime: initialTime,
      duration: playbackSession.duration,
      rate: restoredRate,
      updatedAt: Date.now(),
    })
    startTransition(() => navigate('/player'))
  }, [client, createSourcesForItem, navigate, playbackState, setPlaybackState])

  // No auto-resume on mount: saved playback state stays in localStorage
  // so the UI can offer a "Resume" affordance, but we never reopen the
  // session or navigate to /player without explicit user intent.

  function setPlaybackRate(rate: number) {
    setPlaybackRateState(rate)
    if (audioRef.current) {
      audioRef.current.playbackRate = rate
    }
    const ap = activePlaybackRef.current
    if (ap) {
      saveBookRate(ap.item.id, rate)
    }
    setPlaybackState((current) => {
      if (!current) {
        return current
      }
      const next = { ...current, rate, updatedAt: Date.now() }
      savePlaybackState(next)
      return next
    })
  }

  function stopPlayback() {
    pendingTrackLoadRef.current?.()
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.removeAttribute('src')
      audioRef.current.load()
    }
    flushProgress(false)
    setActivePlayback((current) => {
      revokePlaybackSources(current)
      return null
    })
    setIsPlaying(false)
    setPlaybackTime(0)
    setCurrentTrackDuration(0)
    setPlaybackState(null)
    savePlaybackState(null)
  }


  function setIsSeeking(value: boolean) {
    isSeekingRef.current = value
  }

  return {
    activePlayback,
    playbackTime,
    isPlaying,
    playbackRate,
    currentTrackDuration,
    startBook,
    togglePlayback,
    stopPlayback,
    seekTo,
    seekBy,
    setPlaybackRate,
    jumpToTrack,
    jumpToPreviousTrack,
    jumpToNextTrack,
    setIsSeeking,
    audioRef,
  }
}

function sourcesMatch(currentSource: string, nextSource: string) {
  if (currentSource === nextSource) {
    return true
  }

  try {
    return currentSource === new URL(nextSource, window.location.href).href
  } catch {
    return false
  }
}
