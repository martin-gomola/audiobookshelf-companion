import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PdfViewer, configurePdfWorker } from '@mgomola/shelf-pdf-reader'
import '@mgomola/shelf-pdf-reader/styles.css'
// `?url` returns a fingerprinted /assets/ URL Vite emits at build time, so
// the pdf.js worker is cache-busted on every deploy alongside the main JS
// bundle. Importing here (the lazy ReaderPage chunk) instead of in main.tsx
// keeps ~700 kB of pdf.js out of the initial app bundle.
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import { useAppContext } from '../contexts/AppContext'
import { useClient } from '../contexts/ClientContext'
import { bookItemFromOffline, getOfflineBookSummary, readOfflineEbook } from '../lib/offlineMedia'
import { getReaderThemePreference, setReaderThemePreference, type ReaderTheme } from '../lib/preferences'
import type { BookItem } from '../lib/types'
import { formatProgress } from '../lib/utils'

// Module-level so it runs exactly once when the reader chunk first loads,
// not once per render. configurePdfWorker is idempotent at the pdf.js level
// but there's no point re-setting it.
configurePdfWorker(pdfWorkerUrl)

const THEMES: Record<ReaderTheme, { bg: string; fg: string; label: string }> = {
  light: { bg: '#ffffff', fg: '#1a1a1a', label: 'Light' },
  sepia: { bg: '#f5efe4', fg: '#1f1a15', label: 'Sepia' },
  dark:  { bg: '#191919', fg: '#dad6ce', label: 'Night' },
}

const FONT_SIZES = [14, 16, 18, 20, 22, 24]
const DEFAULT_FONT_SIZE = 18

