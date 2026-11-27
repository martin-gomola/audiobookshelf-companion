import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BookPage } from './BookPage'
import { AppContext, type AppContextValue } from '../contexts/AppContext'
import { ClientContext } from '../contexts/ClientContext'
import { PlayerContext, type PlayerContextValue } from '../contexts/PlayerContext'
import type { AudiobookshelfClient } from '../lib/api'
import type { BookItem, DownloadBookOptions, OfflineBook } from '../lib/types'
import { ToastProvider } from '../components/Toast'

vi.mock('../lib/offlineMedia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/offlineMedia')>()
  return {
    ...actual,
    getOfflineBookSummary: vi.fn().mockResolvedValue(undefined),
  }
})

const ebookOnlyItem: BookItem = {
  id: 'ebook-1',
  libraryId: 'lib-ebooks',
  title: 'The Book of Boba Fett',
  author: 'Archivist',
  narrator: null,
  description: 'A field guide.',
  coverPath: null,
  duration: 0,
  size: 0,
  genres: [],
  progress: 0,
  currentTime: 0,
  isFinished: false,
  chapters: [],
  audioTracks: [],
  ebookFormat: 'epub',
  ebookLocation: null,
  ebookProgress: 0,
}

const audiobookItem: BookItem = {
  id: 'audio-1',
  libraryId: 'lib-audio',
  title: 'Beskar Rising',
  author: 'Archivist',
  narrator: 'Din',
  description: 'Audio mission log.',
  coverPath: null,
  duration: 180,
  size: 0,
  genres: [],
  progress: 0.5,
  currentTime: 70,
  isFinished: false,
  chapters: [],
  audioTracks: [
    { index: 0, title: 'Chapter 1', duration: 60, startOffset: 0, mimeType: 'audio/mpeg', contentUrl: '/stream/ch1.mp3' },
    { index: 1, title: 'Chapter 2', duration: 60, startOffset: 60, mimeType: 'audio/mpeg', contentUrl: '/stream/ch2.mp3' },
    { index: 2, title: 'Chapter 3', duration: 60, startOffset: 120, mimeType: 'audio/mpeg', contentUrl: '/stream/ch3.mp3' },
  ],
  ebookFormat: null,
  ebookLocation: null,
  ebookProgress: 0,
}

const audiobookItemWithChapters: BookItem = {
  ...audiobookItem,
  chapters: [
    { id: 1, title: 'Chapter 1', start: 0, end: 60 },
    { id: 2, title: 'Chapter 2', start: 60, end: 120 },
    { id: 3, title: 'Chapter 3', start: 120, end: 180 },
  ],
}

const audiobookItemWithoutTrackMetadata: BookItem = {
  ...audiobookItem,
  chapters: [
    { id: 1, title: 'Jurassic Park - Michael Crichton 1', start: 0, end: 1 },
    { id: 2, title: 'Jurassic Park - Michael Crichton 2', start: 1, end: 2 },
  ],
  audioTracks: [],
}

function renderBookPage({
  item = ebookOnlyItem,
  appOverrides = {},
}: {
  item?: BookItem
  appOverrides?: Partial<AppContextValue>
} = {}) {
  const queryClient = new QueryClient()
  const client = {
    getItem: vi.fn().mockResolvedValue(item),
    coverUrl: vi.fn().mockReturnValue('/cover.jpg'),
    startPlayback: vi.fn().mockResolvedValue({
      id: 'session-1',
      libraryItemId: item.id,
      duration: item.duration,
      displayTitle: item.title,
      displayAuthor: item.author,
      coverPath: item.coverPath,
      chapters: item.chapters,
      audioTracks: item.audioTracks,
    }),
  } as unknown as AudiobookshelfClient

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

  const playerContextValue: PlayerContextValue = {
    activePlayback: null,
    isPlaying: false,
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

  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ClientContext.Provider value={client}>
          <AppContext.Provider value={appContextValue}>
            <PlayerContext.Provider value={playerContextValue}>
              <MemoryRouter initialEntries={[`/book/${item.id}`]}>
                <Routes>
                  <Route path="/book/:itemId" element={<BookPage />} />
                </Routes>
              </MemoryRouter>
            </PlayerContext.Provider>
          </AppContext.Provider>
        </ClientContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  )

  return { client, appContextValue }
}

