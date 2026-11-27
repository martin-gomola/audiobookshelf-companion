import { z } from 'zod'
import { AudiobookshelfClientBase, AudiobookshelfSessionExpiredError, type AudiobookshelfClientPort } from '@mgomola/pwa-abs-client'

import type {
  AudioTrack,
  Bookmark,
  BookItem,
  Chapter,
  Collection,
  Library,
  PlaybackSession,
  ProgressPayload,
  ServerConfig,
  UserSession,
} from './types'
import { normalizeBaseUrl, resolveServerMode, sumDurations } from './utils'
import { APP_VERSION } from '../utils/version'

const proxyBase = normalizeBaseUrl(import.meta.env.VITE_ABS_PROXY_BASE ?? '')
const dynamicProxyEnabled =
  resolveServerMode('', import.meta.env.VITE_DYNAMIC_PROXY_ENABLED) === 'dynamic-proxy'
const API_REQUEST_TIMEOUT_MS = 15_000

const loginSchema = z.object({
  user: z
    .object({
      id: z.string(),
      username: z.string(),
      token: z.string(),
      type: z.string().optional(),
    })
    .optional(),
  response: z
    .object({
      user: z.object({
        id: z.string(),
        username: z.string(),
        token: z.string(),
        type: z.string().optional(),
      }),
    })
    .optional(),
})

export class SessionExpiredError extends AudiobookshelfSessionExpiredError {
  constructor(message: string) {
    super(message)
    this.name = 'SessionExpiredError'
  }
}

function asRecord(value: unknown) {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {}
}

function chapterFromUnknown(value: unknown, index: number): Chapter {
  const chapter = asRecord(value)
  const start = Number(chapter.start ?? chapter.startTime ?? 0)
  const end = Number(chapter.end ?? chapter.endTime ?? start)

  return {
    id: (chapter.id as string | number | undefined) ?? index,
    title: String(chapter.title ?? `Chapter ${index + 1}`),
    start,
    end,
  }
}

function trackFromUnknown(value: unknown, index: number): AudioTrack {
  const track = asRecord(value)
  const metadata = asRecord(track.metadata)
  const duration = Number(track.duration ?? metadata.duration ?? 0)
  return {
    index,
    duration,
    startOffset: 0,
    contentUrl: String(track.contentUrl ?? track.url ?? ''),
    mimeType: String(track.mimeType ?? metadata.mimeType ?? 'audio/mpeg'),
    title: String(track.title ?? metadata.filename ?? `Track ${index + 1}`),
  }
}

// ABS's /api/items/:id endpoint returns the source files in `media.audioFiles`
// and only populates `media.audioTracks` on /api/items/:id/play. Any consumer
// that needs to know "does this book have audio?" must consider both shapes,
// otherwise resume/play guards reject every freshly fetched item.
function pickAudioSources(media: Record<string, unknown>): unknown[] {
  for (const key of ['audioTracks', 'audioFiles', 'tracks'] as const) {
    const candidate = media[key]
    if (Array.isArray(candidate) && candidate.length > 0) {
      return candidate
    }
  }
  return []
}

function withTrackOffsets(tracks: AudioTrack[]) {
  let offset = 0
  return tracks.map((track) => {
    const next = { ...track, startOffset: offset }
    offset += track.duration
    return next
  })
}

function chaptersForTracks(chapters: Chapter[], tracks: AudioTrack[]) {
  if (tracks.length === 0) {
    return chapters
  }

  const onlyChapter = chapters.length === 1 ? chapters[0] : null
  const firstTrackEnd = tracks[0].startOffset + tracks[0].duration
  const isUnnamedFirstFileMarker = Boolean(
    onlyChapter
      && tracks.length > 1
      && onlyChapter.title.trim() === ''
      && Math.abs(onlyChapter.end - firstTrackEnd) < 2,
  )

  if (chapters.length > 0 && !isUnnamedFirstFileMarker) {
    return chapters
  }

  return tracks.map((track) => ({
    id: track.index,
    title: track.title,
    start: track.startOffset,
    end: track.startOffset + track.duration,
  }))
}

