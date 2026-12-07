# Security Policy

## Threat Model & Core Security Invariants

AI Session Bridge handles sensitive user-authored conversations, source code, and attachments across third-party web applications. The extension is engineered fail-closed around the following invariants:

1. **Zero Static `host_permissions` (Least Privilege MV3)**
   - Built `manifest.json` contains **zero** static `host_permissions` and never requests `<all_urls>`.
   - Single-click current-tab extraction uses Chrome's user-gesture `activeTab` + programmatic `scripting.executeScript`.
   - Multi-tab discovery, bulk extraction, tab audio capture (`tabCapture`), and local Native Messaging (`nativeMessaging`) are strictly opt-in via `optional_permissions` / `optional_host_permissions`.
2. **Strict Extension Content Security Policy**
   - `script-src 'self'; object-src 'self';` — zero remote code execution, zero `eval` in extension pages, zero external CDN scripts or fonts.
3. **Zero Credential Harvesting & Zero Access-Control Bypass**
   - Never reads or exports `document.cookie`, `Authorization` headers, OAuth/session tokens, or passwords.
   - Never bypasses CAPTCHAs, anti-bot challenges, authentication walls, paywalls, or platform rate limits.
4. **Prompt Injection & Unicode Concealment Defenses**
   - Strips invisible Unicode Tag characters (`U+E0000`–`U+E007F`), BiDi overrides (`U+202A`–`U+202E`, `U+2066`–`U+2069`), and zero-width concealment glyphs before archiving or cross-platform transfer (`src/core/archive/security.ts`).
   - Built-in secret redaction scrubs common API keys, Bearer/JWT tokens, and PEM private keys before export or transfer when enabled (default: ON).
5. **Archive Integrity & Injection Protection**
   - **Zip-Slip guard:** `isSafeArchiveRelativePath()` rejects absolute paths, `..` traversal, Windows drive prefixes, UNC paths (`\\`), backslashes, and control bytes before writing any ZIP entry.
   - **XSS-safe HTML & XML:** Standalone HTML and DOCX WordprocessingML formatters strictly escape untrusted markup and disallow `javascript:`/`data:` URLs.
   - **SSRF / Host Allowlist:** Binary attachment downloads validate HTTPS origin against per-platform `allowedAttachmentHosts` (`isAllowedAttachmentUrlForPlatform`).
   - **SHA-256 Integrity:** Every exported ZIP archive includes `checksums.sha256` covering all archive entries and content-addressable blobs.
6. **Optional Local Bridge Isolation (Brain OS)**
   - Disabled by default (`enabled: false`).
   - Loopback HTTP transport accepts strictly `http://127.0.0.1:<port>` (`port >= 1024`) with per-user `X-Brain-Token` authentication and separate per-capability opt-in toggles (`enableExtraction`, `enableFileExport`, `enablePersonalDataSharing`, `enableExternalTransfer`, `enableVoiceInterop`, `enablePromptInjection` — all default `false`).
   - Native Messaging manifests bind strictly to `allowed_origins` for the exact installed extension ID.

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities. Instead:
- Use GitHub's private **Security Advisories** feature ("Report a vulnerability") on this repository.
- Include reproduction steps, affected component (`src/core/...` or `src/entrypoints/...`), and impact assessment.

We aim to acknowledge reports within 48 hours and ship fixes promptly with regression tests under `tests/security/`.
