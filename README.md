# AI Session Bridge

**Local-first universal Chrome Manifest V3 extension to extract, archive, organize, transfer, and interact with AI conversations, projects, artifacts, and media across major AI platforms.**

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-blue.svg)](wxt.config.ts)
[![Host Permissions](https://img.shields.io/badge/Static%20Host%20Permissions-Zero-brightgreen.svg)](SECURITY.md)
[![Local-First](https://img.shields.io/badge/Privacy-100%25%20Local--First-0f172a.svg)](PRIVACY.md)

Users invest thousands of hours across ChatGPT, Claude, Gemini, Grok, DeepSeek, Perplexity, Copilot, and other AI platforms—yet their engineering decisions, prompts, generated code artifacts, documents, and research remain locked in incompatible silos.

**AI Session Bridge** gives you full local ownership of your AI interaction history in an open, checksum-verified archive format—without telemetry, without remote servers, and without upfront host permissions. It works **100% standalone**, with an optional, strictly scoped local bridge for [Brain OS](docs/BRAIN_OS_INTEGRATION.md).

---

## Screenshots (Real Chromium MV3 Builds)

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/sidepanel-dashboard.png" alt="Side Panel Home & Live Capabilities" width="260" /><br/>
      <sub><b>Side Panel — Home & Live Capabilities</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/sidepanel-library.png" alt="Local Searchable IndexedDB Library" width="260" /><br/>
      <sub><b>Local Library — Search & Filter</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/sidepanel-bridge.png" alt="Cross-Platform Transfer & Honest Voice Interop" width="260" /><br/>
      <sub><b>Bridge — Transfer Disclosure & Voice</b></sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/options-permissions.png" alt="Privacy, Optional Host Permissions & Optional Brain OS Bridge Settings" width="760" /><br/>
  <sub><b>Options Dashboard — Per-Platform Optional Host Permissions & Zero-Trust Optional Brain OS Bridge</b></sub>
</p>

---

## Key Capabilities

1. **Universal AI Conversation Extraction (20 Adapters)**
   - **Priority 1 Deep Adapters + Official Export Importers:** ChatGPT (incl. Canvas, branch graphs, official `conversations.json`), Claude (incl. Projects, Artifacts, official export), Google Gemini (incl. Gems, Takeout export), Grok.
   - **Priority 2 & 3 Declarative Multi-Tier Adapters:** DeepSeek, Perplexity, Microsoft Copilot, Qwen, Kimi, Mistral Le Chat, Poe, Google AI Studio, NotebookLM, Meta AI, Z.ai, HuggingChat, OpenRouter Chat, You.com, Phind, plus a **Generic Web Fallback**.
2. **Progressive Virtualized History Harvesting**
   - Handles both standard top-down scrollers and `flex-direction: column-reverse` (negative `scrollTop`) transcripts.
   - Deduplicates by stable message identity, supports instant cancellation, restores your original scroll position, and reports honest completeness (`complete` | `partial` | `unverified`).
3. **Lossless Structure, Artifacts & Content-Addressable Archive Engine**
   - Preserves 16 typed content blocks (code + language, HTML tables, KaTeX/MathJax LaTeX, headings, lists, quotes, visible thinking, tool calls/results, citations, artifact & attachment refs).
   - Tracks 7 explicit attachment recovery states (`original_recovered`, `reconstructed_from_text`, `visual_capture_only`, `metadata_only`, `file_unavailable`, `access_denied`, `download_failed`).
   - Exports streaming `fflate` **ZIP** archives with **SHA-256 content-addressable blob deduplication** and `checksums.sha256` integrity manifests, plus **Markdown, JSON v1.0.0, JSONL, XSS-safe HTML, DOCX WordprocessingML, CSV, and Plain Text**.
4. **Local-First Knowledge Library & Resumable Bulk Queue**
   - IndexedDB + OPFS local persistence with instant full-text/facet search and duplicate detection.
   - Bounded-concurrency bulk extraction queue (`maxConcurrency <= 4`) with per-conversation checkpoints surviving Chrome service worker restarts, pause/resume/cancel, and failed-item retry.
5. **User-Authorized Cross-Platform Bridge & Honest Voice Interop**
   - 10-stage idempotent `actionId` interaction state machine (never double-submits; disabled on generic/unsupported surfaces).
   - 4 cross-platform transfer modes (`full`, `context_efficient`, `selected`, `project`) with mandatory **Pre-Transfer Disclosure** and secret redaction.
   - Honest MV3 tab audio capture via user-gesture `chrome.tabCapture` + Offscreen `MediaRecorder` + `AudioContext` passthrough, persistent visible red recording indicator, and EN/AR/TR language metadata.
6. **Optional Scoped Brain OS Bridge**
   - Disabled by default (`standalone` mode).
   - Supports offline `.zip` ingestion (`brain import-chats export.zip`) or opt-in local loopback (`127.0.0.1:11436` + `X-Brain-Token`) / Chrome Native Messaging (`com.brain_os.session_bridge`) with 6 independent scope toggles.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph ChromeMV3["Chrome Manifest V3 Extension (Zero Static Host Permissions)"]
    SP["Side Panel UI\n(React 19 + Tailwind v4)"]
    OPT["Options & Privacy\n(Opt-in Host Grants)"]
    BG["Service Worker\n(activeTab + Alarms + Queue)"]
    EXT["On-Demand Extractor\n(20 Platform Adapters +\nVirtual Scroller)"]
    OFF["Offscreen Document\n(tabCapture MediaRecorder)"]
    LIB["Local Library\n(IndexedDB + OPFS +\nSHA-256 Blob Store)"]
  end

  WEB["AI Web Platforms\n(ChatGPT, Claude, Gemini, Grok,\nDeepSeek, Perplexity, +13 more)"]
  ZIP["Portable Archives\n(ZIP + checksums.sha256,\nMD, JSON, JSONL, HTML, DOCX)"]
  BOS["Optional Local Brain OS\n(127.0.0.1 or Native Messaging\nDisabled by Default)"]

  WEB <-->|"Click activeTab /\nOpt-in Host Grant"| EXT
  SP <--> BG
  OPT <--> BG
  BG <--> EXT
  BG --> OFF
  EXT --> LIB
  LIB --> ZIP
  LIB -.->|"Opt-in Scoped Policy"| BOS
```

---

## Measured Verification & Performance

All benchmarks below were executed directly against the repository's Vitest & Playwright Chromium MV3 test suites:

| Verification Suite | Scope | Measured Result |
|---|---|---|
| **Unit, Integration, Security & Stress (`pnpm test`)** | 10 suites: Schema v1.0.0, 20 adapters, virtual scroller, archive security (Zip-Slip, XSS, Unicode Tag/BiDi, secret redaction, 5x blob dedup), IndexedDB+OPFS, bulk queue, interaction SM, transfer disclosure, voice, bridge isolation | **40 / 40 PASS** (`~1.2s`) |
| **Real Chromium MV3 Unpacked E2E (`pnpm test:e2e`)** | Loads built `dist/chrome-mv3` in Chromium for Testing (`--load-extension`), verifies MV3 service worker, Side Panel IndexedDB import, Library search, Bridge disclosure, Options zero-trust defaults, and live `extractor.js` Blink DOM extraction (code, table, KaTeX math) | **2 / 2 PASS** (`3.4s`–`4.6s`, `0` console/page errors) |
| **500-Message Virtualized Harvest** | 500 messages across 25-row virtual window | **`3.0 ms`–`3.2 ms`** (`27` steps, `0` duplicates, exact `scrollTop` restored) |
| **50-Conversation Bulk ZIP + Blob Dedup** | 50 chats (`1,000` msgs) + `100 -> 10` deduplicated 16 KiB blobs (`314` archive files, SHA-256 manifest, secret redaction) | **`103.6 ms`–`120.4 ms`** (`155.6 KB` ZIP) |
| **50-Item Resumable Bulk Queue** | `maxConcurrency = 3`, continuous checkpoints, `600` messages | **`52.7 ms`–`55.9 ms`** (`maxConcurrent = 3`, `0` dropped) |
| **Production MV3 Bundle (`pnpm build`)** | Full WXT + Vite 8 + React 19 + Tailwind v4 Chrome MV3 output | **`589.25 kB` total**, **0 static `host_permissions`** |

---

## Quick Start

### Load Unpacked in Chrome / Brave / Edge / Arc

```bash
git clone https://github.com/abdulrahmanJAlabbed/ai-session-bridge.git
cd ai-session-bridge
pnpm install
pnpm build
```

1. Navigate to `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select `dist/chrome-mv3/`.
4. Click the **AI Session Bridge** toolbar icon to open the Side Panel.

### Run the Full Verification Suite

```bash
pnpm typecheck   # Strict TypeScript check
pnpm test        # 40 unit, integration, security & stress tests
pnpm build       # Production MV3 bundle
pnpm test:e2e    # Real Chromium unpacked MV3 E2E tests
pnpm zip         # Reproducible Chrome MV3 release ZIP
```

---

## Security & Honest Limitations

AI Session Bridge follows strict **least-privilege** and **honest-capability** engineering:

- **Zero static `host_permissions`:** Single-chat extraction uses user-gesture `activeTab`. Multi-tab/bulk host permissions are granted per-platform in Settings.
- **Zero credential collection or bypass:** Never collects cookies, bearer tokens, or passwords; never bypasses CAPTCHAs, paywalls, authentication walls, or rate limits.
- **Honest Chrome MV3 Voice Boundaries:** Chrome MV3 isolates extension content scripts from host WebRTC microphone tracks (`canInjectDirectWebRtcMic: false`). Output audio capture uses explicit user-activated `chrome.tabCapture` + Offscreen `MediaRecorder` with a mandatory persistent visible red recording indicator; spoken input uses explicit microphone permission, supported file upload, local EN/AR/TR transcription -> text submission, or user-supplied official realtime APIs.
- **Honest Attachment Recovery:** If a platform's signed attachment URL has expired or is blocked by CORS/auth, the archive explicitly records `file_unavailable` / `access_denied` / `metadata_only` instead of silently omitting files.

See [SECURITY.md](SECURITY.md), [PRIVACY.md](PRIVACY.md), and [docs/CAPABILITY_MATRIX.md](docs/CAPABILITY_MATRIX.md) for complete technical details.

---

## Documentation

- [User Guide](docs/USER_GUIDE.md)
- [Platform Capability Matrix (All 19 Platforms + Fallback)](docs/CAPABILITY_MATRIX.md)
- [Normalized Archive & Data Schema v1.0.0](docs/DATA_SCHEMA.md)
- [Research, Competitor Teardown & Architectural Decisions](docs/RESEARCH_AND_COMPETITORS.md)
- [Adapter Development Guide](docs/ADAPTER_DEVELOPMENT.md)
- [Optional Brain OS Integration Guide](docs/BRAIN_OS_INTEGRATION.md)
- [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md) · [Privacy Policy](PRIVACY.md) · [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md)

## License

MIT License — see [LICENSE](LICENSE).
