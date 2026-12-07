# User Guide

## Installing the Unpacked Chrome MV3 Extension

1. Clone this repository or download a release ZIP from **GitHub Releases**.
2. If building from source:
   ```bash
   pnpm install
   pnpm build
   ```
3. Open `chrome://extensions` in Google Chrome, Brave, Arc, or Edge.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and choose the `dist/chrome-mv3/` directory.
6. Pin **AI Session Bridge** in your toolbar and click its icon to open the **Side Panel**.

## Core Workflows

### 1. Extracting Your Current AI Conversation
1. Open any conversation on ChatGPT, Claude, Gemini, Grok, DeepSeek, Perplexity, or any of the 19 supported platforms.
2. Click **Extract Current Chat** on the Side Panel **Home** tab.
3. Because extraction uses Chrome's `activeTab` permission on click, **zero upfront host permissions** are required for single-chat capture.
4. For long virtualized chats, the harvester scrolls upward smoothly to capture unmounted history, deduplicates messages, restores your original scroll position, and displays an honest completeness status (`complete`, `partial`, or `unverified`).

### 2. Importing Official Platform Exports
1. Open the **Extract** tab and use **Import Official Export**.
2. Select a ChatGPT `conversations.json`, Claude `conversations.json`, Gemini Takeout JSON, or an AI Session Bridge v1.0.0 JSON export.
3. Imported conversations are normalized, validated, and saved directly into your local IndexedDB library.

### 3. Exporting Archives (8 Formats)
Open the **Extract** tab (or click **Export** on any conversation in **Library**):
- **Complete ZIP (`.zip`):** Full directory hierarchy (`manifest.json`, `sources.json`, `export-report.json`, `checksums.sha256`, `blobs/`, `projects/.../conversation.{json,md}`, `messages.jsonl`, `branches.json`, `citations.json`, and versioned `artifacts/`).
- **Markdown (`.md`), JSON (`.json`), JSONL (`.jsonl`), XSS-Safe HTML (`.html`), WordprocessingML (`.document.xml`), CSV (`.csv`), Plain Text (`.txt`).**
- Keep **Automatically redact API keys, JWTs & private keys** checked (enabled by default) before sharing archives externally.

### 4. Searching & Organizing Your Local Library
- Open the **Library** tab to search across titles, message text, code blocks, and artifacts, filter by platform, or toggle **Artifacts only**.
- All data stays locally inside browser IndexedDB + OPFS.

### 5. Cross-Platform Conversation Transfer
1. Select a saved conversation in **Library**, then open the **Bridge** tab.
2. Choose a destination platform (`ChatGPT`, `Claude`, `Gemini`, `Grok`, etc.) and packaging mode:
   - **Full:** Complete lossless transcript.
   - **Context-Efficient:** Structured summary preserving decisions, code, and recent turns within tighter context budgets.
   - **Selected:** Only highlighted/selected message turns.
   - **Project:** Bundles project instructions, files, and related conversations.
3. Review the mandatory **Pre-Transfer Disclosure** (destination platform, message/artifact counts, secrets scrubbed) before loading into the prompt editor.

### 6. Honest Tab Audio Capture
- On the **Bridge** tab under **Voice & Tab Audio**, select your language mode (`EN`, `AR`, `TR`, or `Auto EN/AR/TR`).
- Grant optional `tabCapture` permission in **Settings** only if you want to record active AI tab output audio locally.
- Whenever audio recording is active, a persistent red **Recording tab audio (local only)** banner with a one-click **Stop** button is always visible.
- Note: Chrome MV3 intentionally isolates extension content scripts from host WebRTC microphone streams — AI Session Bridge never injects stealth mic hooks.

### 7. Diagnostics When a Website Changes Its UI
Click **Diagnose** on the **Home** tab to run a read-only selector health check. The resulting `AdapterDiagnosticReport` contains zero conversation text and can be attached to a GitHub issue to help fix platform DOM drift.
