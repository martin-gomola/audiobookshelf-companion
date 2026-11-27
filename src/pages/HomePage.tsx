import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'

import { useAppContext } from '../contexts/AppContext'
import { useClient } from '../contexts/ClientContext'
import { usePrimaryLibrary } from '../hooks/useLibraries'
import { BookCard } from '../components/BookCard'
import type { BookItem } from '../lib/types'
import { formatDuration } from '../lib/utils'

/**
 * Loading state placeholder that mimics the final shelf shape. Showing two
 * skeleton rows (instead of "Loading…" text) means the layout doesn't shift
 * on first paint and the user can already see *where* content will land.
 * Repeats are static so the shimmer comes from CSS animation, not React.
 */
function ShelfSkeleton() {
  return (
    <>
      {[0, 1].map((row) => (
        <section key={row} className="shelf-block" aria-busy="true">
          <div className="section-heading">
            <div className="skeleton skeleton-heading" />
          </div>
          <div className="cover-row">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="skeleton-card">
                <div className="skeleton skeleton-cover" />
                <div className="skeleton skeleton-line skeleton-line-title" />
                <div className="skeleton skeleton-line skeleton-line-author" />
              </div>
            ))}
          </div>
        </section>
      ))}
    </>
  )
}

function ShelfSection({ shelves }: { shelves: { id: string; label: string; entities: BookItem[] }[] }) {
  return (
    <>
      {shelves.map((shelf) => {
        // Cap matches the .cover-row .slice(0, 12) below — shows "12+" when
        // truncated so the user knows there's more than what's visible.
        const total = shelf.entities.length
        const display = total > 12 ? '12+' : String(total)
        return (
          <section key={shelf.id} className="shelf-block">
            <div className="section-heading">
              <h3>{shelf.label}</h3>
              {total > 0 ? <span className="shelf-count">{display}</span> : null}
            </div>
            <div className="cover-row">
              {shelf.entities.slice(0, 12).map((item) => (
                <BookCard key={item.id} item={item} eager />
              ))}
            </div>
          </section>
        )
      })}
    </>
  )
}

export function HomePage() {
  const { librariesQuery, primary } = usePrimaryLibrary()
  const client = useClient()
  const { playbackState, offlineBooks, isOnline, session } = useAppContext()
  const resumeItemId = playbackState?.itemId ?? null
  const personalizedQuery = useQuery({
    queryKey: ['personalized', primary?.id],
    queryFn: () => client.getPersonalized(primary!.id),
    enabled: Boolean(primary?.id),
    staleTime: 2 * 60 * 1000,
  })
  const resumeItemQuery = useQuery({
    queryKey: ['item', resumeItemId],
    queryFn: () => client.getItem(resumeItemId as string),
    enabled: Boolean(resumeItemId) && client.hasSession(),
    staleTime: 5 * 60 * 1000,
    retry: 1,
  })

  const resumeItem = resumeItemQuery.data
  const resumeDuration = resumeItem?.duration || playbackState?.duration || 0
  const resumeTime = playbackState?.currentTime ?? 0
  const resumeProgress = resumeDuration > 0 ? Math.min(100, Math.round((resumeTime / resumeDuration) * 100)) : 0
  const resumeRemaining = Math.max(resumeDuration - resumeTime, 0)
  const loadError = librariesQuery.error ?? personalizedQuery.error
  const isPending = librariesQuery.isPending || personalizedQuery.isPending && !personalizedQuery.isError
  const offlineOnly = offlineBooks.length > 0 && (!isOnline || !session)

  return (
    <main className="screen home-screen">
      <section className="home-header">
        <div className="home-header-copy">
          <div className="brand-lockup brand-lockup-compact home-brand">
            <img className="brand-mark brand-mark-small" src="/icon-192.png" alt="" aria-hidden="true" />
            <div>
              <p className="eyebrow">Audiobookshelf Companion</p>
              <h1>Discovery</h1>
            </div>
          </div>
        </div>
      </section>

      {playbackState ? (
        <section className="resume-banner card" aria-label="Continue listening">
          <div className="resume-cover">
            {resumeItem?.coverPath ? (
              <>
                <img className="cover-img-bg" src={client.coverUrl(resumeItem.id)} alt="" aria-hidden="true" />
                <img className="cover-img cover-img-loaded" src={client.coverUrl(resumeItem.id)} alt="" />
              </>
            ) : null}
          </div>
          <div className="resume-copy">
            <p className="eyebrow">Continue listening</p>
            <h2>{resumeItem?.title ?? 'Last session'}</h2>
            <p className="resume-author">{resumeItem?.author ?? `${formatDuration(resumeTime)} logged`}</p>
            <div className="resume-progress" aria-label={`${resumeProgress}% complete`}>
              <div className="resume-progress-fill" style={{ width: `${resumeProgress}%` }} />
            </div>
            <p className="muted resume-meta">
              {formatDuration(resumeTime)} listened
              {resumeRemaining > 0 ? ` · ${formatDuration(resumeRemaining)} left` : ''}
            </p>
          </div>
          <Link className="primary-button resume-action" to="/player">Resume</Link>
        </section>
      ) : null}

      {offlineOnly || loadError && offlineBooks.length > 0 ? (
        <section className="card">
          <h2>Offline library</h2>
          <p className="muted">
            The Audiobookshelf server is unavailable. Your downloaded books are still ready on this device.
          </p>
          <Link className="primary-button" to="/downloads">Open downloads</Link>
        </section>
      ) : isPending ? (
        <ShelfSkeleton />
      ) : loadError ? (
        <section className="card">
          <h2>Request failed</h2>
          <p className="muted">{loadError.message}</p>
        </section>
      ) : personalizedQuery.data?.length ? (
        <ShelfSection shelves={personalizedQuery.data} />
      ) : (
        <section className="card"><p className="muted">No books found. Add some to your Audiobookshelf library.</p></section>
      )}
    </main>
  )
}