function ReaderPage() {
  const { itemId } = useParams() as { itemId: string }
  const client = useClient()
  const { offlineBooks, isOnline } = useAppContext()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<InstanceType<typeof import('foliate-js/view.js').View> | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  interface TocItem { label: string; href: string; subitems?: TocItem[] | null }

  const [readerProgress, setReaderProgress] = useState(0)
  const [showUI, setShowUI] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showToc, setShowToc] = useState(false)
  const [theme, setTheme] = useState(getReaderThemePreference)
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE)
  const [ready, setReady] = useState(false)
  const [bootProgress, setBootProgress] = useState(0)
  const [pdfSrc, setPdfSrc] = useState<string | null>(null)
  const [toc, setToc] = useState<TocItem[]>([])
  const [activeTocHref, setActiveTocHref] = useState<string | null>(null)
  const offline = offlineBooks.find((book) => book.itemId === itemId)
  const offlineItem = offline ? bookItemFromOffline(offline) : undefined

  const query = useQuery({
    queryKey: ['item', itemId],
    networkMode: 'always',
    queryFn: async () => {
      const localBook = offlineItem ? undefined : await getOfflineBookSummary(itemId)
      const localItem = offlineItem ?? (localBook ? bookItemFromOffline(localBook) : undefined)
      if (localItem && !isOnline) return localItem
      try {
        return await client.getItem(itemId)
      } catch (error) {
        if (localItem) return localItem
        throw error
      }
    },
    initialData: !isOnline ? offlineItem : undefined,
    initialDataUpdatedAt: !isOnline && offlineItem ? Date.now() : undefined,
    staleTime: 60 * 1000,
  })
  const item = query.data
  const isPdf = item?.ebookFormat === 'pdf'
  const itemRef = useRef(item)
  itemRef.current = item
  const appearanceRef = useRef({ theme, fontSize })
  appearanceRef.current = { theme, fontSize }

  const commitReaderProgress = useCallback(async (payload: { cfi: string; progress: number }) => {
    const currentItem = itemRef.current
    if (!currentItem) return
    try {
      localStorage.setItem(`beskar:reader:${currentItem.id}`, payload.cfi)
    } catch { /* quota */ }
    try {
      await client.updateProgress(currentItem.id, {
        duration: currentItem.duration,
        progress: currentItem.progress,
        currentTime: currentItem.currentTime,
        isFinished: currentItem.isFinished,
        ebookLocation: payload.cfi,
        ebookProgress: payload.progress,
        startedAt: Date.now(),
      })
      // Patch the cached item in place instead of invalidating the query.
      // Invalidation forces TanStack to refetch and hand back a brand-new
      // `item` object reference, which would re-run the EPUB/PDF loading
      // effects below and tear down the open book mid-read.
      queryClient.setQueryData<BookItem | undefined>(
        ['item', currentItem.id],
        (prev) => (prev
          ? { ...prev, ebookLocation: payload.cfi, ebookProgress: payload.progress }
          : prev),
      )
    } catch {
      // offline — progress queued elsewhere
    }
  }, [client, queryClient])

  const pendingPayloadRef = useRef<{ cfi: string; progress: number } | null>(null)

  const applyTheme = useCallback((t: ReaderTheme, size: number) => {
    const view = viewRef.current
    if (!view || view.isFixedLayout) return
    const { bg, fg } = THEMES[t]
    view.renderer?.setStyles?.(`
      html {
        --theme-bg-color: ${bg};
        color-scheme: ${t === 'dark' ? 'dark' : 'light'};
        background-color: ${bg} !important;
      }
      body {
        background-color: ${bg} !important;
        color: ${fg} !important;
        font-family: Georgia, "Times New Roman", serif !important;
        font-size: ${size}px !important;
        line-height: 1.65 !important;
      }
      p {
        text-align: start !important;
        line-height: inherit !important;
        ${t === 'dark' ? 'color: inherit !important;' : ''}
      }
    `)
  }, [])

  useEffect(() => {
    const isPdfFormat = item?.ebookFormat === 'pdf'
    if (!item || !containerRef.current || !item.ebookFormat || isPdfFormat) return

    let cancelled = false
    const el = containerRef.current
    setReady(false)
    setBootProgress(8)

    void (async () => {
      await import('foliate-js/view.js')

      if (cancelled) return
      setBootProgress(22)

      const view = document.createElement('foliate-view') as InstanceType<typeof import('foliate-js/view.js').View>
      view.style.cssText = 'width: 100%; height: 100%; display: block;'
      el.innerHTML = ''
      el.appendChild(view)
      viewRef.current = view

      const blob = (await readOfflineEbook(item.id).catch(() => undefined)) ?? (await client.downloadEbook(item.id))
      if (cancelled) return
      setBootProgress(55)

      const file = new File([blob], `${item.id}.${item.ebookFormat}`, {
        type: blob.type || 'application/epub+zip',
      })

      await view.open(file)
      if (cancelled) return
      setBootProgress(78)

      // Grab TOC from the opened book
      const bookToc = (view as unknown as { book?: { toc?: TocItem[] } }).book?.toc ?? []
      setToc(bookToc)

      const renderer = view.renderer
      if (renderer && !view.isFixedLayout) {
        const render = renderer.render?.bind(renderer)
        const getContents = renderer.getContents?.bind(renderer)
        if (render && getContents) {
          // Foliate's resize observer can fire while the next chapter iframe has no body.
          renderer.render = () => {
            if (getContents()[0]?.doc?.body) render()
          }
        }
        renderer.setAttribute('flow', 'paginated')
        renderer.setAttribute('gap', '5%')
        renderer.setAttribute('max-inline-size', '640px')
        renderer.setAttribute('max-column-count', '1')
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          renderer.setAttribute('animated', '')
        }
      }

      view.addEventListener('relocate', ((e: CustomEvent) => {
        const detail = e.detail as { fraction?: number; cfi?: string; tocItem?: { href?: string } }
        const progress = detail.fraction ?? 0
        setReaderProgress(progress)
        if (detail.tocItem?.href) {
          setActiveTocHref(detail.tocItem.href)
        }
        if (detail.cfi) {
          const payload = { cfi: detail.cfi, progress }
          pendingPayloadRef.current = payload
          if (debounceRef.current) clearTimeout(debounceRef.current)
          debounceRef.current = setTimeout(() => {
            debounceRef.current = null
            pendingPayloadRef.current = null
            void commitReaderProgress(payload)
          }, 3000)
        }
      }) as EventListener)

      applyTheme(appearanceRef.current.theme, appearanceRef.current.fontSize)

      const savedCfi = item.ebookLocation || localStorage.getItem(`beskar:reader:${item.id}`) || null
      await view.init({
        lastLocation: savedCfi,
        showTextStart: !savedCfi,
      })

      if (cancelled) return
      setBootProgress(100)
      setReady(true)
    })()

    return () => {
      cancelled = true
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      if (pendingPayloadRef.current) {
        void commitReaderProgress(pendingPayloadRef.current)
        pendingPayloadRef.current = null
      }
      const view = viewRef.current
      if (view) {
        view.close()
        view.remove()
      }
      viewRef.current = null
      setReady(false)
      setBootProgress(0)
      setToc([])
      setActiveTocHref(null)
    }
    // Re-init the reader only when the *book itself* changes (id or format).
    // Other fields on `item` (progress, location, etc.) update on every save
    // and would otherwise tear down the open foliate view mid-read. The
    // callbacks below are read via closure / itemRef and don't need to be in
    // the dep array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, item?.ebookFormat])

  useEffect(() => {
    if (ready) applyTheme(theme, fontSize)
  }, [theme, fontSize, applyTheme, ready])

  useEffect(() => {
    if (!item || item.ebookFormat !== 'pdf') {
      setPdfSrc(null)
      return
    }

    let cancelled = false
    let objectUrl: string | null = null

    void (async () => {
      const offline = await readOfflineEbook(item.id).catch(() => undefined)
      if (cancelled) return

      if (offline) {
        objectUrl = URL.createObjectURL(offline)
        setPdfSrc(objectUrl)
        return
      }

      setPdfSrc(client.ebookUrl(item.id))
    })()

    return () => {
      cancelled = true
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
    // Same reasoning as the EPUB effect above: don't recompute the PDF blob
    // URL every time the item record gets a new reference, only when the
    // actual file changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, item?.ebookFormat])

  // Flatten nested TOC for rendering (preserving depth for indent)
  const flatToc = useMemo(() => {
    const result: { item: TocItem; depth: number }[] = []
    function flatten(items: TocItem[], depth: number) {
      for (const item of items) {
        result.push({ item, depth })
        if (item.subitems?.length) flatten(item.subitems, depth + 1)
      }
    }
    flatten(toc, 0)
    return result
  }, [toc])

  const goToTocItem = useCallback((href: string) => {
    viewRef.current?.goTo(href)
    setShowToc(false)
  }, [])

  const toggleUI = useCallback(() => {
    setShowUI((prev) => {
      if (prev) { setShowSettings(false); setShowToc(false) }
      return !prev
    })
  }, [])

  if (query.isPending) {
    return (
      <div className="reader-fullscreen" data-reader-theme={theme} style={{ background: THEMES[theme].bg }}>
        <p style={{ color: THEMES[theme].fg, textAlign: 'center', paddingTop: '40vh' }}>Loading…</p>
      </div>
    )
  }

  if (query.error || !item || !item.ebookFormat) {
    return (
      <main className="screen">
        <section className="card">
          <h2>Reader unavailable</h2>
          <p className="muted">{(query.error as Error | null)?.message ?? 'This item does not have a readable ebook file.'}</p>
        </section>
      </main>
    )
  }

  // PDFs render through @mgomola/shelf-pdf-reader, which ships its own
  // navigation chrome (back, outline menu, page input, zoom, focus mode).
  // Skipping the EPUB-specific topbar/bottombar/settings UI keeps the two
  // reader experiences from fighting each other for screen space.
  if (isPdf) {
    const savedPage = Number.parseInt(item.ebookLocation ?? '', 10)
    const initialPage = Number.isFinite(savedPage) && savedPage > 0 ? savedPage : 1
    const pdfSource = pdfSrc ?? client.ebookUrl(item.id)
    return (
      <PdfViewer
        src={pdfSource}
        bookTitle={item.title}
        initialPage={initialPage}
        onBack={() => navigate(`/book/${item.id}`, { replace: true })}
        onPageChange={(page, numPages) => {
          // Coalesce rapid Prev/Next taps so we POST progress at most once
          // every 3 seconds. The pendingPayloadRef + cleanup effect already
          // flushes the latest payload on unmount, so closing the reader
          // mid-debounce still saves the last page the user landed on.
          const payload = {
            cfi: String(page),
            progress: numPages > 0 ? page / numPages : 0,
          }
          pendingPayloadRef.current = payload
          if (debounceRef.current) clearTimeout(debounceRef.current)
          debounceRef.current = setTimeout(() => {
            debounceRef.current = null
            pendingPayloadRef.current = null
            void commitReaderProgress(payload)
          }, 3000)
        }}
      />
    )
  }

  const currentTheme = THEMES[theme]
  const isBootingEpub = !ready
  const footerProgressPct = isBootingEpub ? bootProgress : Math.round((readerProgress || item.ebookProgress) * 100)

  return (
    <div className="reader-fullscreen" data-reader-theme={theme} style={{ background: currentTheme.bg }}>
      {/* Floating toggle — only visible when chrome is hidden. Color and
          background come from --reader-chrome-* tokens in CSS so the icon
          stays legible across every app-theme x reader-theme combination. */}
      {!showUI && (
        <button
          className="reader-fab"
          onClick={toggleUI}
          aria-label="Show controls"
        >
          ☰
        </button>
      )}

      {/* Top bar — slides in when showUI is true */}
      <header className={`reader-topbar ${showUI ? 'reader-topbar-visible' : ''}`}>
        <button className="reader-back-btn" onClick={() => navigate(`/book/${item.id}`, { replace: true })}>
          ←
        </button>
        <div className="reader-topbar-title">
          <strong>{item.title}</strong>
        </div>
        {flatToc.length > 0 && (
          <button
            className={`reader-toc-btn ${showToc ? 'active' : ''}`}
            onClick={() => { setShowToc((v) => !v); setShowSettings(false) }}
            aria-label="Table of contents"
          >
            ☰
          </button>
        )}
        <button
          className={`reader-settings-btn ${showSettings ? 'active' : ''}`}
          onClick={() => { setShowSettings((v) => !v); setShowToc(false) }}
        >
          Aa
        </button>
        <button className="reader-close-btn" onClick={toggleUI} aria-label="Hide controls">
          ✕
        </button>
        {showSettings && (
          <div className="reader-settings-panel">
            <div className="reader-settings-row">
              <span>Size</span>
              <div className="reader-font-controls">
                <button
                  className="icon-button"
                  disabled={fontSize <= FONT_SIZES[0]}
                  onClick={() => setFontSize((s) => Math.max(FONT_SIZES[0], s - 2))}
                >
                  A−
                </button>
                <span>{fontSize}px</span>
                <button
                  className="icon-button"
                  disabled={fontSize >= FONT_SIZES[FONT_SIZES.length - 1]}
                  onClick={() => setFontSize((s) => Math.min(FONT_SIZES[FONT_SIZES.length - 1], s + 2))}
                >
                  A+
                </button>
              </div>
            </div>
            <div className="reader-settings-row">
              <span>Theme</span>
              <div className="reader-theme-buttons">
                {(Object.keys(THEMES) as ReaderTheme[]).map((key) => (
                  <button
                    key={key}
                    className={`reader-theme-swatch ${theme === key ? 'active' : ''}`}
                    style={{ background: THEMES[key].bg, color: THEMES[key].fg }}
                    aria-pressed={theme === key}
                    onClick={() => {
                      setTheme(key)
                      setReaderThemePreference(key)
                    }}
                  >
                    {THEMES[key].label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </header>

      {/* TOC panel */}
      {showToc && flatToc.length > 0 && (
        <div className="reader-toc-panel" style={{ background: currentTheme.bg, color: currentTheme.fg }}>
          <div className="reader-toc-header">
            <strong>Chapters</strong>
            <button className="reader-toc-close" onClick={() => setShowToc(false)} aria-label="Close chapters">✕</button>
          </div>
          <div className="reader-toc-list">
            {flatToc.map(({ item: tocEntry, depth }, i) => (
              <button
                key={`${tocEntry.href}-${i}`}
                className={`reader-toc-item ${activeTocHref === tocEntry.href ? 'active' : ''}`}
                style={{ paddingLeft: `${16 + depth * 16}px` }}
                onClick={() => goToTocItem(tocEntry.href)}
              >
                {tocEntry.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Reading area */}
      <div className="reader-content">
        <div ref={containerRef} className="reader-epub-container" />
        {/* Tap zones overlay — sit above the shadow DOM */}
        <div
          className="reader-tap-zone reader-tap-prev"
          onClick={() => viewRef.current?.prev()}
          aria-label="Previous page"
        />
        <div
          className="reader-tap-zone reader-tap-next"
          onClick={() => viewRef.current?.next()}
          aria-label="Next page"
        />
      </div>

      {/* Bottom bar — progress */}
      <footer className={`reader-bottombar ${(showUI || isBootingEpub) ? 'reader-bottombar-visible' : ''}`}>
        <div className="reader-progress-track">
          <div className={`reader-progress-fill ${isBootingEpub ? 'reader-progress-fill-loading' : ''}`} style={{ width: `${footerProgressPct}%` }} />
        </div>
        <div className="reader-progress-label">
          <span>{isBootingEpub ? 'Opening book…' : formatProgress(readerProgress || item.ebookProgress)}</span>
          <span>{isBootingEpub ? `${footerProgressPct}%` : item.ebookFormat.toUpperCase()}</span>
        </div>
      </footer>

    </div>
  )
}

export default ReaderPage
