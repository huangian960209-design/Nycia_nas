<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="vue_frontend/public/favicon-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="vue_frontend/public/favicon.svg" />
  <img src="vue_frontend/public/favicon.svg" alt="Nyxia Logo" width="84" />
</picture>

# Nyxia

<strong>Your Private Media Universe</strong>

An AI-powered, self-hosted personal media management platform (formerly NASSAV)

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-7C3AED?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Version-v3.0--dev-6D28D9?style=flat-square" alt="Version: v3.0-dev" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20Docker-374151?style=flat-square" alt="Platform: Windows | Docker" />
  <img src="https://img.shields.io/badge/AI-Local%20Whisper%20%26%20Ollama-4B5563?style=flat-square" alt="AI: Local" />
  <a href="https://github.com/huangian960209-design/Nycia_nas/stargazers"><img src="https://img.shields.io/github/stars/huangian960209-design/Nycia_nas?style=flat-square&color=7C3AED&labelColor=1F2937" alt="GitHub Stars" /></a>
  <a href="https://github.com/huangian960209-design/Nycia_nas/forks"><img src="https://img.shields.io/github/forks/huangian960209-design/Nycia_nas?style=flat-square&color=6D28D9&labelColor=1F2937" alt="GitHub Forks" /></a>
</p>

<p>
  <a href="README.md">繁體中文</a> · <strong>English</strong>
</p>

<p>
  <a href="#core-features">Features</a> ·
  <a href="#interface-preview">Preview</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#local-ai-subtitle-engine">Local AI</a> ·
  <a href="#architecture--tech-stack">Architecture</a> ·
  <a href="#roadmap--status">Status</a> ·
  <a href="#documentation">Docs</a>
</p>

</div>

---

**Nyxia** (formerly **NASSAV**) is a self-hosted personal media management platform combining **the Nyxia v3 & Liquid Glass UI, a Docker-free Windows Electron desktop app, multi-source metadata scraping and async downloads, a local AI subtitle pipeline (Phase 6), unified playback controls and saved queues, Viewing Insights Universe & Annual Replay, a grouped photo library, an X (Twitter) video library, WebRTC P2P remote access, and a read-only MCP server**. Your media, metadata, and AI inference stay strictly on your own hardware.

![Nyxia Home Feed](vue_frontend/public/preview/home.png)

> _Screenshots are captured from the latest Nyxia v3 sidebar interface. Video covers, photos, and avatars are Gaussian-blurred for public open-source presentation._

---

## Core Features

| Module                                    | Highlights                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nyxia v3 & Liquid Glass UI**            | Brand v3 visual system, optional **Liquid Glass** mode with WebGL/CSS fallback, animated route and tab transitions, modern sidebar host, Home Feed carousel, and the built-in Focus Training module.                                                                                                            |
| **Local AI Subtitle System (Phase 6)**    | Windows local Whisper ASR (`turbo`, standalone CUDA verification & device reporting, GPU memory budget & staging), multi-language recognition, Chinese correction, contextual segment translation (Ollama `hy-mt3` / local models), pause/resume/cancel job control at safe boundaries, and speaker dictionary. |
| **Unified Playback & Media Experience**   | New `UnifiedPlayerControls` and `UnifiedSeekBar`, subtitle controls bridge, Theater and Quad Theater modes, Saved Playback Queue Preset Editor, Playback Wall with filter wheel, Downloaded Reel feed, star ratings, and timestamped notes.                                                                     |
| **Insights Universe & Annual Replay**     | Local rule-based interactive **Insights Universe** (WebGL/2D renderer), Annual Replay & **Cinema Player**, segment heatmaps, preference breakdowns, and achievements—paired with a multi-strategy recommendation engine, feedback learning, and blocklists.                                                     |
| **Photo Library & X Video Library**       | Dedicated Photo Library (`/photos`) with post grouping (Migration `0047`), 4-column masonry gallery, albums, and favorites; X (Twitter) video library with sidecar metadata and the rebranded **Nyxia Media Harvest** Chrome extension.                                                                         |
| **Cross-Device, Desktop & Read-Only MCP** | Multi-source scraping (Byparr browser-fetch layer) & Celery async downloads; Docker-free Electron Windows desktop app (6-stage splash & local gateway), Docker Compose, PWA + WebRTC P2P remote access, and a dedicated Bearer-token read-only Streamable HTTP MCP server.                                      |

