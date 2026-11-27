import { revokeObjectUrls, totalTimeFromTrack as totalTimeFromTrackCore, trackForTime as trackForTimeCore } from '@mgomola/pwa-playback'
import type { AudioTrack, BookItem, OfflineBook, PlaybackSession } from '../../lib/types'

export const PLAYBACK_START_TIMEOUT_MS = 20_000

export interface ActivePlayback {
  item: BookItem
  session: PlaybackSession
  sources: string[]
  readTrack?: (index: number) => Promise<Blob | undefined>
  trackIndex: number
  duration: number
}

export function withPlaybackTrack(playback: ActivePlayback, trackIndex: number, source: string): ActivePlayback {
  return {
    ...playback,
    trackIndex,
    sources: playback.sources.map((previous, index) =>
      index === trackIndex ? source : previous.startsWith('blob:') ? '' : previous),
  }
}

export function trackForTime(tracks: AudioTrack[], currentTime: number) {
  return trackForTimeCore(tracks, currentTime)
}

export function totalTimeFromTrack(activePlayback: ActivePlayback | null, audioTime: number) {
  if (!activePlayback) {
    return 0
  }
  return totalTimeFromTrackCore(activePlayback.session.audioTracks, activePlayback.trackIndex, audioTime)
}

export function enableBackgroundAudio() {
  const audioSession = (navigator as Navigator & {
    audioSession?: { type: string }
  }).audioSession
  if (!audioSession) {
    return
  }
  try {
    audioSession.type = 'playback'
  } catch {
    // The experimental API may reject changes in unsupported contexts.
  }
}

export function playbackFailureMessage(error: unknown, mediaErrorCode?: number) {
  const errorName = error instanceof Error
    ? error.name
    : typeof error === 'object' && error !== null && 'name' in error
      ? String(error.name)
      : ''

  if (errorName === 'NotAllowedError') {
    return 'Your browser blocked audio playback. Tap Play again to start it.'
  }
  if (errorName === 'NotSupportedError' || mediaErrorCode === 4) {
    return "This browser can't play the selected audio format."
  }
  if (mediaErrorCode === 2) {
    return 'The audio could not load from Audiobookshelf. Check the connection and try Play again.'
  }
  if (mediaErrorCode === 3) {
    return 'The browser could not decode this audio file.'
  }
  if (errorName === 'AbortError' || mediaErrorCode === 1) {
    return 'Audio playback was interrupted. Tap Play to try again.'
  }
  return 'Audio could not start. Check the connection to Audiobookshelf and try Play again.'
}

export function hasCompleteOfflineTracks(item: BookItem, offline: OfflineBook) {
  if (offline.tracks.length === 0) {
    return false
  }
  const expectedTracks = offline.totalTracks ?? item.audioTracks.length
  return expectedTracks === 0 || offline.tracks.length >= expectedTracks
}

export function buildOfflineSession(item: BookItem, offline: OfflineBook): PlaybackSession {
  let offset = 0
  return {
    id: `offline-${item.id}`,
    libraryItemId: item.id,
    duration: item.duration,
    displayTitle: item.title,
    displayAuthor: item.author,
    coverPath: item.coverPath,
    chapters: item.chapters,
    audioTracks: offline.tracks.map((t) => {
      const track: AudioTrack = {
        index: t.trackIndex,
        duration: t.duration,
        startOffset: offset,
        contentUrl: '',
        mimeType: t.mimeType,
        title: t.title,
      }
      offset += t.duration
      return track
    }),
  }
}

export function revokePlaybackSources(activePlayback: ActivePlayback | null) {
  if (activePlayback) revokeObjectUrls(activePlayback.sources)
}
