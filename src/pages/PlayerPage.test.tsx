import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PlayerPage from './PlayerPage'
import { AppContext, type AppContextValue } from '../contexts/AppContext'
import { ClientContext } from '../contexts/ClientContext'
import { PlayerContext, PlayerTimeContext, type PlayerContextValue } from '../contexts/PlayerContext'
import { ToastContext } from '../contexts/ToastContext'
import type { AudiobookshelfClient } from '../lib/api'
import type { BookItem, PlaybackSession } from '../lib/types'
import type { ActivePlayback } from '../hooks/usePlayback'
import { getOfflineBookSummary } from '../lib/offlineMedia'

vi.mock('../lib/offlineMedia', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/offlineMedia')>(),
  getOfflineBookSummary: vi.fn(),
}))

const audioTracks = [
  { index: 0, title: 'Track 1', duration: 120, startOffset: 0, mimeType: 'audio/mpeg', contentUrl: '/stream/1.mp3' },
  { index: 1, title: 'Track 2', duration: 180, startOffset: 120, mimeType: 'audio/mpeg', contentUrl: '/stream/2.mp3' },
]

const item: BookItem = {
  id: 'audio-1',
  libraryId: 'lib-audio',
  title: 'Beskar Rising',
  author: 'Archivist',
  narrator: 'Din',
  description: 'Audio mission log.',
  coverPath: null,
  duration: 300,
  size: 0,
  genres: [],
  progress: 0.5,
  currentTime: 123,
  isFinished: false,
  chapters: [{ id: 1, title: 'Chapter 1', start: 0, end: 300 }],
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
  coverPath: item.coverPath,
  chapters: item.chapters,
  audioTracks,
}

const activePlayback: ActivePlayback = {
  item,
  session: playbackSession,
  sources: ['https://example.test/1.mp3', 'https://example.test/2.mp3'],
  trackIndex: 0,
  duration: playbackSession.duration,
}

function renderPlayerPage({
  isPlaying = true,
  playbackTime = 123,
  activePlaybackValue = activePlayback,
  appOverrides = {},
}: {
  isPlaying?: boolean
  playbackTime?: number
  activePlaybackValue?: ActivePlayback | null
  appOverrides?: Partial<AppContextValue>
} = {}) {
  const queryClient = new QueryClient()
  const client = {
    getItem: vi.fn(),
    coverUrl: vi.fn().mockReturnValue('/cover.jpg'),
    getBookmarks: vi.fn().mockResolvedValue([]),
    createBookmark: vi.fn().mockResolvedValue(undefined),
    deleteBookmark: vi.fn().mockResolvedValue(undefined),
  } as unknown as AudiobookshelfClient
  const showToast = vi.fn()
  const playerContextValue: PlayerContextValue = {
    activePlayback: activePlaybackValue,
    isPlaying,
    playbackRate: 1,
    togglePlayback: vi.fn().mockResolvedValue(undefined),
    stopPlayback: vi.fn(),
    seekTo: vi.fn(),
    seekBy: vi.fn(),
    setPlaybackRate: vi.fn(),
    jumpToTrack: vi.fn(),
    jumpToPreviousTrack: vi.fn(),
    jumpToNextTrack: vi.fn(),
    setIsSeeking: vi.fn(),
    audioRef: { current: null },
  }
  const appContextValue: AppContextValue = {
    server: null,
    setServer: vi.fn(),
    session: null,
    setSession: vi.fn(),
    isOnline: true,
    offlineBooks: [],
    downloadingItemIds: [],
    refreshBooks: vi.fn().mockResolvedValue(undefined),
    refreshOfflineBooks: vi.fn().mockResolvedValue(undefined),
    playbackState: null,
    startBook: vi.fn().mockResolvedValue(undefined),
    downloadCurrentBook: vi.fn().mockResolvedValue(undefined),
    cancelDownload: vi.fn(),
    removeOfflineBook: vi.fn().mockResolvedValue(undefined),
    removeOfflineTracks: vi.fn().mockResolvedValue(undefined),
    clearCachedBooks: vi.fn().mockResolvedValue(undefined),
    ...appOverrides,
    offlineBooksLoaded: appOverrides.offlineBooksLoaded ?? true,
  }

  render(
    <QueryClientProvider client={queryClient}>
      <ClientContext.Provider value={client}>
        <AppContext.Provider value={appContextValue}>
          <ToastContext.Provider value={{ showToast }}>
            <PlayerContext.Provider value={playerContextValue}>
              <PlayerTimeContext.Provider value={{ playbackTime, currentTrackDuration: 120 }}>
                <MemoryRouter>
                  <PlayerPage />
                </MemoryRouter>
              </PlayerTimeContext.Provider>
            </PlayerContext.Provider>
          </ToastContext.Provider>
        </AppContext.Provider>
      </ClientContext.Provider>
    </QueryClientProvider>,
  )

  return { client, playerContextValue, showToast, appContextValue }
}