function bookFromUnknown(value: unknown): BookItem {
  const item = asRecord(value)
  const books = Array.isArray(item.books) ? item.books.map(asRecord) : []
  const representativeBook = books[0] ?? null
  const representativeMedia = asRecord(representativeBook?.media)
  const media = Object.keys(asRecord(item.media)).length > 0
    ? asRecord(item.media)
    : representativeMedia
  const metadata = asRecord(media.metadata)
  const progress = asRecord(item.userMediaProgress ?? item.progress ?? item.mediaProgress)
  const chapters = Array.isArray(media.chapters)
    ? media.chapters.map(chapterFromUnknown).sort((a, b) => a.start - b.start)
    : []
  const tracks = withTrackOffsets(pickAudioSources(media).map(trackFromUnknown))
  const ebooks = Array.isArray(media.ebookFiles)
    ? media.ebookFiles.map(asRecord)
    : []

  const representativePath = String(representativeBook?.relPath ?? representativeBook?.path ?? '')
  const pathAuthor = representativePath.split('/').filter(Boolean)[0] ?? ''
  const isSeriesEntity = !('media' in item) && books.length > 0

  return {
    id: String(isSeriesEntity ? representativeBook?.id : item.id ?? representativeBook?.id ?? ''),
    libraryId: String(item.libraryId ?? representativeBook?.libraryId ?? ''),
    title: String(metadata.title ?? item.title ?? item.name ?? 'Untitled'),
    author: String(metadata.author || metadata.authorName || item.author || pathAuthor || 'Unknown author'),
    narrator: String(metadata.narratorName ?? metadata.narrator ?? '') || null,
    description: String(metadata.description ?? ''),
    coverPath: typeof item.coverPath === 'string'
      ? item.coverPath
      : typeof media.coverPath === 'string'
        ? media.coverPath
        : null,
    duration: Number(media.duration ?? sumDurations(tracks.map((track) => track.duration))),
    size: Number(media.size ?? 0),
    genres: Array.isArray(metadata.genres)
      ? metadata.genres.map((genre) => String(genre))
      : [],
    progress: Number(progress.progress ?? progress.ebookProgress ?? 0),
    currentTime: Number(progress.currentTime ?? 0),
    isFinished: Boolean(progress.isFinished),
    chapters: chaptersForTracks(chapters, tracks),
    audioTracks: tracks,
    ebookFormat: String(media.ebookFormat ?? asRecord(media.ebookFile).ebookFormat ?? asRecord(ebooks[0]).ebookFormat ?? '') || null,
    ebookLocation: typeof progress.ebookLocation === 'string' ? String(progress.ebookLocation) : null,
    ebookProgress: Number(progress.ebookProgress ?? 0),
  }
}

function isBrowsableBookEntity(value: unknown) {
  const item = asRecord(value)
  if ('media' in item) {
    return true
  }

  return Array.isArray(item.books) && item.books.length > 0
}

function playbackFromUnknown(value: unknown): PlaybackSession {
  const session = asRecord(value)
  const rawTracks = Array.isArray(session.audioTracks)
    ? session.audioTracks.map(trackFromUnknown)
    : []
  const tracks = withTrackOffsets(rawTracks)
  const chapters = Array.isArray(session.chapters)
    ? session.chapters.map(chapterFromUnknown).sort((a, b) => a.start - b.start)
    : []

  return {
    id: String(session.id ?? ''),
    libraryItemId: String(session.libraryItemId ?? ''),
    duration: Number(session.duration ?? sumDurations(rawTracks.map((track) => track.duration))),
    displayTitle: String(session.displayTitle ?? session.title ?? 'Untitled'),
    displayAuthor: String(session.displayAuthor ?? session.author ?? 'Unknown author'),
    coverPath: typeof session.coverPath === 'string' ? session.coverPath : null,
    chapters: chaptersForTracks(chapters, tracks),
    audioTracks: tracks,
  }
}

export class AudiobookshelfClient extends AudiobookshelfClientBase implements AudiobookshelfClientPort {

  constructor(server: ServerConfig | null, session: UserSession | null) {
    super(server, session, { proxyBase, dynamicProxyEnabled })
  }

  async downloadEbook(itemId: string, signal?: AbortSignal) {
    const response = await fetch(this.ebookUrl(itemId), { signal })
    if (!response.ok) {
      const message = await response.text().catch(() => '')
      throw new Error(message || `Failed downloading ebook (${response.status})`)
    }
    return response.blob()
  }

