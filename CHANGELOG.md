# Changelog

All notable changes to **AI Session Bridge** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-07

### Added
- **Least-Privilege Chrome Manifest V3 Core (WXT + React 19 + Tailwind CSS v4):** Zero static `host_permissions`, `activeTab` click-to-extract, opt-in per-platform `optional_host_permissions`, strict `script-src 'self'` CSP, Side Panel workbench, and Options privacy dashboard.
- **Unified Schema v1.0.0 (`src/core/schema/`):** Strictly validated Zod schemas for `NormalizedConversation`, 16 typed `ContentBlock` variants, branch graphs, 7 explicit `RecoveryStatus` attachment states, multi-revision `NormalizedArtifact`, media, citations, projects, manifests, checkpoints, and `AdapterDiagnosticReport`, plus v0->v1 migration helpers.
- **Progressive Virtualized DOM Harvester (`src/core/extraction/`):** Supports top-down and `column-reverse` (negative `scrollTop`) virtualized transcripts, deterministic deduplication, abort/cancellation, scroll position restoration, and honest `complete | partial | unverified` completeness reporting.
- **20 Platform Adapters (`src/core/adapters/`):**
  - Priority 1 deep adapters + official export importers: **ChatGPT** (incl. Canvas, branches, official `conversations.json`), **Claude** (incl. Projects, Artifacts, official export), **Gemini** (incl. Gems, Takeout export), **Grok**.
  - Priority 2 & 3 declarative adapters: **DeepSeek**, **Perplexity**, **Microsoft Copilot**, **Qwen**, **Kimi**, **Mistral Le Chat**, **Poe**, **Google AI Studio**, **NotebookLM**, **Meta AI**, **Z.ai**, **HuggingChat**, **OpenRouter**, **You.com**, **Phind**, plus **Generic Fallback**.
- **Archive Engine & Security Hardening (`src/core/archive/`):** Streaming `fflate` ZIP builder with SHA-256 content-addressable blob deduplication, `checksums.sha256` manifest, Zip-Slip path guards, Unicode Tag/BiDi sanitization, automatic secret redaction, and 8 output formats (ZIP, Markdown, JSON, JSONL, XSS-safe HTML, DOCX WordprocessingML, CSV, Plain Text).
- **Local-First Library & Resumable Bulk Sync (`src/core/storage/`, `src/core/jobs/`):** IndexedDB + OPFS persistence, full-text & facet search, storage stats, bounded-concurrency bulk extraction queue with per-item checkpoints, pause/resume/cancel/retry.
- **User-Authorized Cross-Platform Bridge (`src/core/interaction/`, `src/core/transfer/`):** 10-stage idempotent `actionId` interaction state machine (never double-submits) and 4 transfer modes (`full`, `context_efficient`, `selected`, `project`) with mandatory pre-transfer disclosure and protected-source guards.
- **Honest Voice & Audio Interoperability (`src/core/voice/`, `src/entrypoints/offscreen/`):** User-gesture `tabCapture` + Offscreen `MediaRecorder` with `AudioContext` passthrough, mandatory visible recording banner, multilingual `en`/`ar`/`tr`/`auto-en-ar-tr` metadata, and explicit `canInjectDirectWebRtcMic: false` honesty.
- **Optional Scoped Brain OS Bridge (`src/core/bridge/`):** Disabled by default; supports strict `127.0.0.1` loopback HTTP (`X-Brain-Token`) and Chrome Native Messaging (`com.brain_os.session_bridge`) with 6 granular permission scopes.
- **Comprehensive Verification Suite:** 40 Vitest unit/integration/security/stress tests + real Chromium unpacked MV3 Playwright E2E tests.
