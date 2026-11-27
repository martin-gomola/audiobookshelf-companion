import { useCallback, useEffect, useMemo, useRef, useState, useDeferredValue } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useInfiniteQuery } from '@tanstack/react-query'

import { useAppContext } from '../contexts/AppContext'
import { useClient } from '../contexts/ClientContext'
import { useCollections } from '../hooks/useCollections'
import { usePrimaryLibrary } from '../hooks/useLibraries'
import { BookCard } from '../components/BookCard'
import { orderItemsByIds } from '../lib/libraryOrdering'

function IconGrid() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" />
      <rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
    </svg>
  )
}

function IconList() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" />
    </svg>
  )
}

function IconDownload() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  )
}

const PAGE_SIZE = 40

export function LibraryPage() {
  const { libraryId } = useParams() as { libraryId: string }
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const client = useClient()
  const { offlineBooks } = useAppContext()
  const { librariesQuery } = usePrimaryLibrary()
  const collectionsQuery = useCollections(libraryId)
  const [search, setSearch] = useState('')
  const activeCollection = searchParams.get('collection')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const offlineOnly = searchParams.get('offline') === '1'
  const deferredSearch = useDeferredValue(search)
  const searchRef = useRef<HTMLInputElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)

  const selectCollection = useCallback((id: string | null) => {
    setSearchParams((prev) => {
      if (id) {
        prev.set('collection', id)
      } else {
        prev.delete('collection')
      }
      return prev
    }, { replace: true })
  }, [setSearchParams])

  const toggleOfflineOnly = useCallback(() => {
    setSearchParams((params) => {
      if (offlineOnly) {
        params.delete('offline')
      } else {
        params.set('offline', '1')
      }
      return params
    }, { replace: true })
  }, [offlineOnly, setSearchParams])

  const query = useInfiniteQuery({
    queryKey: ['library-paginated', libraryId],
    queryFn: ({ pageParam }) => client.getLibraryItemsPaginated(libraryId, pageParam, PAGE_SIZE),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, page) => sum + page.results.length, 0)
      return loaded < lastPage.total ? allPages.length : undefined
    },
    staleTime: 5 * 60 * 1000,
  })

  const allItems = useMemo(
    () => query.data?.pages.flatMap((page) => page.results) ?? [],
    [query.data],
  )

  const collectionBookIds = useMemo(() => {
    if (!activeCollection) return null
    const col = collectionsQuery.data?.find((c) => c.id === activeCollection)
    return col?.bookIds ?? null
  }, [activeCollection, collectionsQuery.data])
  const collectionBookIdSet = useMemo(
    () => collectionBookIds ? new Set(collectionBookIds) : null,
    [collectionBookIds],
  )

  const offlineBookIds = useMemo(
    () => new Set(offlineBooks.filter((b) => b.status === 'downloaded').map((b) => b.itemId)),
    [offlineBooks],
  )

  const filtered = useMemo(() => {
    let items = allItems
    if (collectionBookIdSet) {
      items = items.filter((item) => collectionBookIdSet.has(item.id))
      items = orderItemsByIds(items, collectionBookIds ?? [])
    }
    if (offlineOnly) {
      items = items.filter((item) => offlineBookIds.has(item.id))
    }
    const needle = deferredSearch.trim().toLowerCase()
    if (needle) {
      items = items.filter((item) =>
        `${item.title} ${item.author}`.toLowerCase().includes(needle),
      )
    }
    return items
  }, [allItems, collectionBookIdSet, collectionBookIds, offlineOnly, offlineBookIds, deferredSearch])

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query

  const fetchMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) {
      void fetchNextPage()
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) fetchMore() },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [fetchMore, query.error])

  const libraries = librariesQuery.data ?? []
  const currentLibrary = libraries.find((library) => library.id === libraryId)
  const libraryName = currentLibrary?.name ?? 'Library'
  const totalAvailable = query.data?.pages[0]?.total ?? 0
  let resultsNote = ''
  if (query.hasNextPage) {
    if (query.isFetchingNextPage || filtered.length === 0) resultsNote = 'Loading more books…'
  } else if (filtered.length) {
    resultsNote = `${filtered.length} of ${totalAvailable} books`
  } else if (deferredSearch.trim()) {
    resultsNote = 'No matches. Try a different title or author, or clear your search.'
  } else if (offlineOnly) {
    resultsNote = 'No downloaded books in this view. Turn off the download filter to browse all books.'
  } else {
    resultsNote = activeCollection ? 'No books in this collection.' : 'This library is empty.'
  }

  return (
    <main className="screen library-screen">
      <header className="screen-header library-header">
        {libraries.length > 1 ? (
          <div className="library-title-select">
            <h1>{libraryName}</h1>
            <select
              aria-label="Select library"
              value={currentLibrary?.id ?? ''}
              onChange={(event) => navigate(`/library/${event.target.value}${offlineOnly ? '?offline=1' : ''}`)}
            >
              {!currentLibrary && <option value="" disabled>Library</option>}
              {libraries.map((library) => <option key={library.id} value={library.id}>{library.name}</option>)}
            </select>
            <svg className="select-indicator" viewBox="0 0 16 16" aria-hidden="true">
              <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
        ) : <h1>{libraryName}</h1>}
        <div className="library-toolbar-actions">
          <button
            type="button"
            className="view-toggle-btn offline-filter-btn"
            onClick={toggleOfflineOnly}
            aria-pressed={offlineOnly}
            aria-label="Show only downloaded books"
            title={offlineOnly ? 'Showing downloaded only' : 'Show downloaded only'}
          >
            <IconDownload />
            {offlineBookIds.size > 0 ? (
              <span className="offline-filter-count" aria-hidden="true">{offlineBookIds.size}</span>
            ) : null}
          </button>
          <div className="view-toggle" role="group" aria-label="Library layout">
            <button
              type="button"
              className="view-toggle-btn"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              aria-pressed={viewMode === 'grid'}
            >
              <IconGrid />
            </button>
            <button
              type="button"
              className="view-toggle-btn"
              onClick={() => setViewMode('list')}
              aria-label="List view"
              aria-pressed={viewMode === 'list'}
            >
              <IconList />
            </button>
          </div>
        </div>
      </header>

      <div className="library-search-control">
        <label htmlFor="library-search">Search<span className="sr-only"> library</span></label>
        <input
          id="library-search"
          ref={searchRef}
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Title or author"
        />
        {search && (
          <button type="button" className="library-search-clear" aria-label="Clear search" onClick={() => {
            setSearch('')
            searchRef.current?.focus()
          }}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        )}
      </div>

      {(collectionsQuery.data?.length ?? 0) > 0 ? (
        <div className="library-pills" role="group" aria-label="Collections">
          <button
            type="button"
            className="pill-link"
            aria-pressed={!activeCollection}
            onClick={() => selectCollection(null)}
          >
            All
          </button>
          {collectionsQuery.data!.map((col) => (
            <button
              key={col.id}
              type="button"
              className="pill-link"
              aria-pressed={activeCollection === col.id}
              onClick={() => selectCollection(col.id)}
            >
              {col.name}
            </button>
          ))}
        </div>
      ) : null}

      {query.isPending ? (
        <p className="muted library-results-note" role="status">Loading books…</p>
      ) : query.error ? (
        <section className="card">
          <h2>Couldn’t load books</h2>
          <p className="muted">{(query.error as Error).message}</p>
          <button className="primary-button" type="button" onClick={() => void query.refetch()} disabled={query.isFetching}>Retry</button>
        </section>
      ) : (
        <>
          {filtered.length > 0 && (
            <div className={viewMode === 'grid' ? 'book-grid' : 'book-list'}>
              {filtered.map((item) => viewMode === 'grid'
                ? <BookCard key={item.id} item={item} />
                : <BookListItem key={item.id} item={item} isOffline={offlineBookIds.has(item.id)} />)}
            </div>
          )}
          <p className="muted library-results-note" role="status">{resultsNote}</p>
          {query.hasNextPage && <div ref={sentinelRef} className="library-pagination-sentinel" />}
        </>
      )}
    </main>
  )
}

function IconCheck() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function BookListItem({ item, isOffline }: { item: { id: string; title: string; author: string; coverPath: string | null }; isOffline?: boolean }) {
  const client = useClient()
  const coverUrl = item.coverPath ? client.coverUrl(item.id) : null

  return (
    <Link className="book-list-item" to={`/book/${item.id}`}>
      <div className="book-list-cover">
        {coverUrl ? <img src={coverUrl} alt="" loading="lazy" /> : null}
      </div>
      <div className="book-list-info">
        <strong>{item.title}</strong>
        <span>{item.author}</span>
      </div>
      {isOffline ? <span className="book-list-check"><IconCheck /></span> : null}
    </Link>
  )
}