---

## Interface Preview

| Resource Library & Filtering                                                       | Resource Detail & Unified Playback                                                         |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| ![Resource Library](vue_frontend/public/preview/resource.png)                      | ![Resource Detail](vue_frontend/public/preview/resourceDetail.png)                         |
| Advanced search syntax, region/status filters, randomizer wheel, and batch actions | Unified player and seek bar, favorite/watched toggles, star ratings, and timestamped notes |

| Local AI Subtitle Center                                                             | Playback Wall & Filter Wheel (`/wall`)                                                       |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| ![Local AI Subtitles](vue_frontend/public/preview/subtitles.png)                     | ![Playback Wall](vue_frontend/public/preview/wall.png)                                       |
| Multi-language ASR, quality presets, GPU scheduling, pause/resume, and smart segment | Multi-tile visual browser for downloaded videos with search, wheel picker, shuffle, and zoom |

| Actors Library & Filters                                                           | Custom Collections & Saved Queues                                            |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ![Actors Library](vue_frontend/public/preview/actors.png)                          | ![Collections](vue_frontend/public/preview/collections.png)                  |
| Sort by count or name with cup size, age, and height filters plus optional avatars | Synced work/highlight collections and the saved playback queue preset editor |

| Viewing Insights Universe & Replay                                               | Personalized Recommendations (`/recommendations`)                                             |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| ![Viewing Insights](vue_frontend/public/preview/insights.png)                    | ![Recommendations](vue_frontend/public/preview/recommendations.png)                           |
| Effective watch time, Insights Universe star map, and Annual Replay CinemaPlayer | Tunable seed/actor/genre preference weights, external refresh, and feedback/blocklist metrics |

| Photo Library (`/photos`)                                                   | Batch Resource Import (`/add`)                                                                    |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| ![Photo Library](vue_frontend/public/preview/photos.png)                    | ![Batch Import](vue_frontend/public/preview/addResource.png)                                      |
| Post-grouped masonry gallery with All Photos, Favorites, Albums, and Recent | Single or batch AVID entry with auto-dedup, keyboard shortcuts, region tags, and source selection |

| Download & Task Queue                                               | System Settings, Liquid Glass & Remote Access                                                |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| ![Download Manager](vue_frontend/public/preview/downloads.png)      | ![System Settings](vue_frontend/public/preview/settings.png)                                 |
| Live WebSocket tracking for active, queued, and total download jobs | Theme, Liquid Glass toggle, extensions, Cookies, storage locations, and Remote Access config |

---

## Quick Start

> **Note**: Nyxia is currently on `v3.0-dev` and does not yet publish prebuilt binaries on GitHub Releases. Use one of the three source-based workflows below.

### 1. Docker-Free Windows Desktop App (Electron)

Recommended for local desktop use. Bundles Redis, Byparr, Django API, three Celery workers, FFmpeg, `N_m3u8DL-RE`, and the modern Nyxia v3 sidebar Vue UI without requiring Docker Desktop:

```powershell
cd desktop
corepack pnpm install
corepack pnpm run dev
```

First launch guides you through a 6-stage startup screen to pick your storage directory, set the administrator password (default username `nassav`), run migrations, and verify service health. See [Windows Desktop Guide](docs/desktop-windows.md) for packaging and importing existing data.

### 2. Full-Stack Docker Compose

Uses SQLite by default and runs the Nginx gateway, Django API, Redis, Byparr, and three dedicated workers. Prepare `.env`, `config.yaml`, and data directories per [Compose Deployment](django_backend/doc/compose-deployment.md), then run:

```bash
docker compose config --quiet
docker compose up -d --build
docker compose exec api python manage.py createsuperuser --username nassav
```

- Listens on `127.0.0.1:9780` by default; place behind a same-origin HTTPS reverse proxy with secure cookies for remote access.
- Run the scheduler (Beat) with `--profile scheduler` (single instance only). See [Compose Deployment](django_backend/doc/compose-deployment.md) for PostgreSQL and GPU/Ollama overrides.

### 3. Local Development

