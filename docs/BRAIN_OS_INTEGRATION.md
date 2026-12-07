# Optional Brain OS Integration Guide

AI Session Bridge works **100% standalone** without Brain OS or any external backend.

If you also run **Brain OS** locally, AI Session Bridge can optionally feed archived conversations, project specs, and generated artifacts directly into Brain OS's local knowledge graph, semantic recall, and L0 -> L1 -> L2 memory pipeline — under strict least-privilege isolation.

## Two Integration Modes

### 1. Offline Archive Import (Zero Network Permissions Required)
Export any conversation or bulk workspace as a `.zip` archive from the Side Panel **Extract** tab, then ingest it into Brain OS from your terminal:

```bash
brain import-chats /path/to/ai-session-bridge-export.zip
```

Brain OS's native v1.0.0 importer:
- Verifies `checksums.sha256` across every entry in the ZIP fail-closed.
- Rejects Zip-Slip traversal paths and zip-bomb payloads before extraction.
- Parses structured `ContentBlock[]` (code blocks, tables, math, thinking), attached `artifacts` revisions, and `citations` across ChatGPT, Claude, Gemini, Grok, and all other supported platforms.
- Auto-routes conversations to matching registered projects (or `--project <slug>`), scrubs secrets, enforces protected-repo isolation, and indexes everything for `brain mind recall`.

### 2. Live Local Bridge (Opt-In, Disabled by Default)
Open **Settings -> Optional Brain OS Local Bridge** to enable either:

- **Loopback HTTP (`http://127.0.0.1:11436`)**
  - Start Brain OS's local capture listener: `brain capture serve`
  - Copy the per-user `X-Brain-Token` from `~/.config/brain-os/capture.token` into AI Session Bridge Settings.
  - Strictly restricted to `http://127.0.0.1:<port>` (`port >= 1024`). Any remote host, `0.0.0.0`, or non-loopback URL is rejected client-side.
- **Chrome Native Messaging (`com.brain_os.session_bridge`)**
  - Uses Chrome's native stdio host manifest bound strictly to your extension's `allowed_origins`.
  - Generate the manifest template directly in the Options UI.

## Granular Permission Separation

Enabling the bridge **never** grants blanket access. Every capability has an independent opt-in toggle (all `false` by default):

| Scope Flag | Default | Governs |
|---|---|---|
| `enableExtraction` | `false` | Sending extracted conversations to local Brain OS |
| `enableFileExport` | `false` | Including file/artifact payloads in bridge sync |
| `enablePersonalDataSharing` | `false` | Allowing non-redacted personal context |
| `enableExternalTransfer` | `false` | Allowing Brain OS to initiate cross-platform transfers |
| `enableVoiceInterop` | `false` | Sharing locally captured audio/transcripts |
| `enablePromptInjection` | `false` | Allowing Brain OS to pre-fill prompts (always requires explicit UI authorization) |

Additionally, `allowedPlatforms` restricts sync to only the AI platforms you explicitly whitelist, and any conversation tagged with protected/confidential markers is blocked fail-closed.
