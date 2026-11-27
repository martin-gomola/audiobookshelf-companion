import type { PropsWithChildren } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { usePlayback } from './usePlayback'
import type { AudiobookshelfClient } from '../lib/api'
import { getOfflineBookSummary, readOfflineTrack } from '../lib/offlineMedia'
import type { AudioTrack, BookItem, PlaybackSession, PersistedPlaybackState } from '../lib/types'

vi.mock('../lib/offlineMedia', () => ({
  cachePlayedTrack: vi.fn().mockResolvedValue(null),
  getOfflineBookSummary: vi.fn().mockResolvedValue(undefined),
  readOfflineTrack: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../lib/appStorage', () => ({
  savePlaybackState: vi.fn(),
  enqueueProgress: vi.fn(),
  loadProgressQueue: vi.fn().mockReturnValue([]),
  saveProgressQueue: vi.fn(),
  loadBookRate: vi.fn().mockReturnValue(null),
  saveBookRate: vi.fn(),
}))

function buildTrack(index: number, startOffset: number, duration: number): AudioTrack {
  return {
    index,
    startOffset,
    duration,
    title: `Track ${index + 1}`,
    contentUrl: `/track-${index + 1}.mp3`,
    mimeType: 'audio/mpeg',
  }
}

const audioTracks = [
  buildTrack(0, 0, 120),
  buildTrack(1, 120, 180),
]

const item: BookItem = {
  id: 'book-1',
  libraryId: 'library-1',
  title: 'Test Book',
  author: 'Test Author',
  narrator: null,
  description: '',
  coverPath: null,
  duration: 300,
  size: 0,
  genres: [],
  progress: 0,
  currentTime: 0,
  isFinished: false,
  chapters: [],
  audioTracks,
  ebookFormat: null,
  ebookLocation: null,
  ebookProgress: 0,
}

const playbackSession: PlaybackSession = {
  id: 'session-1',
  libraryItemId: item.id,
  duration: item.duration,
  displayTitle: item.title,
  displayAuthor: item.author,
  coverPath: null,
  chapters: [],
  audioTracks,
}

