# Phase 0 — Competitor Reverse Engineering, Naming Audit, Policy Analysis & Technical Architecture Research

> **Project:** AI Session Bridge (`ai-session-bridge`)
> **Research Date:** 2026-12-07
> **Scope:** Independent source-code architecture study of open-source AI chat exporters, web archivers, Chrome MV3 frameworks, browser automation libraries, audio/voice APIs, and platform Terms of Service / Chrome Web Store review constraints.

---

## 1. Naming Conflict & Namespace Audit

Before committing to a final public identity, GitHub and Chrome Web Store namespaces were audited on `2026-12-07`:

- **GitHub (`gh search repos "ai-session-bridge"`):**
  - `bakhtiersizhaev/ai-session-bridge` (8 stars, MIT) — CLI converter between OpenAI Codex CLI and Anthropic Claude Code CLI JSONL sessions.
  - `frknyldz/ai-session-bridge` (5 stars, MIT) — Python MCP CLI for reading VS Code Copilot / Cursor / Rovodev local workspace chat history.
  - Related projects in adjacent spaces: `noelschwarz/coral` (29 stars, Apache-2.0, local browser session bridge), `729-chazi/web-ai-local-mcp` (31 stars, MIT, Web AI MCP bridge).
- **Chrome Web Store:** No published Chrome MV3 universal AI archive/bridge extension claims `"AI Session Bridge"`.
- **Decision:** Keep repository slug **`ai-session-bridge`** (distinctly scoped under our GitHub namespace) and user-facing product name **AI Session Bridge** — clearly differentiated as a **Local-First Universal Chrome MV3 Extension & Normalized Archive Engine** rather than a CLI-only JSONL converter.

---

## 2. Source-Level Competitor Reverse Engineering & Architectural Matrix

The following open-source repositories and libraries were inspected at the **source-tree and implementation level** (strictly honoring all licenses; zero code copied from copyleft AGPL/GPL projects):

