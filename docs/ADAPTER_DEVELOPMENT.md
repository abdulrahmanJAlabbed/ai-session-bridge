# Adapter Development Guide

AI Session Bridge uses a strict adapter contract (`src/core/adapters/types.ts`) so new platforms can be added cleanly without duplicating parsing, virtualized scrolling, schema validation, or security logic.

## Architecture Layers

1. **Capability Registry (`src/core/capabilities/registry.ts`)**
   - Every platform declares an immutable `PlatformCapabilityDescriptor` with honest capability levels (`supported`, `partial`, `best_effort`, `experimental`, `unsupported`, `requires_user_action`), `matchHosts`, `optionalHostPermissions`, `allowedAttachmentHosts`, and `surfaces`.
2. **Core Extraction Primitives (`src/core/extraction/`)**
   - `dom-parser.ts`: Converts DOM fragments into typed `ContentBlock[]` (code + language, HTML tables, KaTeX/MathJax LaTeX, headings, lists, quotes, visible thinking, citations, sanitized filenames).
   - `virtual-scroller.ts`: Progressive virtualized transcript harvester supporting both top-down and `column-reverse` (negative `scrollTop`) containers, deduplication, cancellation, and scroll restoration.
3. **Platform Adapter (`src/core/adapters/<platform>.ts`)**
   - Implements `PlatformAdapter`:
     - `matches(url, doc)`
     - `detectSurface(url, doc)`
     - `discoverConversations(doc, url)`
     - `discoverProjects(doc, url)`
     - `extractConversation(ctx)` -> returns a strictly Zod-validated `NormalizedConversation`
     - `runDiagnostics(doc, url)` -> returns a sanitized `AdapterDiagnosticReport` (zero user text)
     - Optional `locatePromptInput(doc)` & `locateSubmitButton(doc)` for user-authorized interaction.

## Declarative vs Deep Adapters

- **Deep Adapters (Priority 1 — ChatGPT, Claude, Gemini, Grok):** Hand-crafted adapters with surface detection (Canvas, Artifacts, Projects, Gems), branch graph extraction, and official export JSON importers (`importChatGptOfficialExport`, `importClaudeOfficialExport`, `importGeminiTakeoutExport`).
- **Declarative Adapters (Priority 2 & 3 — 15 platforms + Generic fallback):** Configured via `createDeclarativeAdapter()` in `src/core/adapters/declarative-adapter.ts` using multi-tier selector cascades (`primary`, `fallback`, `structural`) so DOM drift degrades gracefully instead of crashing.

## Critical Implementation Rules

1. **Always Re-Query Live DOM Inside `collectVisible()`:**
   Never capture `const nodes = doc.querySelectorAll(...)` outside `harvestVirtualizedConversation`'s `collectVisible` callback. Virtualized lists dynamically mount and unmount DOM nodes during scrolling — stale `NodeList` closures miss newly rendered history.
2. **Never Falsely Report `completeness: "complete"`:**
   If no scrollable container exists or `maxIterations` hits its ceiling before reaching the transcript start, emit `'partial'` or `'unverified'` with a clear warning in `extractionReport.warnings`.
3. **Validate Every Output Through Strict Zod:**
   Pass extracted conversations through `validateConversation()` (`src/core/schema/validators.ts`) in your unit tests — never bypass type safety with `as any`.
4. **Sanitized Fixtures Only:**
   Every adapter test under `tests/unit/` must use synthetic, non-personal DOM/JSON fixtures. Never commit real personal conversations or auth tokens.