describe('PlayerPage offline resume', () => {
  afterEach(cleanup)

  it.each([true, false])('uses local details and checks completeness (%s)', async (complete) => {
    const startBook = vi.fn().mockResolvedValue(undefined)
    vi.mocked(getOfflineBookSummary).mockResolvedValue({
      itemId: item.id, title: item.title, author: item.author, coverPath: null,
      status: 'downloaded', totalBytes: 2, totalTracks: 2, updatedAt: 0,
      tracks: (complete ? audioTracks : audioTracks.slice(1)).map((track) => ({
        trackIndex: track.index, title: track.title, duration: track.duration, mimeType: track.mimeType,
      })),
    })
    const { client } = renderPlayerPage({
      activePlaybackValue: null,
      appOverrides: {
        isOnline: false, startBook,
        playbackState: { itemId: item.id, sessionId: 'saved', currentTime: 123, duration: 300, rate: 1, updatedAt: 0 },
      },
    })
    if (complete) {
      await waitFor(() => expect(startBook).toHaveBeenCalledWith(expect.objectContaining({ id: item.id }), 123))
    } else {
      expect(await screen.findByText('This book is partially downloaded')).toBeInTheDocument()
      expect(screen.getByText('Track 2')).toBeInTheDocument()
      expect(startBook).not.toHaveBeenCalled()
    }
    expect(client.getItem).not.toHaveBeenCalled()
  })
})

describe('PlayerPage sleep timer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    window.localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  })

  it('saves a bookmark when the sleep timer ends', async () => {
    const { client, playerContextValue, showToast } = renderPlayerPage()

    fireEvent.click(screen.getByRole('button', { name: /sleep timer/i }))
    fireEvent.click(screen.getByRole('button', { name: '10m' }))

    await act(async () => {
      vi.advanceTimersByTime(10 * 60 * 1000 + 1000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(client.createBookmark).toHaveBeenCalledWith(item.id, 123, 'Sleep timer at 2:03')
    expect(playerContextValue.togglePlayback).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledWith('Sleep bookmark saved', 'success')
  })

  it('links the playing book title to the book detail page', () => {
    renderPlayerPage()

    expect(screen.getByRole('link', { name: 'Beskar Rising' })).toHaveAttribute('href', '/book/audio-1')
  })

  it('shows the current chapter below the book title without the author', () => {
    renderPlayerPage()

    const currentPart = screen.getByLabelText('Current audiobook part')
    expect(currentPart).toHaveTextContent('Chapter 1')
    expect(screen.queryByText('Archivist')).not.toBeInTheDocument()
  })

  it('uses the current track as the scrubber range for precise seeking', () => {
    const secondTrackPlayback: ActivePlayback = {
      ...activePlayback,
      trackIndex: 1,
    }
    const { playerContextValue } = renderPlayerPage({
      activePlaybackValue: secondTrackPlayback,
      playbackTime: 135,
    })

    const scrubber = screen.getByRole('slider')

    expect(scrubber).toHaveValue('15')
    expect(scrubber).toHaveAttribute('max', '180')
    expect(screen.getByText('0:15')).toBeInTheDocument()

    fireEvent.change(scrubber, { target: { value: '45' } })

    expect(playerContextValue.seekTo).toHaveBeenCalledWith(165)
  })

  it('shows the current audiobook part and exposes chapter skip controls', () => {
    const secondTrackPlayback: ActivePlayback = {
      ...activePlayback,
      trackIndex: 1,
    }
    const { playerContextValue } = renderPlayerPage({
      activePlaybackValue: secondTrackPlayback,
      playbackTime: 135,
    })

    expect(screen.getByText('Chapter 1')).toBeInTheDocument()
    expect(screen.getByText('2/2')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /previous track/i }))
    fireEvent.click(screen.getByRole('button', { name: /next track/i }))

    expect(playerContextValue.jumpToPreviousTrack).toHaveBeenCalledTimes(1)
    expect(playerContextValue.jumpToNextTrack).not.toHaveBeenCalled()
  })

  it('shows chapters from the authoritative playback session', () => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })
    const sessionChapters = audioTracks.map((track) => ({
      id: track.index,
      title: track.title,
      start: track.startOffset,
      end: track.startOffset + track.duration,
    }))
    const sessionChapterPlayback: ActivePlayback = {
      ...activePlayback,
      item: { ...item, chapters: [] },
      session: { ...playbackSession, chapters: sessionChapters },
    }

    renderPlayerPage({ activePlaybackValue: sessionChapterPlayback, playbackTime: 135 })
    fireEvent.click(screen.getByRole('button', { name: 'Chapters' }))

    expect(screen.getByText('Track 1')).toBeInTheDocument()
    expect(screen.getAllByText('Track 2')).toHaveLength(2)
  })
})