| Project / Library | License | Architecture & Verified Implementation Mechanisms | Reuse / Adapt / Replace / Reject | Rationale |
|---|---|---|---|---|
| **`wxt-dev/wxt`** | **MIT** | Vite-native MV3 framework (`~9.5k+` stars, actively maintained in 2025/2026), file-based entrypoints (`background`, `content`, `sidepanel`, `offscreen`), strict TypeScript, Chrome/Firefox/Edge multi-browser target, HMR. | **REUSE** | Clear active industry standard for MV3; beats stagnant Plasmo and removes manual Vite boilerplate. |
| **`Plasmo`** | MIT | Parcel-based extension framework (`@plasmohq/*`). Stalled maintenance in 2025/2026 with lagging bundler updates. | **REJECT** | Maintenance bottleneck & bundler lock-in risk for a new public OSS project. |
| **`CRXJS`** | MIT | Community-revived Vite plugin (`v2.0`) using explicit `manifest.json`. | **REJECT (in favor of WXT)** | Good lightweight option, but WXT provides stronger multi-entrypoint MV3 (`sidePanel`, `offscreen`, `options`, multi-content-script) ergonomics & reproducible ZIP packaging out of the box. |
| **`pionxzh/chatgpt-exporter`** | **MIT** | TypeScript userscript (`src/api.ts`, `src/utils/canvas.ts`, `src/utils/citations.ts`, `src/utils/imageCache.ts`, `scripts/sanitize-conversation.mjs`). Preserves ChatGPT `ContentReference` citations (`grouped_webpages`, `sources_footnote`), Canvas replay, temporary/shared chat detection, and sanitized fixtures. Uses internal `/backend-api` with `ApiSession.accessToken`. | **ADAPT CONCEPTS (Clean-Room)** | Adopt citation preservation, Canvas document separation, and fixture sanitization pattern. **REJECT** reading/storing `accessToken` or undocumented `/backend-api` scraping to respect ToS & security rules. |
| **`Covai-Labs/ace`** (ACE by Covai Labs) | **AGPL-3.0** *(copyleft — study only, ZERO code copy)* | Clean modular JS architecture: `content/formatters/{markdown,json,html,doc,text,continuation}.js`, `content/transfer/{injector,platform-inputs,records,targets}.js`, `content/utils/{batch-exporter,sanitizer,filename,image-inliner,strip-thinking}.js`. Uses ordered per-platform visible/editable composer selector chains (ProseMirror, Tiptap, Quill, Lexical, textarea). | **STUDY CONCEPTS ONLY (Clean-Room TypeScript)** | Strong proof of modular formatter + transfer architecture and rich-editor detection (`ProseMirror` / `Tiptap` / `Quill` / `Lexical`). Zero AGPL code reused. |
| **`nathanspear/ChatVault-Exporter-Chrome-Extension`** | Open Source | MV3 extension (`background.js`, `content.js`, `offscreen.js`, `attachment-url-allowlist.js`, `filename-builder.js`, `jszip.min.js`). Implements explicit HTTPS hostname allowlist for attachment downloads (preventing SSRF/credentialed arbitrary-host fetches!), column-reverse scroller detection for Claude (`scrollTop < 0`), progressive scroll loading with stability checks, and safe filename unit tests. | **ADAPT SECURITY & SCROLL PATTERNS (Clean-Room)** | Host-allowlisted attachment fetching, reversed-scroll container detection, and unit-tested filename sanitization are high-value engineering patterns. Replace monolithic `content.js` + `JSZip` with typed adapter plugins + streaming `fflate`. |
| **`gildas-lormeau/SingleFile`** | **AGPL-3.0** *(study only)* | Complete DOM + Shadow DOM + resource serialization into self-contained HTML archives. | **STUDY CONCEPTS ONLY** | Demonstrates why Shadow DOM traversal and inline asset accounting matter; too heavy for structured LLM conversation archives. |
| **`noelschwarz/coral`** | **Apache-2.0** | Audited local browser session bridge with explicit `THREAT_MODEL.md`, constant-time bearer tokens, per-site/per-action policy checks, and fail-closed audit logs. | **ADAPT THREAT MODEL CONCEPTS** | Aligns closely with our scoped, token-authenticated, user-authorized Brain OS loopback/Native Messaging bridge. |
| **`Browser Use` / `Stagehand` / `Playwright` / `Puppeteer` / CDP** | MIT / Apache-2.0 | Full external browser automation frameworks relying on Chrome DevTools Protocol (CDP). | **REUSE PLAYWRIGHT FOR TESTING ONLY; REJECT CDP FOR RUNTIME** | Chrome refuses remote debugging on main user profiles, and CDP exposes the entire browser session to any local caller. Use Playwright solely in automated E2E CI against unpacked extension builds; use MV3 `activeTab` + `optional_host_permissions` at runtime. |
| **`fflate`** vs **`JSZip`** | **MIT** | `fflate` (~8 KB gz) supports streaming ZIP generation and `ZipPassThrough` (store mode, zero wasted CPU on already-compressed PNG/MP4/PDF/ZIP files). `JSZip` buffers full archives in JS heap. | **REUSE `fflate`; REJECT `JSZip`** | Prevents Chrome MV3 service worker / offscreen OOM crashes on large media-rich exports. |
| **`turndown` + GFM** / **`marked`** | **MIT** | Deterministic DOM-to-Markdown conversion with fenced code-block language preservation, table rules, math (`KaTeX`/`MathJax`) handling, and XSS-safe rendering. | **REUSE `turndown` (or custom deterministic DOM→AST→Markdown serializer)** | Custom AST-first DOM→ContentBlock serializer guarantees lossless fidelity for code blocks, math, tables, citations, and branches across BOTH JSON and Markdown exports! |
| **`IndexedDB` + `OPFS`** | Web Standards | IndexedDB excels at indexed structured metadata/search (`conversations`, `messages`, `projects`, `jobs`, `blobs` metadata); OPFS (`navigator.storage.getDirectory()`) handles large binary attachments (PDFs, images, video, audio) sequentially without IndexedDB serialization stalls. | **REUSE BOTH (Split Architecture)** | Metadata + FTS token index in IndexedDB; content-addressable SHA-256 binary blobs in OPFS (with graceful in-memory/IndexedDB fallback in test/restricted contexts). |

---

## 3. Compliance, Platform ToS & Chrome Web Store Policy Boundaries

Research across Chrome Web Store MV3 guidelines and OpenAI, Anthropic, Google, and xAI Terms of Service establishes strict non-negotiable architectural boundaries:

1. **Zero Unauthorized Scraping or Anti-Bot Bypass:**
   - Never bypass Cloudflare Turnstile, CAPTCHA, paywalls, rate limits, or account tiers.
   - Never extract, store, or transmit session cookies, OAuth bearer tokens, or passwords.
   - Never run stealth headless automation or hidden background harvesting.
2. **User-Initiated Local Data Portability + Official Exports First:**
   - Support **official platform export archives** (`ChatGPT` `conversations.json`, `Claude` `conversations.json` + `projects.json`, `Gemini` Takeout, generic JSON/JSONL) as a first-class zero-DOM ingestion path!
   - Live browser extraction operates **strictly on user-initiated action** inside the user's own already-authenticated tab, with visible progress/status indicators and immediate cancel/pause controls.
