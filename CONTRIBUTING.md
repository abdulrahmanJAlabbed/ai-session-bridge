# Contributing to AI Session Bridge

Thank you for helping make AI conversations, projects, and generated artifacts genuinely portable and user-owned.

## Prerequisites

- **Node.js** `>= 22.x`
- **pnpm** `>= 10.x`
- **Google Chrome** or **Chromium** (for unpacked MV3 testing and Playwright E2E)

## Local Development

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

Load the unpacked Chrome Manifest V3 extension from `dist/chrome-mv3/`:
1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select `dist/chrome-mv3/`

Run real Chromium MV3 end-to-end tests:

```bash
pnpm test:e2e
```

## Adding or Updating a Platform Adapter

See [docs/ADAPTER_DEVELOPMENT.md](docs/ADAPTER_DEVELOPMENT.md) for the complete adapter interface (`PlatformAdapter`), capability registry rules (`src/core/capabilities/registry.ts`), and sanitized DOM fixture testing requirements.

Every adapter PR **must**:
1. Declare honest, explicit capability states (`supported`, `partial`, `best_effort`, `experimental`, `unsupported`, `requires_user_action`) in `src/core/capabilities/registry.ts`.
2. Update `docs/CAPABILITY_MATRIX.md` to match the code registry.
3. Include sanitized HTML/JSON fixture tests under `tests/unit/` proving `validateConversation()` (strict Zod schema) passes cleanly.
4. Implement `diagnose(doc)` returning a sanitized `AdapterDiagnosticReport` (no user content, no tokens, no PII).
5. Preserve virtualized DOM stability (re-query live DOM nodes inside `collectVisible()` rather than closing over stale `NodeList` snapshots).

## Non-Negotiable Safety & Ethics Rules

Pull requests will **not** be accepted if they:
- Add static `<all_urls>` or broad upfront `host_permissions` to `wxt.config.ts`.
- Collect, store, export, or transmit session cookies, bearer tokens, passwords, or private account credentials.
- Attempt to bypass CAPTCHAs, anti-bot gates, paywalls, authentication boundaries, or rate limits.
- Inject stealth hooks into `getUserMedia` / WebRTC streams or record audio without an explicit visible user indicator.
- Include personal AI chat exports, real credentials, or proprietary/private fixtures in tests or commits.

## Commit & PR Checklist

- [ ] `pnpm typecheck` passes with 0 errors
- [ ] `pnpm test` passes all unit, integration, and security suites
- [ ] `pnpm build` succeeds cleanly with 0 static `host_permissions` in `dist/chrome-mv3/manifest.json`
- [ ] `pnpm test:e2e` passes in real Chromium MV3
- [ ] No real user exports, tokens, or local machine paths appear in diffs