  private async request<T>(path: string, init: RequestInit = {}, retries = 2, timeoutMs = API_REQUEST_TIMEOUT_MS): Promise<T> {
    if (!this.requestBase()) {
      throw new Error('Server URL is not configured.')
    }

    const headers = new Headers(init.headers)
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json')
    }
    if (this.session?.token) {
      headers.set('Authorization', `Bearer ${this.session.token}`)
    }

    let lastError: Error | null = null
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController()
      let didTimeout = false
      const timeoutId = window.setTimeout(() => {
        didTimeout = true
        controller.abort()
      }, timeoutMs)

      try {
        const response = await fetch(this.absoluteUrl(path), {
          ...init,
          signal: controller.signal,
          headers,
        })

        if (!response.ok) {
          if (response.status === 401) {
            throw new SessionExpiredError('Your Audiobookshelf session is invalid or expired.')
          }
          const raw = await response.text()
          let message = raw
          try {
            const body = JSON.parse(raw)
            if (typeof body?.error === 'string') message = body.error
          } catch { /* not JSON, keep raw text */ }
          const err = new Error(message || `Request failed (${response.status})`)
          if (response.status === 429) throw err
          throw err
        }

        if (response.status === 204) {
          return null as T
        }

        const contentType = response.headers?.get('content-type') ?? ''
        if (contentType.includes('application/json') || typeof response.text !== 'function') {
          return response.json() as Promise<T>
        }

        const text = await response.text()
        if (!text || text.trim() === '' || text.trim().toUpperCase() === 'OK') {
          return null as T
        }

        return text as T
      } catch (error) {
        lastError = didTimeout
          ? new Error(`Audiobookshelf did not respond within ${Math.ceil(timeoutMs / 1000)} seconds.`)
          : error instanceof Error ? error : new Error(String(error))
        if (didTimeout || error instanceof SessionExpiredError || attempt === retries) {
          throw lastError
        }
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)))
      } finally {
        window.clearTimeout(timeoutId)
      }
    }

    throw lastError!
  }

  async login(username: string, password: string) {
    const payload = loginSchema.parse(
      await this.request('/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      }),
    )

    const user = payload.user ?? payload.response?.user
    if (!user) {
      throw new Error('Audiobookshelf login response did not include a user token.')
    }

    return {
      token: user.token,
      user: {
        id: user.id,
        username: user.username,
        type: user.type,
      },
    } satisfies UserSession
  }

  async getMe() {
    const response = asRecord(await this.request('/api/me'))
    return {
      id: String(response.id ?? ''),
      username: String(response.username ?? ''),
      type: String(response.type ?? ''),
    }
  }

  async getLibraries() {
    const response = asRecord(await this.request('/api/libraries'))
    const libraries = Array.isArray(response.libraries) ? response.libraries : []
    return libraries.map((library) => {
      const parsed = asRecord(library)
      return {
        id: String(parsed.id ?? ''),
        name: String(parsed.name ?? 'Library'),
        mediaType: String(parsed.mediaType ?? ''),
        audiobooksOnly: Boolean(asRecord(parsed.settings).audiobooksOnly),
      } satisfies Library
    })
  }

  async getPersonalized(libraryId: string) {
    const response = await this.request<unknown>(`/api/libraries/${libraryId}/personalized`)
    const shelves = Array.isArray(response) ? response : []
    return shelves.map((shelf) => {
      const parsed = asRecord(shelf)
      const entities = Array.isArray(parsed.entities)
        ? parsed.entities.filter(isBrowsableBookEntity).map(bookFromUnknown)
        : []
      return {
        id: String(parsed.id ?? ''),
        label: String(parsed.label ?? 'Shelf'),
        entities,
      }
    }).filter((shelf) => shelf.entities.length > 0)
  }

  async getLibraryItemsPaginated(libraryId: string, page: number, limit = 20) {
    const response = asRecord(
      await this.request(
        `/api/libraries/${libraryId}/items?minified=0&collapseseries=0&sort=media.metadata.title&limit=${limit}&page=${page}`,
      ),
    )
    const results = Array.isArray(response.results) ? response.results : []
    const total = Number(response.total ?? 0)
    return { results: results.map(bookFromUnknown), total }
  }

  async getCollections(libraryId: string) {
    const response = asRecord(
      await this.request(`/api/libraries/${libraryId}/collections?limit=0&minified=1`),
    )
    const results = Array.isArray(response.results) ? response.results : []
    return results.map((entry): Collection => {
      const col = asRecord(entry)
      const books = Array.isArray(col.books) ? col.books : []
      return {
        id: String(col.id ?? ''),
        libraryId: String(col.libraryId ?? ''),
        name: String(col.name ?? ''),
        description: typeof col.description === 'string' ? col.description : null,
        bookIds: books.map((b) => String(asRecord(b).id ?? '')).filter(Boolean),
      }
    })
  }

  async getItem(itemId: string) {
    return bookFromUnknown(
      await this.request(`/api/items/${itemId}?expanded=1&include=progress,authors,series`),
    )
  }

  async startPlayback(itemId: string) {
    return playbackFromUnknown(
      await this.request(`/api/items/${itemId}/play`, {
        method: 'POST',
        body: JSON.stringify({
          deviceInfo: {
            deviceId: 'beskar-pwa',
            clientName: 'Audiobookshelf Companion',
            clientVersion: APP_VERSION,
            manufacturer: 'Web',
            model: navigator.userAgent,
          },
          forceDirectPlay: true,
          supportedMimeTypes: ['audio/mpeg', 'audio/mp4', 'audio/flac', 'audio/ogg'],
          mediaPlayer: 'html5',
        }),
      }, 0),
    )
  }

  async getBookmarks(itemId: string) {
    const response = asRecord(await this.request(`/api/items/${itemId}?expanded=1&include=progress`))
    const media = asRecord(response.media)
    const bookmarks = Array.isArray(media.bookmarks) ? media.bookmarks : []
    return bookmarks.map((bm): Bookmark => {
      const bookmark = asRecord(bm)
      return {
        title: String(bookmark.title ?? ''),
        time: Number(bookmark.time ?? 0),
        createdAt: Number(bookmark.createdAt ?? 0),
      }
    })
  }

  async createBookmark(itemId: string, time: number, title: string) {
    await this.request(`/api/me/item/${itemId}/bookmark`, {
      method: 'POST',
      body: JSON.stringify({ time, title }),
    })
  }

  async deleteBookmark(itemId: string, time: number) {
    await this.request(`/api/me/item/${itemId}/bookmark/${time}`, {
      method: 'DELETE',
    })
  }

  async updateProgress(itemId: string, payload: ProgressPayload) {
    await this.request(`/api/me/progress/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  }

  /**
   * Fetches the current user's listening stats. ABS returns totalTime in
   * seconds, plus per-day and per-day-of-week breakdowns. We coerce
   * everything through Number() since the upstream values are typed as
   * 'unknown' from request().
   */
  async getListeningStats(): Promise<ListeningStats> {
    const response = asRecord(await this.request('/api/me/listening-stats'))
    const days = asRecord(response.days ?? {})
    const dayOfWeek = asRecord(response.dayOfWeek ?? {})
    const items = asRecord(response.items ?? {})

    return {
      totalTime: Number(response.totalTime ?? 0),
      today: Number(response.today ?? 0),
      days: Object.fromEntries(
        Object.entries(days).map(([key, value]) => [key, Number(value ?? 0)]),
      ),
      dayOfWeek: Object.fromEntries(
        Object.entries(dayOfWeek).map(([key, value]) => [key, Number(value ?? 0)]),
      ),
      itemsListened: Object.values(items).map((entry) => {
        const item = asRecord(entry)
        const meta = asRecord(item.mediaMetadata ?? {})
        return {
          id: String(item.id ?? ''),
          title: String(meta.title ?? ''),
          author: String(meta.author ?? ''),
          timeListening: Number(item.timeListening ?? 0),
        }
      }),
    }
  }
}

export interface ListeningStats {
  totalTime: number
  today: number
  days: Record<string, number>
  dayOfWeek: Record<string, number>
  itemsListened: Array<{ id: string; title: string; author: string; timeListening: number }>
}