- **Windows one-command dev stack**: Run `.\scripts\dev-local.ps1 -UseWindowsTerminal` from the repo root (see [Windows Local Dev Guide](docs/local-dev-windows.md)).
- **Run backend & frontend separately**: Backend uses `uv` in `django_backend/` ([Backend README](django_backend/README.md)); frontend uses `pnpm run dev` in `vue_frontend/` ([Frontend README](vue_frontend/README.md)).
- **SQLite concurrency boundary**: SQLite is single-writer by default. **Do not** point local dev, Docker Compose, and the Electron desktop app at the same `db.sqlite3` simultaneously.

---

## Local AI Subtitle Engine

Nyxia ships a standalone Windows local AI subtitle pipeline (no cloud speech or commercial translation APIs). Phase 6 adds GPU memory budget tracking (`gpu_budget.py`), staged execution (`staging.py`), safe-boundary pause/resume job control, and scheduling benchmarks:

```mermaid
flowchart TD
    A["Local Video (AV / X Video)"] --> B["Whisper ASR<br/>turbo · CUDA Verify · GPU Budget · Checkpoints"]
    B --> C["Alignment & Smart Segmentation<br/>Multi-language ASR · Timing Cache · Staging"]
    C --> D["Local Translation & Correction<br/>Chinese Correction · Ollama hy-mt3 · Safe Pause"]
    D --> E["Post-Processing & Dictionary<br/>Line Wrap · Revision Restore · Speaker Colors"]
    E --> F["Bilingual Subtitle Output<br/>UTF-8 SRT · Provenance · Unified Player Bridge"]
```

- **Local execution & fine control**: Standalone Whisper `turbo` CUDA verification and device reporting, pause/resume/cancel job control (Migration `0046`), manual UTF-8 SRT import, and multi-revision restore.
- **Reports & docs**: See [Local AI Subtitle Engine](django_backend/doc/subtitles.md), [Phase 6A](django_backend/doc/subtitle-phase6a-report.md), [6B](django_backend/doc/subtitle-phase6b-report.md), [6C](django_backend/doc/subtitle-phase6c-report.md), [6D](django_backend/doc/subtitle-phase6d-report.md), and [Subtitle Center UI](docs/subtitle-center.md).

---

## Architecture & Tech Stack

```mermaid
flowchart LR
    subgraph Clients["Clients (Same-Origin / P2P / Read-Only MCP)"]
        Desktop["Electron Desktop<br/>Local HTTP/WS Gateway"]
        Web["Web / Mobile PWA<br/>Vue 3 Nyxia v3 Sidebar"]
        Remote["Remote Mobile<br/>WebRTC P2P + Service Worker"]
        MCP["External AI Assistant<br/>Read-Only MCP Client"]
    end

    subgraph Core["Core Services (Django + Channels + Celery)"]
        API["Django REST API + Channels WebSocket<br/>Single-User Session · CSRF · Origin Check"]
        MCPServer["Optional MCP Process<br/>Bearer Token Read-Only"]
        Workers["3 Celery Worker Queues + Single Beat<br/>default · scrape · download"]
    end

    subgraph Aux["Scraping, AI & Storage"]
        Byparr["Byparr 3.0.4<br/>Browser Fetch Layer"]
        AI["Local AI Engines<br/>Whisper · Ollama"]
        DB["SQLite (default) / PostgreSQL (opt)<br/>Redis · Media & Photo Library"]
    end

    Desktop --> API
    Web --> API
    Remote -->|"P-256 Signed DataChannel"| API
    MCP --> MCPServer

    API --> Workers
    API --> DB
    MCPServer --> DB
    Workers --> Byparr
    Workers --> AI
    Workers --> DB
```

| Layer               | Stack                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Backend & Async** | Python `>=3.12` (`uv`) · Django · DRF · Channels (Daphne / Uvicorn) · Celery · Redis · `curl-cffi` · Byparr 3.0.4 |
| **Frontend & PWA**  | Vue 3 · Vite 5 · Pinia · Vue Router · Axios · Tailwind CSS v4 (`pnpm`) · WebGL Liquid Glass · PWA Service Worker  |
| **Desktop & P2P**   | Electron 38 · TypeScript · Node.js `>=22` · WebRTC DataChannel · Cloudflare Workers + Durable Objects             |
| **Data & Local AI** | SQLite WAL (default) · PostgreSQL `psycopg` (opt) · Whisper (`turbo`) · Ollama · FFmpeg · `N_m3u8DL-RE` · MCP SDK |

