# AI Session Bridge — Normalized Session Data Schema (`v1.0.0`)

## Design Goals

1. **Provider-Agnostic & Lossless:** Represents conversations, projects, branches, edited/regenerated messages, structured content blocks (Markdown, code blocks, math, tables, citations, tool calls, visible reasoning), original attachments, versioned artifacts, and media uniformly across all AI platforms — while preserving raw source-native metadata under `rawMeta`.
2. **Content-Addressable Deduplication:** Every binary attachment/media/artifact blob is hashed (`sha256`) and stored once inside `blobs/<sha256[0..2]>/<sha256>` (or OPFS locally), referenced by ID across any number of conversations without duplicating bytes.
3. **Explicit Recovery Honesty:** Every attachment and artifact carries an explicit `recoveryStatus`:
   - `original_recovered` — Original binary or source file verified by checksum
   - `reconstructed_from_text` — Reconstructed from visible rendered DOM text/code
   - `visual_capture_only` — Rendered screenshot/canvas snapshot (never mislabeled as original PPTX/PDF!)
   - `metadata_only` — Filename/URL/MIME observed, binary unavailable or cross-origin restricted
   - `file_unavailable` — Link expired or deleted upstream
   - `access_denied` — Platform refused download
   - `download_failed` — Transient network/fetch error after bounded retries
4. **Explicit Completeness & Provenance:** Every extracted conversation carries `extractionReport.completeness`:
   - `complete` — Top of conversation confirmed via platform sentinel or official export
   - `partial` — Stopped early, hit scroll safety limit, rate limit, or user cancellation
   - `unverified` — DOM extraction succeeded on visible nodes, but full scroll bounds could not be proven
5. **Forward/Backward Schema Migrations:** Every archive manifest carries `schemaVersion: "1.0.0"` with deterministic `migrateArchivePayload()` upgrades from `0.x` or Brain OS legacy `browser-chat-capture` payloads.

## Canonical Archive Directory Layout

```text
ai-session-archive/
  manifest.json              # ArchiveManifest (schemaVersion, exporterVersion, createdAt, stats, platforms)
  sources.json               # SourceDescriptor[] (platform, surface, origin, extractionMode)
  export-report.json         # ExportReport (totals, completeness counts, attachment recovery breakdown, warnings)
  checksums.sha256           # Standard SHA-256 checksum manifest for every file in the archive
  blobs/
    <aa>/<sha256>            # Content-addressable deduplicated binary files
  projects/
    <project-slug-or-default>/
      project.json           # NormalizedProject (id, platform, title, instructions, fileRefs)
      instructions.md        # Project system instructions (when exposed)
      files/                 # Project-level knowledge files / symlinks or refs
      conversations/
        <conversation-id>/
          conversation.json  # NormalizedConversation (full structured JSON)
          conversation.md    # Clean human-readable Markdown with YAML frontmatter
          messages.jsonl     # One NormalizedMessage JSON object per line (streaming-friendly for Brain OS!)
          branches.json      # ConversationBranchGraph (parent/child node map, active branch, edits/regens)
          citations.json     # NormalizedCitation[] (URLs, titles, evidence snippets)
          extraction-report.json
          attachments/       # Safe sanitized links or copies pointing to blob metadata
          artifacts/         # Versioned source files (React/HTML/SVG/code/docs) + revisions metadata
          media/             # Images, audio, video with recoveryStatus & voiceOrigin metadata
```

## Core Entities (`src/core/schema/types.ts`)

- `ArchiveManifest`
- `SourceDescriptor`
- `AccountScope` (opaque local hash only — NEVER emails/cookies/tokens!)
- `NormalizedProject`
- `NormalizedConversation`
- `ConversationBranchGraph` & `BranchNode`
- `NormalizedMessage` (id, parentId, branchId, siblingIndex, revisionOf, role, authorModel, createdAt, blocks, attachmentIds, artifactIds, citationIds, toolOutputs, visibleTaskProgress)
- `ContentBlock` (discriminated union: `text` | `markdown` | `code` | `table` | `math` | `heading` | `list` | `quote` | `thinking` | `tool_call` | `tool_result` | `citation_ref` | `image_ref` | `media_ref` | `artifact_ref` | `attachment_ref`)
- `NormalizedAttachment` (id, sha256, originalFilename, safeFilename, extension, mimeType, sizeBytes, sourceConversationId, sourceMessageId, origin: `uploaded` | `generated`, recoveryStatus, version, sourceUrlAllowlisted)
- `NormalizedArtifact` (id, title, kind: `react` | `html` | `svg` | `code` | `document` | `spreadsheet` | `presentation` | `diagram` | `canvas` | `other`, language, mimeType, currentRevision, revisions[])
- `NormalizedMedia` (audio/video/image metadata + `voiceOrigin?: "platform_native" | "local_tts" | "user_mic"`)
- `NormalizedCitation`
- `ExtractionJob` & `SyncCheckpoint`
- `ExtractionReport` & `AdapterDiagnosticReport`
