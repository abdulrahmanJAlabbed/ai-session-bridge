# AI Session Bridge — Live Platform & Surface Capability Matrix

> **Honesty Policy:** AI Session Bridge NEVER advertises universal functionality where a platform restricts or does not expose a capability. Every platform and product surface is classified independently and separates **fixture-verified** behavior from **live-website-verified** behavior.
> **Last Updated:** 2026-12-07 | **Schema Version:** `1.0.0`

## Status Legend

- **Fully supported** — End-to-end implemented and verified.
- **Partially supported** — Core flow works; advanced sub-surfaces or edge cases limited.
- **Supported through official export/API** — Best reliability via the provider's official export archive or official API.
- **Supported through permitted browser interaction** — Works via user-initiated interaction on the user's open, authenticated browser tab.
- **Requires user interaction** — Requires explicit user click, file picker confirmation, or activation gesture.
- **Experimental** — Adapter implemented against documented DOM structure; subject to upstream layout churn.
- **Restricted by platform** — Platform ToS, sandbox isolation, or anti-automation controls restrict this action.
- **Unsupported** — Platform does not expose this feature.
- **Not yet tested** — Adapter registered/implemented against fixtures; live authenticated account run pending.

---

## Priority 1 Platforms & Surfaces

| Platform & Surface | Conversation Extraction | Virtualized History Scroll | Projects / Workspaces | Artifacts / Canvas / Code | Original File Attachments | Prompt & File Interaction | Native Voice / Audio | Verification Level |
|---|---|---|---|---|---|---|---|---|
| **ChatGPT — Standard Chats** (`chatgpt.com`, `chat.openai.com`) | Supported through permitted browser interaction + Supported through official export/API (`conversations.json`) | Supported through permitted browser interaction (progressive upward collector + dedup) | Partially supported (sidebar project discovery) | Supported through permitted browser interaction (fenced code, tables, LaTeX, citations, Canvas panel) | Partially supported (allowlisted `oaiusercontent.com` / visible download links; expired links flagged honestly) | Requires user interaction (ProseMirror composer + file input + stop-button completion state machine) | Partially supported (tab audio capture + transcript extract; direct WebRTC injection Restricted by platform) | **Fixture-verified** (live account run pending user session) |
| **ChatGPT — Projects, Canvas, Codex** | Partially supported | Partially supported | Partially supported (project metadata + instructions when open) | Supported through permitted browser interaction (Canvas document/code extraction) | Partially supported | Requires user interaction | Unsupported on Codex / Canvas | **Fixture-verified** |
| **Claude — Standard Chats** (`claude.ai`) | Supported through permitted browser interaction + Supported through official export/API (`conversations.json`) | Supported through permitted browser interaction (handles both top-down & column-reverse negative `scrollTop`) | Supported through permitted browser interaction + official export (`projects.json`) | Supported through permitted browser interaction (Artifacts panel: React/HTML/SVG/code/docs + version selector when exposed) | Partially supported (visible attachment cards & download links; honest fallback status if unavailable) | Requires user interaction (Tiptap/ProseMirror composer + attachment input + streaming detector) | Partially supported (audio output capture / local STT fallback) | **Fixture-verified** |
| **Claude — Projects, Artifacts, Design, Cowork** | Partially supported | Partially supported | Supported through permitted browser interaction (instructions + visible knowledge file list) | Supported through permitted browser interaction (Artifacts source + sandboxed preview; Design/Cowork Experimental) | Partially supported | Requires user interaction | Unsupported | **Fixture-verified** |
| **Google Gemini — Standard Chats** (`gemini.google.com`) | Supported through permitted browser interaction + Supported through official export/API (Google Takeout) | Supported through permitted browser interaction (`user-query` / `model-response` collector) | Partially supported (Gems context when visible) | Supported through permitted browser interaction (Canvas & code blocks) | Partially supported (visible image/media/doc links + Google Drive links marked metadata-only when cross-origin restricted) | Requires user interaction (`rich-textarea` Quill editor + upload control) | Partially supported (tab audio capture for Gemini Live + audio file upload where offered; WebRTC injection Restricted by platform) | **Fixture-verified** |
| **Grok — Standard Chats, Projects, Media** (`grok.com`, `x.com/i/grok`) | Supported through permitted browser interaction | Supported through permitted browser interaction | Experimental (Projects panel when visible) | Partially supported (code blocks, generated images, video download links when exposed) | Partially supported (honest status when signed URLs expire) | Requires user interaction (Tiptap/contenteditable composer) | Partially supported (tab audio capture; direct WebRTC injection Restricted by platform) | **Fixture-verified** |