describe('BookPage', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('links to download management when there is no space for an ebook', async () => {
    renderBookPage({
      appOverrides: {
        downloadCurrentBook: vi.fn().mockRejectedValue(new DOMException('Quota reached', 'QuotaExceededError')),
      },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Download' }))
    expect(await screen.findByRole('link', { name: 'Manage downloads' })).toHaveAttribute('href', '/downloads')
    expect(screen.getByText(/offline storage is full/i)).toBeInTheDocument()
  })

  it('shows a download action for ebook-only titles', async () => {
    renderBookPage()

    expect(await screen.findByRole('link', { name: 'Read' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /download/i })).toBeInTheDocument()
  })

  it('uses the shared download action for ebook-only titles', async () => {
    const user = userEvent.setup()
    const { appContextValue } = renderBookPage()

    const [downloadButton] = await screen.findAllByRole('button', { name: /download/i })
    await user.click(downloadButton)

    await waitFor(() => {
      expect(appContextValue.downloadCurrentBook).toHaveBeenCalledWith(ebookOnlyItem)
    })
  })

  it('lets listeners choose audiobook chapters for offline download', async () => {
    const user = userEvent.setup()
    const { appContextValue } = renderBookPage({ item: audiobookItem })

    await user.click(await screen.findByRole('button', { name: /download/i }))

    expect(screen.getByText(/select tracks to download/i)).toBeInTheDocument()
    expect(screen.getByText(/0 selected/i)).toBeInTheDocument()

    const confirmButton = screen.getByRole('button', { name: /download selected/i })
    expect(confirmButton).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /chapter 2/i }))
    await user.click(screen.getByRole('button', { name: /chapter 3/i }))

    expect(confirmButton).toBeEnabled()

    await user.click(confirmButton)

    await waitFor(() => {
      expect(appContextValue.downloadCurrentBook).toHaveBeenCalledWith(
        audiobookItem,
        expect.objectContaining({
          selectedTrackIndices: [1, 2],
          onProgress: expect.any(Function),
        }),
      )
    })
  })

  it('shows selected download progress immediately while the download runs', async () => {
    const user = userEvent.setup()
    let finishDownload!: () => void
    const cancelDownload = vi.fn()
    const downloadCurrentBook = vi.fn().mockImplementation((_item: BookItem, options?: DownloadBookOptions) => new Promise<void>((resolve) => {
      options?.onProgress?.({
        completedTracks: 0,
        totalTracks: 3,
        completedBytes: 1024,
        totalBytes: 4096,
        completedTrackIndices: [],
      })
      options?.onProgress?.({
        completedTracks: 0,
        totalTracks: 3,
        completedBytes: 3072,
        totalBytes: 4096,
        completedTrackIndices: [],
      })
      finishDownload = resolve
    }))

    renderBookPage({
      item: audiobookItem,
      appOverrides: {
        downloadCurrentBook,
        cancelDownload,
      },
    })

    await user.click(await screen.findByRole('button', { name: /download/i }))
    await user.click(screen.getByRole('button', { name: /chapter 2/i }))
    await user.click(screen.getByRole('button', { name: /download selected/i }))

    const progress = await screen.findByLabelText(/offline download progress/i)
    expect(progress).toHaveTextContent('0% offline')
    expect(progress).toHaveTextContent('Downloading 0 of 1 tracks')
    expect(progress).toHaveTextContent('3.0 KB of 4.0 KB')
    expect(progress.textContent).toMatch(/\/s/)
    expect(screen.queryByText(/select tracks to download/i)).not.toBeInTheDocument()
    const stopButton = screen.getByRole('button', { name: /stop download/i })
    expect(stopButton).toBeEnabled()
    await user.click(stopButton)
    expect(cancelDownload).toHaveBeenCalledWith(audiobookItem.id)

    finishDownload()
    await waitFor(() => {
      expect(downloadCurrentBook).toHaveBeenCalledWith(
        audiobookItem,
        expect.objectContaining({
          selectedTrackIndices: [1],
          onProgress: expect.any(Function),
        }),
      )
    })
  })

  it('loads downloadable tracks from playback when the item payload only contains chapters', async () => {
    const user = userEvent.setup()
    const { appContextValue, client } = renderBookPage({ item: audiobookItemWithoutTrackMetadata })

    vi.mocked(client.startPlayback).mockResolvedValue({
      id: 'session-2',
      libraryItemId: audiobookItemWithoutTrackMetadata.id,
      duration: audiobookItem.duration,
      displayTitle: audiobookItemWithoutTrackMetadata.title,
      displayAuthor: audiobookItemWithoutTrackMetadata.author,
      coverPath: audiobookItemWithoutTrackMetadata.coverPath,
      chapters: audiobookItemWithoutTrackMetadata.chapters,
      audioTracks: audiobookItem.audioTracks,
    })

    await user.click(await screen.findByRole('button', { name: /download/i }))

    expect(await screen.findByRole('button', { name: /chapter 2/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /chapter 2/i }))
    await user.click(screen.getByRole('button', { name: /download selected/i }))

    await waitFor(() => {
      expect(client.startPlayback).toHaveBeenCalledWith(audiobookItemWithoutTrackMetadata.id)
      expect(appContextValue.downloadCurrentBook).toHaveBeenCalledWith(
        audiobookItemWithoutTrackMetadata,
        expect.objectContaining({
          selectedTrackIndices: [1],
          onProgress: expect.any(Function),
        }),
      )
    })
  })

  it('shows offline download progress and marks downloaded chapters', async () => {
    const partialOfflineBook: OfflineBook = {
      itemId: 'audio-1',
      title: 'Beskar Rising',
      author: 'Archivist',
      coverPath: null,
      status: 'downloaded',
      totalBytes: 6,
      totalTracks: 3,
      updatedAt: Date.now(),
      tracks: [
        {
          trackIndex: 1,
          title: 'Chapter 2',
          duration: 60,
          mimeType: 'audio/mpeg',
          blob: new Blob(['second'], { type: 'audio/mpeg' }),
        },
      ],
    }

    renderBookPage({
      item: audiobookItemWithChapters,
      appOverrides: {
        offlineBooks: [partialOfflineBook],
      },
    })

    expect(await screen.findByLabelText(/offline download progress/i)).toHaveTextContent('33% offline')
    expect(screen.getByLabelText(/offline download progress/i)).toHaveTextContent('1 of 3 chapters saved')
    expect(screen.getByRole('button', { name: /chapter 2.*downloaded/i })).toBeInTheDocument()
  })

  it('renders a downloaded book from local metadata while offline', async () => {
    const offlineBook: OfflineBook = {
      itemId: audiobookItem.id,
      title: audiobookItem.title,
      author: audiobookItem.author,
      coverPath: null,
      status: 'downloaded',
      source: 'download',
      totalBytes: 6,
      totalTracks: 1,
      updatedAt: Date.now(),
      tracks: [{
        trackIndex: 0,
        title: 'Chapter 1',
        duration: 60,
        mimeType: 'audio/mpeg',
        size: 6,
        blob: new Blob(['audio'], { type: 'audio/mpeg' }),
      }],
      ebookBlob: null,
      ebookFormat: null,
    }

    const { client } = renderBookPage({
      item: audiobookItem,
      appOverrides: { offlineBooks: [offlineBook], isOnline: false },
    })

    expect(await screen.findByRole('button', { name: /^play$/i })).toBeEnabled()
    expect(screen.getByText('Beskar Rising')).toBeInTheDocument()
    expect(client.getItem).not.toHaveBeenCalled()
  })

  it('allows retrying a persisted download when no transfer is active', async () => {
    const interruptedBook: OfflineBook = {
      itemId: 'audio-1',
      title: 'Beskar Rising',
      author: 'Archivist',
      coverPath: null,
      status: 'downloading',
      totalBytes: 0,
      totalTracks: 3,
      updatedAt: Date.now(),
      tracks: [],
    }

    renderBookPage({
      item: audiobookItem,
      appOverrides: { offlineBooks: [interruptedBook] },
    })

    expect(await screen.findByRole('button', { name: /retry download/i })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent(/previous download was interrupted/i)
  })

  it('shows a working stop action only while a real transfer is active', async () => {
    const user = userEvent.setup()
    const interruptedBook: OfflineBook = {
      itemId: 'audio-1',
      title: 'Beskar Rising',
      author: 'Archivist',
      coverPath: null,
      status: 'downloading',
      totalBytes: 0,
      totalTracks: 3,
      updatedAt: Date.now(),
      tracks: [],
    }

    const { appContextValue } = renderBookPage({
      item: audiobookItem,
      appOverrides: {
        offlineBooks: [interruptedBook],
        downloadingItemIds: ['audio-1'],
      },
    })

    const stopButton = await screen.findByRole('button', { name: /stop download/i })
    expect(stopButton).toBeEnabled()
    await user.click(stopButton)
    expect(appContextValue.cancelDownload).toHaveBeenCalledWith('audio-1')
  })

  it('removes a downloaded track from the download picker', async () => {
    const user = userEvent.setup()
    const partialOfflineBook: OfflineBook = {
      itemId: 'audio-1',
      title: 'Beskar Rising',
      author: 'Archivist',
      coverPath: null,
      status: 'downloaded',
      totalBytes: 6,
      totalTracks: 3,
      updatedAt: Date.now(),
      tracks: [
        {
          trackIndex: 1,
          title: 'Chapter 2',
          duration: 60,
          mimeType: 'audio/mpeg',
          blob: new Blob(['second'], { type: 'audio/mpeg' }),
        },
      ],
    }
    const removeOfflineTracks = vi.fn().mockResolvedValue(undefined)

    renderBookPage({
      item: audiobookItemWithChapters,
      appOverrides: {
        offlineBooks: [partialOfflineBook],
        removeOfflineTracks,
      },
    })

    await user.click(await screen.findByRole('button', { name: /redownload/i }))
    await user.click(screen.getByRole('button', { name: /remove/i }))

    expect(removeOfflineTracks).toHaveBeenCalledWith('audio-1', [1])
  })
})