---

## Roadmap & Status

This table separates implemented features, usable builds, and production-pending validations:

| Module / Capability                              | Status                 | Notes                                                             |
| ------------------------------------------------ | ---------------------- | ----------------------------------------------------------------- |
| Nyxia v3 branding, Liquid Glass & unified player | **Implemented**        | Route/tab animations, unified seek bar, queue editor, carousel    |
| Local AI subtitle system (Windows Phase 6)       | **Usable**             | GPU budget, staging, pause/resume control, Whisper `turbo`        |
| Insights Universe, Annual Replay & photo groups  | **Implemented**        | Integrated into sidebar host and desktop addon                    |
| Core media library, scraping, downloads & recs   | **Implemented**        | Single-user auth and WebSocket task tracking                      |
| Docker-free Windows desktop app (Electron)       | **Usable**             | Source and local packaging ready; no GitHub Release published yet |
| Docker Compose full stack (SQLite)               | **Implemented**        | 3 worker queues, single Beat, optional Ollama/GPU overrides       |
| Read-only MCP library connector                  | **Implemented**        | Requires optional `mcp` extra and a dedicated Bearer token        |
| WebRTC P2P remote access                         | **Pending Prod Audit** | Local verification done; NAT/TURN and long-stream testing pending |
| PostgreSQL production cutover                    | **In Progress**        | Dev DB imported; regression and cutover not yet completed         |
| Byparr production validation                     | **Switched Locally**   | P4/P5 load samples and rollback drill still pending               |

See [ROADMAP.md](ROADMAP.md) for upcoming milestones and [CHANGELOG.md](CHANGELOG.md) for release history.

---

## Documentation

Browse the full documentation index at **[docs/index.md](docs/index.md)**:

| Audience                  | Key Guides                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Users**                 | [Windows Desktop](docs/desktop-windows.md) · [Remote Access User Guide](docs/remote-access-user-guide.md) · [Local AI Subtitles](django_backend/doc/subtitles.md) · [Subtitle Center UI](docs/subtitle-center.md) · [Viewing Insights](django_backend/doc/video-insights.md) · [Photo Library](docs/photo-library.md) · [Extension Download](docs/media-harvest-download.md) |
| **Operators / Deploys**   | [Compose Deployment](django_backend/doc/compose-deployment.md) · [Windows Local Dev](docs/local-dev-windows.md) · [Config Contract](django_backend/doc/configuration-contract.md) · [Proxy Routing](django_backend/doc/proxy-routing.md) · [Database & Backups](django_backend/doc/database.md) · [PWA Setup](docs/pwa.md) · [Project Quality](docs/project-quality.md)      |
| **Developers / AI Tools** | [Backend README](django_backend/README.md) · [Frontend README](vue_frontend/README.md) · [Remote Access Deploy](remote-access/README.md) · [API Interface](django_backend/doc/interface.md) · [MCP Connector](django_backend/doc/mcp-connector.md) · [Agent Rules (AGENTS.md)](AGENTS.md) · [AI Index](docs/ai/README.md)                                                    |

---

## License & Acknowledgments

### License & Usage Boundaries

- The main Nyxia project is licensed under the **MIT License** — see [LICENSE](LICENSE).
- The `TwitterMediaHarvest/` subdirectory retains its original **Mozilla Public License 2.0 (MPL-2.0)** — see [TwitterMediaHarvest/LICENSE](TwitterMediaHarvest/LICENSE).
- Nyxia is designed as a **single-user, local/private self-hosted** media organizer. Use it only for personal media you legally own or have permission to access, and comply with applicable laws and terms of service.

### Upstream Acknowledgments

Maintained by [HACHI_tw](https://github.com/huangian960209-design/Nycia_nas). Early architecture and foundational code build on these excellent open-source projects:

- [Satoing/NASSAV](https://github.com/Satoing/NASSAV) — Original NASSAV project (MIT License)
- [Florenz0707/NASSAV](https://github.com/Florenz0707/NASSAV) — Django / Celery / Vue refactor foundation
- [EltonChou/TwitterMediaHarvest](https://github.com/EltonChou/TwitterMediaHarvest) — Upstream X (Twitter) media downloader browser extension (Elton H.Y. Chou, MPL-2.0)