---

## Priority 2 Platforms

| Platform | Domains | Conversation Extraction | Projects / Spaces | Artifacts & Attachments | Interaction | Native Voice | Verification Level |
|---|---|---|---|---|---|---|---|
| **DeepSeek** | `chat.deepseek.com` | Supported through permitted browser interaction + official export JSON | Unsupported | Partially supported (code blocks, thinking/reasoning blocks labeled cleanly, uploaded files) | Requires user interaction (`textarea`) | Unsupported | **Fixture-verified** |
| **Perplexity** | `perplexity.ai`, `www.perplexity.ai` | Supported through permitted browser interaction | Partially supported (Spaces metadata when open) | Supported through permitted browser interaction (structured citations & sources!) | Requires user interaction (Lexical editor) | Experimental (tab audio capture) | **Fixture-verified** |
| **Microsoft Copilot** | `copilot.microsoft.com`, `m365.cloud.microsoft` | Experimental | Restricted by platform (enterprise M365 DLP) | Partially supported | Requires user interaction (Lexical/contenteditable) | Experimental (tab audio capture) | **Fixture-verified** |
| **Qwen Chat** | `chat.qwen.ai` | Supported through permitted browser interaction | Experimental | Partially supported (artifacts, code, images) | Requires user interaction (`textarea`) | Unsupported | **Fixture-verified** |
| **Kimi** | `kimi.moonshot.cn`, `kimi.com` | Experimental | Unsupported | Partially supported (long-doc attachments metadata) | Requires user interaction | Unsupported | **Fixture-verified** |
| **Mistral Le Chat** | `chat.mistral.ai` | Supported through permitted browser interaction | Experimental | Partially supported (Canvas, code, citations) | Requires user interaction (ProseMirror) | Unsupported | **Fixture-verified** |
| **Poe** | `poe.com` | Experimental | Unsupported (bot-based) | Partially supported | Requires user interaction | Unsupported | **Fixture-verified** |
| **Google AI Studio** | `aistudio.google.com` | Supported through permitted browser interaction + Supported through official export/API (Drive JSON) | Partially supported (prompt library) | Partially supported (system instructions, multimodal inputs, audio/video files) | Requires user interaction | Partially supported (audio upload + Gemini API) | **Fixture-verified** |
| **Google NotebookLM** | `notebooklm.google.com` | Experimental | Partially supported (Notebooks & source lists) | Partially supported (Studio notes, Audio Overview download when exposed) | Requires user interaction | Partially supported (Audio Overview output download/capture) | **Fixture-verified** |

---

## Priority 3 Platforms

| Platform | Domains | Status | Notes |
|---|---|---|---|
| **Meta AI** | `meta.ai` | Experimental | Semantic message extraction + image links; Lexical composer (`Fixture-verified`). |
| **Z.ai** | `chat.z.ai` | Experimental | Standard message/code extraction + `textarea#chat-input` (`Fixture-verified`). |
| **HuggingChat** | `huggingface.co/chat` | Experimental | Open-source friendly DOM structure + Markdown export (`Fixture-verified`). |
| **OpenRouter Chat** | `openrouter.ai/chat` | Experimental | Multi-model chat room extraction with model badges preserved (`Fixture-verified`). |
| **You.com** | `you.com` | Experimental | Search-grounded chat + citation extraction (`Fixture-verified`). |
| **Phind** | `phind.com` | Experimental | Developer Q&A + code blocks + citations (`Fixture-verified`). |
| **Generic Fallback Adapter** | Any user-activated tab | Partially supported | Explicit user-only fallback (selected text / `<article>` / `<main>` heuristic) clearly marked `completeness: "partial"` and `platform: "generic"`. |