function wrapper({ children }: PropsWithChildren) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        {children}
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe('usePlayback', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(getOfflineBookSummary).mockResolvedValue(undefined)
  })

  it('seeks within the current track without reloading the audio source', async () => {
    const client = {
      startPlayback: vi.fn().mockResolvedValue(playbackSession),
      streamUrl: vi.fn((path: string) => `https://example.test${path}`),
      getItem: vi.fn(),
    } as unknown as AudiobookshelfClient
    const setPlaybackState = vi.fn()
    const audio = document.createElement('audio')
    const play = vi.fn().mockResolvedValue(undefined)
    let src = ''
    let currentTime = 0
    let srcAssignments = 0

    Object.defineProperty(audio, 'src', {
      configurable: true,
      get: () => src,
      set: (value: string) => {
        src = value
        srcAssignments += 1
      },
    })
    Object.defineProperty(audio, 'currentTime', {
      configurable: true,
      get: () => currentTime,
      set: (value: number) => { currentTime = value },
    })
    Object.defineProperty(audio, 'paused', {
      configurable: true,
      get: () => false,
    })
    Object.defineProperty(audio, 'play', {
      configurable: true,
      value: play,
    })

    const { result } = renderHook(() => usePlayback(
      client,
      { token: 'fixture-session' },
      null,
      setPlaybackState as React.Dispatch<React.SetStateAction<PersistedPlaybackState | null>>,
    ), { wrapper })

    result.current.audioRef.current = audio

    await act(async () => {
      await result.current.startBook(item, 0)
    })

    await waitFor(() => {
      expect(src).toBe('https://example.test/track-1.mp3')
    })
    const assignmentsAfterStart = srcAssignments

    act(() => {
      result.current.seekTo(30)
    })

    expect(srcAssignments).toBe(assignmentsAfterStart)
    expect(audio.currentTime).toBe(30)
    expect(play).toHaveBeenCalledTimes(1)

    currentTime = 24
    act(() => {
      result.current.seekBy(30)
    })

    expect(currentTime).toBe(54)
  })

  it('defers currentTime and play until loadeddata when seeking across tracks', async () => {
    const client = {
      startPlayback: vi.fn().mockResolvedValue(playbackSession),
      streamUrl: vi.fn((path: string) => `https://example.test${path}`),
      getItem: vi.fn(),
    } as unknown as AudiobookshelfClient
    const setPlaybackState = vi.fn()
    const audio = document.createElement('audio')
    const play = vi.fn().mockResolvedValue(undefined)
    const load = vi.fn()
    let src = ''
    let currentTime = 0

    Object.defineProperty(audio, 'src', {
      configurable: true,
      get: () => src,
      set: (value: string) => { src = value },
    })
    Object.defineProperty(audio, 'currentTime', {
      configurable: true,
      get: () => currentTime,
      set: (value: number) => { currentTime = value },
    })
    Object.defineProperty(audio, 'paused', {
      configurable: true,
      get: () => false,
    })
    Object.defineProperty(audio, 'play', {
      configurable: true,
      value: play,
    })
    Object.defineProperty(audio, 'load', {
      configurable: true,
      value: load,
    })

    const { result } = renderHook(() => usePlayback(
      client,
      { token: 'fixture-session' },
      null,
      setPlaybackState as React.Dispatch<React.SetStateAction<PersistedPlaybackState | null>>,
    ), { wrapper })

    result.current.audioRef.current = audio

    await act(async () => {
      await result.current.startBook(item, 0)
    })

    await waitFor(() => {
      expect(src).toBe('https://example.test/track-1.mp3')
    })

    // Seek from track 0 (0-120s) into track 1 (120-300s) at absolute time 150s.
    // The new track's startOffset is 120, so within-track time should be 30.
    play.mockClear()
    act(() => {
      result.current.seekTo(150)
    })

    // Source should be swapped to the new track and load() called, but
    // currentTime must wait until media data is available so the seek isn't
    // dropped on a still-loading element or performed inside WebKit's
    // loadedmetadata handler (which can disable later seeks in iOS PWAs).
    expect(src).toBe('https://example.test/track-2.mp3')
    expect(load).toHaveBeenCalled()
    expect(currentTime).toBe(0)

    // Once media data loads, currentTime is set to within-track time and play resumes.
    act(() => {
      audio.dispatchEvent(new Event('loadeddata'))
    })

    expect(currentTime).toBe(30)
    expect(play).toHaveBeenCalled()
  })

  it('loads only the current and next offline track and releases the previous source', async () => {
    const thirdTrack = buildTrack(2, item.duration, 60)
    const allTracks = [...audioTracks, thirdTrack]
    const offlineBook: NonNullable<Awaited<ReturnType<typeof getOfflineBookSummary>>> = {
      itemId: item.id,
      title: item.title,
      author: item.author,
      coverPath: null,
      status: 'downloaded',
      totalBytes: 2,
      totalTracks: 3,
      updatedAt: Date.now(),
      ebookBlob: null,
      tracks: allTracks.map((track) => ({
        trackIndex: track.index,
        title: track.title,
        duration: track.duration,
        mimeType: track.mimeType,
      })),
    }
    vi.mocked(getOfflineBookSummary).mockResolvedValue(offlineBook)
    vi.mocked(readOfflineTrack).mockImplementation(async (_, index) => new Blob([String(index)]))

    const createObjectURL = vi.fn()
      .mockReturnValueOnce('blob:track-1')
      .mockReturnValueOnce('blob:track-2')
      .mockReturnValueOnce('blob:track-3')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })

    const client = {
      startPlayback: vi.fn().mockResolvedValue(playbackSession),
      streamUrl: vi.fn((path: string) => `https://example.test${path}`),
      getItem: vi.fn(),
    } as unknown as AudiobookshelfClient
    const setPlaybackState = vi.fn()
    const audio = document.createElement('audio')
    const play = vi.fn().mockResolvedValue(undefined)
    let src = ''

    Object.defineProperty(audio, 'src', {
      configurable: true,
      get: () => src,
      set: (value: string) => { src = value },
    })
    Object.defineProperty(audio, 'play', {
      configurable: true,
      value: play,
    })
    vi.spyOn(window.HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)

    const { result } = renderHook(() => usePlayback(
      client,
      { token: 'fixture-session' },
      null,
      setPlaybackState as React.Dispatch<React.SetStateAction<PersistedPlaybackState | null>>,
    ), { wrapper })

    result.current.audioRef.current = audio

    await act(async () => {
      await result.current.startBook({ ...item, audioTracks: allTracks, duration: item.duration + 60 }, 0)
    })

    await waitFor(() => {
      expect(src).toBe('blob:track-1')
      expect(createObjectURL).toHaveBeenCalledTimes(2)
      expect(readOfflineTrack).not.toHaveBeenCalledWith(item.id, 2)
    })

    play.mockClear()
    act(() => {
      audio.dispatchEvent(new Event('ended'))
    })

    await waitFor(() => {
      expect(src).toBe('blob:track-2')
    })
    expect(play).toHaveBeenCalledTimes(1)

    await waitFor(() => {
      expect(result.current.activePlayback?.trackIndex).toBe(1)
      expect(readOfflineTrack).toHaveBeenCalledWith(item.id, 2)
    })

    act(() => {
      audio.dispatchEvent(new Event('loadedmetadata'))
    })

    expect(play).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:track-1')
    expect(client.startPlayback).not.toHaveBeenCalled()
  })
})
