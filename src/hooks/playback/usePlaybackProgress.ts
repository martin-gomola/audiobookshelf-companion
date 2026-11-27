import { useCallback, useEffect, useRef } from 'react'
import type { QueryClient } from '@tanstack/react-query'

import { acknowledgeProgress, enqueueProgress, loadProgressQueue, savePlaybackState } from '../../lib/appStorage'
import type { PersistedPlaybackState, ProgressPayload } from '../../lib/types'
import { clamp } from '../../lib/utils'
import type { AudiobookshelfClient } from '../../lib/api'
import type { ActivePlayback } from './shared'

const PROGRESS_DEBOUNCE_MS = 5000

interface UsePlaybackProgressOptions {
  client: AudiobookshelfClient
  queryClient: QueryClient
  setPlaybackState: React.Dispatch<React.SetStateAction<PersistedPlaybackState | null>>
  activePlaybackRef: React.RefObject<ActivePlayback | null>
  sessionRef: React.RefObject<{ token: string } | null>
  playbackStateRef: React.RefObject<PersistedPlaybackState | null>
  playbackTimeRef: React.RefObject<number>
  playbackRateRef: React.RefObject<number>
  isSeekingRef: React.RefObject<boolean>
}

export function usePlaybackProgress({
  client,
  queryClient,
  setPlaybackState,
  activePlaybackRef,
  sessionRef,
  playbackStateRef,
  playbackTimeRef,
  playbackRateRef,
  isSeekingRef,
}: UsePlaybackProgressOptions) {
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const invalidateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastCommitRef = useRef(0)
  const drainingRef = useRef<Promise<void> | null>(null)
  const drainRequestedRef = useRef(false)

  useEffect(() => {
    return () => {
      if (progressTimerRef.current) clearTimeout(progressTimerRef.current)
      if (invalidateTimerRef.current) clearTimeout(invalidateTimerRef.current)
    }
  }, [])

  const drainProgressQueue = useCallback(() => {
    if (!sessionRef.current) return Promise.resolve()
    drainRequestedRef.current = true
    if (drainingRef.current) return drainingRef.current

    const session = sessionRef.current.token
    const drain = async () => {
      while (drainRequestedRef.current && sessionRef.current?.token === session) {
        drainRequestedRef.current = false
        for (const entry of loadProgressQueue()) {
          if (sessionRef.current?.token !== session) return
          const latest = loadProgressQueue().find((queued) => queued.itemId === entry.itemId)
          if (JSON.stringify(latest) !== JSON.stringify(entry)) continue
          const payload = entry.payload as unknown as ProgressPayload
          try {
            await client.updateProgress(entry.itemId, payload)
          } catch {
            continue
          }
          if (!acknowledgeProgress(entry)) continue
          queryClient.setQueryData(['item', entry.itemId], (old: unknown) => {
            if (!old || typeof old !== 'object') return old
            return { ...old, currentTime: payload.currentTime, progress: payload.progress }
          })
          if (payload.isFinished) {
            if (invalidateTimerRef.current) clearTimeout(invalidateTimerRef.current)
            invalidateTimerRef.current = setTimeout(() => {
              invalidateTimerRef.current = null
              void queryClient.invalidateQueries({ queryKey: ['personalized'] })
            }, 600)
          }
        }
      }
    }
    drainingRef.current = Promise.resolve().then(drain).finally(() => {
      drainingRef.current = null
    })
    return drainingRef.current
  }, [client, queryClient, sessionRef])

  const commitProgressNow = useCallback(async (isFinished = false) => {
    const currentPlayback = activePlaybackRef.current
    const currentSession = sessionRef.current
    const currentPlaybackState = playbackStateRef.current
    const currentPlaybackTime = playbackTimeRef.current
    const currentPlaybackRate = playbackRateRef.current

    if (!currentPlayback) {
      return
    }

    lastCommitRef.current = Date.now()

    const payload: ProgressPayload = {
      duration: currentPlayback.duration,
      progress: currentPlayback.duration > 0 ? clamp(currentPlaybackTime / currentPlayback.duration, 0, 1) : 0,
      currentTime: currentPlaybackTime,
      isFinished,
      startedAt: currentPlaybackState?.updatedAt ?? Date.now(),
      finishedAt: isFinished ? Date.now() : null,
    }

    setPlaybackState(() => {
      const next = {
        itemId: currentPlayback.item.id,
        sessionId: currentPlayback.session.id,
        currentTime: payload.currentTime,
        duration: payload.duration,
        rate: currentPlaybackRate,
        updatedAt: Date.now(),
      }
      savePlaybackState(next)
      return next
    })

    // Save early positions locally while keeping short starts out of server history.
    if (!currentSession || (!isFinished && currentPlaybackTime < 10)) return
    enqueueProgress(currentPlayback.item.id, { ...payload })
    await drainProgressQueue()
  }, [
    activePlaybackRef,
    drainProgressQueue,
    playbackRateRef,
    playbackStateRef,
    playbackTimeRef,
    sessionRef,
    setPlaybackState,
  ])

  const scheduleProgressCommit = useCallback(() => {
    if (progressTimerRef.current || isSeekingRef.current) {
      return
    }

    const elapsed = Date.now() - lastCommitRef.current
    const delay = Math.max(0, PROGRESS_DEBOUNCE_MS - elapsed)
    progressTimerRef.current = setTimeout(() => {
      progressTimerRef.current = null
      void commitProgressNow(false)
    }, delay)
  }, [commitProgressNow, isSeekingRef])

  const flushProgress = useCallback((isFinished = false) => {
    if (progressTimerRef.current) {
      clearTimeout(progressTimerRef.current)
      progressTimerRef.current = null
    }
    void commitProgressNow(isFinished)
  }, [commitProgressNow])

  return {
    drainProgressQueue,
    scheduleProgressCommit,
    flushProgress,
  }
}
