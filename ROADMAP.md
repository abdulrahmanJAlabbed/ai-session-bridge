# Roadmap

## v0.1.0 — Foundation & Universal Interoperability (Shipped)
- [x] Least-privilege Chrome MV3 extension with zero static `host_permissions`
- [x] Unified v1.0.0 schema, Zod validators, and SHA-256 ZIP archive specification
- [x] Progressive virtualized transcript harvesting (top-down & `column-reverse`)
- [x] 19 named AI platform adapters + Generic fallback + official export importers (ChatGPT, Claude, Gemini)
- [x] Local-first IndexedDB + OPFS library & resumable bounded-concurrency bulk extraction queue
- [x] User-authorized idempotent interaction state machine & 4-mode cross-platform transfer with disclosure
- [x] Honest MV3 tab audio capture (`tabCapture` + Offscreen `MediaRecorder` + visible banner)
- [x] Optional scoped Brain OS loopback HTTP + Native Messaging bridge
- [x] Unit, security, stress-perf, and real Chromium MV3 Playwright E2E test suites

## v0.2.0 — Cross-Browser Parity & Deep Artifact Diffing (Planned)
- [ ] Verified Firefox MV3 (`pnpm build:firefox`) packaging and automated Firefox E2E smoke tests
- [ ] Visual side-by-side artifact revision diff viewer in Side Panel Library
- [ ] Incremental delta-sync cursors per platform sidebar with automated conflict resolution
- [ ] Community adapter selector test harness (JSON-driven selector smoke suite for rapid DOM drift fixes)
- [ ] Optional client-side encrypted archive export (WebCrypto AES-256-GCM with user passphrase)

## v0.3.0 — Ecosystem Integrations & Local Multimodal Workflows (Exploring)
- [ ] Pluggable local export targets (Obsidian Vault folder sync via File System Access API, Logseq, Notion Markdown bundle)
- [ ] Local WebGPU / WASM optional transcription helper for captured tab audio (strictly opt-in, zero cloud upload)
- [ ] Multi-conversation project synthesis templates for cross-platform handoffs
- [ ] Chrome Web Store & Mozilla Add-ons (AMO) automated release publishing pipeline
