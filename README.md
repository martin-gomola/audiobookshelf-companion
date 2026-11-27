<div align="center">

# Audiobookshelf Companion

<p><strong>Listen, read, and take your Audiobookshelf library offline.</strong></p>

![Client · PWA](https://img.shields.io/badge/Client-PWA-2f7a6b)
![Books · Audio, EPUB, PDF](https://img.shields.io/badge/Books-Audio%20%C2%B7%20EPUB%20%C2%B7%20PDF-56645f)

[Why Companion](#why-companion) · [Quick start](#quick-start) · [Deploy](#deploy) · [Development](#development) · [Library tools](#library-management)

</div>

**Audiobookshelf Companion** is an unofficial client for an existing [Audiobookshelf](https://github.com/advplyr/audiobookshelf) server. Browse your shelves, pick up where you left off, or download books to listen and read without a connection.

<div align="center">

<table>
  <tr>
    <td><img src="docs/screenshots/home-preview.png" width="200" alt="Home" /></td>
    <td><img src="docs/screenshots/library-overview.png" width="200" alt="Library" /></td>
    <td><img src="docs/screenshots/audio-player.png" width="200" alt="Player" /></td>
    <td><img src="docs/screenshots/epub-reader.png" width="200" alt="Reader" /></td>
  </tr>
  <tr>
    <td align="center">Home</td>
    <td align="center">Library</td>
    <td align="center">Player</td>
    <td align="center">Reader</td>
  </tr>
</table>

</div>

## Why Companion

The same library often contains both audiobooks and ebooks. Companion gives both formats a home in one installable app, with chapter navigation and playback speed for audio, reading controls for EPUB, and a dedicated PDF viewer. Listening and reading progress syncs through Audiobookshelf. Downloads live in your browser on the device where you saved them.

## Quick start

[Try the hosted demo](https://beskar-shelf.onrender.com) or run it against your own server. The Render demo can take about a minute to wake up after being idle.

For a local checkout, use Node.js 22 and Make. Create the configuration file with `make setup`.

```bash
make setup
```

Set `ABS_URL` in `.env` to your Audiobookshelf server URL. Install dependencies and start the app.

```bash
make install
make dev
```

Open [localhost:5173](http://localhost:5173), enter your server URL, and sign in with your Audiobookshelf account. For an always-on install, use [Docker](#docker).

> [!IMPORTANT]
> Vite includes `VITE_DEMO_*` values in the browser bundle. Use those settings only with a public demo account. Store tooling credentials in your local `.env`.

## Configuration

These settings go in the local `.env` file.

| Variable | Purpose |
|---|---|
| `VITE_DEFAULT_SERVER_URL` | Pre-filled server URL on first launch |
| `VITE_ABS_PROXY_BASE` | Dev proxy prefix (default `/abs`) |
| `VITE_DEMO_USERNAME` | Optional pre-filled login username — public demo only, never real creds |
| `VITE_DEMO_PASSWORD` | Optional pre-filled login password — public demo only, never real creds |
| `ABS_URL` | Audiobookshelf base URL for the dev proxy and library tools |
| `ABS_TOKEN` | Optional API token for metadata management |
| `ABS_LIBRARY_ID` | Optional target library for metadata management |
| `IMAGE_NAME` | Docker image tag for app deployment |
| `CONTAINER_NAME` | Container name used by Docker Compose |
| `APP_PORT` | Host port exposed by the app container |
| `ABS_UPSTREAM` | Audiobookshelf base URL the app container proxies to |

## Development

```bash
make lint       # linter
make test       # tests
make build      # production bundle
make check      # all app, PWA, and Compose checks
```

`make dev` proxies browser requests to `ABS_URL` under `/abs`, sidestepping CORS when your Audiobookshelf server sits on a different origin.

### Project docs

- [Design system](docs/DESIGN_SYSTEM.md)
- [Shared PDF reader](https://github.com/martin-gomola/shelf-pdf-reader)
- [Reusable PWA offline media library](docs/OFFLINE_MEDIA_LIBRARY_PLAN.md) —
  phased extraction of download, IndexedDB and namespaced localStorage handling.

## Deploy

Audiobookshelf runs separately. Set `ABS_UPSTREAM` to the server URL reachable from the deployment host.

### Render (free tier)

The included `render.yaml` deploys a Node.js Web Service that serves the
built PWA and proxies `/abs/*` to your Audiobookshelf server — no CORS
configuration needed.

1. Fork this repo and connect it to [Render](https://render.com).
2. Create a **New Web Service** and select the repo (or use the Blueprint from `render.yaml`).
3. Set these environment variables on the Render dashboard:
   - `ABS_UPSTREAM` — your Audiobookshelf URL (e.g. `https://books.example.com`)
   - `VITE_DEFAULT_SERVER_URL` — same URL (pre-fills the login form)
4. Deploy. Render builds the Vite bundle and starts `server.js`.

Free-tier services spin down after 15 minutes of inactivity. The first
request after idle takes ~1 minute while the service restarts.

### Docker

```bash
make setup
# Set ABS_UPSTREAM in .env
make deploy
```

The container serves the PWA on `http://localhost:4173` and proxies `/abs/*`
to `ABS_UPSTREAM`, so the app can stay same-origin without bundling the
Audiobookshelf server into this repo.

Use `make deploy-logs` to inspect the container and `make deploy-down` to stop it.

## Audio preparation

YouTube-to-MP3 preparation moved to the shared `data-extraction` checkout.
The compatibility targets
`make download` and `make download-dry-run` delegate there and use the shared
queue at `../data-extraction/inputs/book-yt-links.txt`.

## Ebook Utilities

`tools/fix-ebooks` moves flat ebook files into per-book subdirectories so Audiobookshelf can scan them. Every PDF it moves is also linearised in place via `qpdf` so the in-app reader can stream the first page without downloading the whole file:

```bash
./tools/fix-ebooks /path/to/author-directory                  # move + linearise PDFs
./tools/fix-ebooks /path/to/author-directory --no-linearise   # move only
```

If `qpdf` isn't installed (`brew install qpdf` / `apt install qpdf`), `fix-ebooks` warns once and falls back to plain moves.

## Library Management

The `abs-library-manager` skill fixes titles, authors, collections, and series metadata through the Audiobookshelf API after a library scan.

### Get an API token

```bash
make abs-token
```

The helper prompts for your Audiobookshelf URL, username, and password, then prints the token for your local `.env`.

### Fill missing descriptions

```bash
make abs-descriptions
./tools/fill-abs-descriptions --apply descriptions.todo.json
```

Fill in the descriptions in `descriptions.todo.json` before applying it. The tool reads `ABS_URL` or `ABS_LOCAL_URL`, `ABS_TOKEN`, and `ABS_LIBRARY_ID` from `.env`.
