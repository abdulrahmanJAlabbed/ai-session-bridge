# Privacy Policy

**Effective Date:** December 2026  
**Project:** AI Session Bridge (Open-Source Chrome Manifest V3 Extension)

## Plain-Language Summary

**AI Session Bridge is 100% local-first.** We do not operate any backend servers, analytics endpoints, crash reporters, or cloud accounts. Your conversations, files, artifacts, and audio recordings stay strictly on your own computer unless **you** explicitly choose to export them, transfer them to another AI tab, or enable an optional local bridge (such as Brain OS on `127.0.0.1`).

## What Data the Extension Accesses

Only when you explicitly initiate an action (clicking **Extract Current Chat**, importing an official export file, running a bulk job, starting tab audio capture, or confirming a cross-platform transfer):

- **Conversation Content & Structure:** Visible messages, headings, code blocks, tables, math formulas, citations, artifacts, and attachment metadata from the AI web page you chose to extract.
- **Locally Stored Library:** Saved exclusively inside your browser's local IndexedDB and Origin Private File System (OPFS).
- **Optional Audio Capture:** Captured only when you click **Start Tab Audio Capture** (with a persistent visible red recording indicator). Saved strictly locally; never uploaded anywhere.

## What Data We Never Collect

- **Zero telemetry, analytics, or usage tracking.**
- **Zero cookies, passwords, session tokens, or login credentials.**
- **Zero background scraping** of unrelated websites or tabs you have not opted into.
- **Zero third-party advertising, data brokers, or remote AI model calls** made by the extension itself.

## Optional Local Integrations & Cross-Platform Transfer

- **Cross-Platform Transfer:** Before transferring a conversation to another AI platform, AI Session Bridge displays an explicit **Pre-Transfer Disclosure** summarizing the destination platform, character count, redaction status, and any sensitive-source blocks. Transfer never executes silently.
- **Optional Brain OS Bridge:** Completely disabled by default. If you manually enable it in Settings, data flows only over loopback (`127.0.0.1`) or Chrome Native Messaging to your own local machine, governed by granular per-capability toggles and an explicit platform allowlist.

## Your Controls & Data Deletion

- **Secret Redaction:** Enabled by default before export or transfer to redact API keys, JWTs, and private keys.
- **Instant Deletion:** Open **Settings -> Clear Local Library** at any time to permanently erase all locally archived conversations, blobs, and checkpoints.
- **Permission Revocation:** Revoke any optional host permission, `tabCapture`, or `nativeMessaging` grant at any time directly inside the Settings page or Chrome's extension settings.
