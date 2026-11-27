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
import { getOfflineBookSummary, readOfflineTrack } from '../lib/offlineMedia'
import { loadBookRate, saveBookRate, savePlaybackState } from '../lib/appStorage'
import type { BookItem, PersistedPlaybackState } from '../lib/types'
import { clamp } from '../lib/utils'
import { buildOfflineSession, enableBackgroundAudio, hasCompleteOfflineTracks, playbackFailureMessage, PLAYBACK_START_TIMEOUT_MS, totalTimeFromTrack, trackForTime, withPlaybackTrack, type ActivePlayback } from './playback/shared'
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
  const startRequestRef = useRef(0)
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

  useEffect(() => () => {
    startRequestRef.current += 1
    pendingTrackLoadRef.current?.()
  }, [])

  useEffect(() => {
    activePlaybackRef.current = activePlayback
    sessionRef.current = session
    playbackStateRef.current = playbackState
    playbackTimeRef.current = playbackTime
    playbackRateRef.current = playbackRate
  }, [activePlayback, playbackRate, playbackState, playbackTime, session])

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
  }, [playAudio])

  const moveToTrack = useCallback((nextTrackIndex: number, nextTime: number, forcePlay = false) => {
    const ap = activePlaybackRef.current
    const audio = audioRef.current
    const track = ap?.session.audioTracks[nextTrackIndex]
    if (!ap || !audio || !track) return

    pendingTrackLoadRef.current?.()
    const shouldPlay = forcePlay || !audio.paused
    const updateTime = () => {
      const time = track.startOffset + nextTime
      playbackTimeRef.current = time
      setPlaybackTime(time)
      audio.currentTime = nextTime
    }
    const resume = () => {
      if (shouldPlay) {
        enableBackgroundAudio()
        void playAudio(audio)
      }
    }
    let temporarySource: string | undefined
    let onLoaded: (() => void) | undefined
    const cancel = () => {
      if (onLoaded) audio.removeEventListener('loadeddata', onLoaded)
      audio.removeEventListener('error', cancel)
      if (temporarySource) URL.revokeObjectURL(temporarySource)
      if (pendingTrackLoadRef.current === cancel) pendingTrackLoadRef.current = null
    }
    const switchSource = (source: string) => {
      if (!source) {
        cancel()
        notifyPlaybackFailure?.('This audio track is unavailable on this device.')
        return
      }
      const applyPosition = () => {
        temporarySource = undefined
        cancel()
        updateTime()
        if (nextTrackIndex !== ap.trackIndex) {
          setActivePlayback(withPlaybackTrack(ap, nextTrackIndex, source))
        }
        resume()
      }
      if (sourcesMatch(audio.src, source)) return applyPosition()
      // Assigning currentTime inside loadedmetadata can break subsequent seeks in WebKit.
      onLoaded = applyPosition
      audio.addEventListener('loadeddata', onLoaded, { once: true })
      audio.addEventListener('error', cancel, { once: true })
      audio.src = source
      audio.load()
    }

    pendingTrackLoadRef.current = cancel
    const existing = ap.sources[nextTrackIndex]
    if (nextTrackIndex === ap.trackIndex && existing && sourcesMatch(audio.src, existing)) {
      cancel()
      updateTime()
      if (forcePlay) resume()
      return
    }
    const fallback = existing || (track.contentUrl ? client.streamUrl(track.contentUrl) : '')
    if (!ap.readTrack) return switchSource(fallback)
    void ap.readTrack(nextTrackIndex).catch(() => undefined).then((blob) => {
      if (pendingTrackLoadRef.current !== cancel) return
      temporarySource = blob ? URL.createObjectURL(blob) : undefined
      switchSource(temporarySource ?? fallback)
    })
  }, [client, notifyPlaybackFailure, playAudio])

  const seekTo = useCallback((seconds: number) => {
    const ap = activePlaybackRef.current
    if (!ap) return
    const clamped = clamp(seconds, 0, ap.duration)
    const index = trackForTime(ap.session.audioTracks, clamped)
    const track = ap.session.audioTracks[index]
    if (track) moveToTrack(index, clamped - track.startOffset)
  }, [moveToTrack])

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
    moveToTrack(index, 0, true)
  }, [moveToTrack])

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
    const request = ++startRequestRef.current
    pendingTrackLoadRef.current?.()
    const offline = await getOfflineBookSummary(item.id)
    let playbackSession
    if (offline && hasCompleteOfflineTracks(item, offline)) {
      playbackSession = buildOfflineSession(item, offline)
    } else {
      playbackSession = await client.startPlayback(item.id)
    }
    if (playbackSession.audioTracks.length === 0) {
      throw new Error('Audiobookshelf returned no playable audio tracks for this book.')
    }
    const hasSavedPosition = playbackState?.itemId === item.id && playbackState.currentTime > 0
    const initialTime = clamp(startTime != null
      ? startTime
      : hasSavedPosition
        ? playbackState.currentTime
        : item.currentTime, 0, playbackSession.duration)
    const initialTrackIndex = trackForTime(playbackSession.audioTracks, initialTime)
    const tracks = playbackSession.audioTracks
    const downloaded = new Set(offline?.tracks.map((track) => track.trackIndex))
    const readTrack = downloaded.size
      ? (index: number) => downloaded.has(tracks[index]?.index)
        ? readOfflineTrack(item.id, tracks[index].index)
        : Promise.resolve(undefined)
      : undefined
    const blob = await readTrack?.(initialTrackIndex).catch(() => undefined)
    if (request !== startRequestRef.current) return
    const sources = tracks.map((track) => track.contentUrl ? client.streamUrl(track.contentUrl) : '')
    if (blob) sources[initialTrackIndex] = URL.createObjectURL(blob)
    if (!sources[initialTrackIndex]) throw new Error('The saved audio track is unavailable on this device.')
    const nextPlayback: ActivePlayback = {
      item,
      session: playbackSession,
      sources,
      readTrack,
      trackIndex: initialTrackIndex,
      duration: playbackSession.duration,
    }

    playbackTimeRef.current = initialTime
    setPlaybackTime(initialTime)
    setActivePlayback(nextPlayback)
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
  }, [client, navigate, playbackState, setPlaybackState])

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
    startRequestRef.current += 1
    pendingTrackLoadRef.current?.()
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.removeAttribute('src')
      audioRef.current.load()
    }
    flushProgress(false)
    setActivePlayback(null)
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
