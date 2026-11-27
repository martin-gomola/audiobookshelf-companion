import { QueryClient } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import type { AudiobookshelfClient } from '../../lib/api'
import { enqueueProgress, loadProgressQueue } from '../../lib/appStorage'
import { usePlaybackProgress } from './usePlaybackProgress'

it('keeps newer progress queued until its own request succeeds', async () => {
  window.localStorage.clear()
  let acknowledgeOld!: () => void
  let acknowledgeLatest!: () => void
  const oldRequest = new Promise<void>((resolve) => { acknowledgeOld = resolve })
  const latestRequest = new Promise<void>((resolve) => { acknowledgeLatest = resolve })
  const updateProgress = vi.fn()
    .mockReturnValueOnce(oldRequest)
    .mockReturnValueOnce(latestRequest)
    .mockRejectedValue(new Error('Offline'))
  const { result } = renderHook(() => usePlaybackProgress({
    client: { updateProgress } as unknown as AudiobookshelfClient,
    queryClient: new QueryClient(),
    setPlaybackState: vi.fn(),
    activePlaybackRef: { current: null },
    sessionRef: { current: { token: 'fixture' } },
    playbackStateRef: { current: null },
    playbackTimeRef: { current: 0 },
    playbackRateRef: { current: 1 },
    isSeekingRef: { current: false },
  }))

  enqueueProgress('book', { currentTime: 30 })
  const drain = result.current.drainProgressQueue()
  await vi.waitFor(() => expect(updateProgress).toHaveBeenCalledWith('book', { currentTime: 30 }))
  enqueueProgress('book', { currentTime: 90 })
  enqueueProgress('other', { currentTime: 120 })
  expect(result.current.drainProgressQueue()).toBe(drain)
  acknowledgeOld()

  await vi.waitFor(() => expect(updateProgress).toHaveBeenCalledWith('book', { currentTime: 90 }))
  expect(loadProgressQueue()).toMatchObject([
    { itemId: 'book', payload: { currentTime: 90 } },
    { itemId: 'other', payload: { currentTime: 120 } },
  ])
  acknowledgeLatest()
  await drain
  expect(loadProgressQueue()).toMatchObject([{ itemId: 'other', payload: { currentTime: 120 } }])
  window.localStorage.clear()
})