3. **Chrome Web Store Least-Privilege Manifest V3:**
   - Static `permissions` kept minimal: `sidePanel`, `storage`, `downloads`, `activeTab`, `scripting`, `alarms`, `offscreen`.
   - **`optional_permissions`:** `tabCapture`, `nativeMessaging`, `tabs` (requested strictly when the user opts into voice capture, Native Messaging, or multi-tab bulk sync).
   - **`optional_host_permissions`:** Per-platform explicit domain list (NEVER blanket `<all_urls>` by default!).
   - **`offscreen` Compliance:** Created strictly on-demand with CWS-approved reasons (`USER_MEDIA`, `BLOBS`, `CLIPBOARD`) and closed immediately when the operation finishes.
   - **Zero Remote Code & Zero Default Telemetry:** All logic is statically bundled in the MV3 package; zero external analytics or cloud sync unless explicitly triggered by the user.

---

## 4. Technical Feasibility Study: Native Voice & Audio Interoperability

Independent analysis of Chrome MV3 security boundaries vs AI platform voice surfaces:

| Capability | Technical Feasibility in Chrome MV3 | Exact Mechanism & Honest Limitation |
|---|---|---|
| **Capture spoken AI output from active tab** | **Supported (User-Activated)** | `chrome.tabCapture.getMediaStreamId()` (requires explicit user gesture + optional `tabCapture` permission) → passed to `offscreen` document (`reason: USER_MEDIA`) → `MediaRecorder` (`audio/webm;codecs=opus`) + loopback `AudioContext.destination` so user still hears playback! |
| **Record user's authorized microphone** | **Supported (Explicit Permission & Visible Indicator)** | `navigator.mediaDevices.getUserMedia({ audio: true })` inside Side Panel or permission-granted extension page; NEVER silent; always displays visible red recording badge + elapsed timer + stop control. |
| **Inject programmatic audio directly into ChatGPT Voice / Gemini Live / Grok Voice WebRTC mic track** | **Restricted / Unsupported without Fragile Page Hooks** | Content scripts run in an isolated world and cannot legally/reliably replace another origin's live `RTCPeerConnection` microphone sender without invasive MAIN-world `getUserMedia` monkey-patching (fragile, violates platform expectations, rejected here). |
| **Legitimate Alternative 1: Audio File Upload** | **Platform-Dependent** | Supported on platforms whose composer accepts audio attachments (e.g., Gemini, Google AI Studio, NotebookLM). |
| **Legitimate Alternative 2: Official Realtime / Voice APIs** | **Supported (User's Own API Key)** | Optional user-configured official OpenAI Realtime / Gemini Live API transport (clearly labeled separate from consumer web UI). |
| **Legitimate Alternative 3: Local STT → Text Submission → Optional Local TTS / Tab Audio Capture** | **Fully Supported (Multilingual EN/AR/TR)** | Record authorized user audio → transcribe locally via Brain OS `faster-whisper` (or Web Speech API fallback) → submit user-approved text → capture native tab audio OR synthesize clearly-labeled local TTS (`voiceOrigin: "platform_native" | "local_tts"`). |

---

## 5. Selected Technology Stack & Clean Modular Architecture

- **Framework:** WXT (`wxt`, MIT) + TypeScript 5 (`strict: true`) + Vite
- **UI:** React 19 + Tailwind CSS v4 + `@phosphor-icons/react` (linear/editorial obsidian & slate workbench palette — zero AI-purple slop, accessible WCAG AA contrast, `prefers-reduced-motion`, crisp `tabular-nums` job metrics)
- **Archive & Formatting:** `fflate` (streaming ZIP + `ZipPassThrough`), custom lossless `DOM -> NormalizedContentBlock[] -> Markdown / HTML / JSON / JSONL / Plaintext / CSV / DOCX-compatible XML` pipeline with `SHA-256` content-addressable blob store
- **Local Storage:** IndexedDB (structured catalog, search index, jobs, checkpoints, provenance) + OPFS (content-addressable binary attachments/media)
- **Testing:** Vitest (unit, schema, security, sanitization, virtualization, adapter fixtures, archive integrity, interaction state machines) + Playwright Chromium MV3 E2E (loading actual built unpacked `dist/` extension in real Chromium against sanitized multi-platform DOM harnesses!)
- **Brain OS Interoperability:** Versioned **Normalized Session Archive v1.0.0** + authenticated loopback (`127.0.0.1:11436`, `X-Brain-Token`, extension-origin allowlist) + Chrome Native Messaging manifest protocol (`com.brain_os.session_bridge`) with strict per-platform/per-operation user permission toggles.
