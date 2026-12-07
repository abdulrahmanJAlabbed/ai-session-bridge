import type { NormalizedConversation, NormalizedProject } from '@/core/schema';
import type { PlatformId } from '@/core/capabilities/registry';
import { formatConversationMarkdown } from '@/core/archive/formatters';
import { redactSecrets } from '@/core/archive/security';

export type TransferMode = 'full' | 'context_efficient' | 'selected' | 'project';

export interface TransferRequest {
  mode: TransferMode;
  destinationPlatform: PlatformId;
  conversation: NormalizedConversation;
  project?: NormalizedProject;
  selectedMessageIds?: string[];
  selectedArtifactIds?: string[];
  redactSecretsBeforeTransfer?: boolean;
  isProtectedSource?: boolean;
}

export interface TransferDisclosure {
  sourcePlatform: string;
  destinationPlatform: PlatformId;
  mode: TransferMode;
  isGeneratedSummary: boolean;
  messageCountIncluded: number;
  artifactCountIncluded: number;
  attachmentNamesIncluded: string[];
  secretsRedactedCount: number;
  blockedReason?: string;
}

export interface PreparedTransferPackage {
  allowed: boolean;
  disclosure: TransferDisclosure;
  promptText: string;
}

/**
 * Universal Cross-Platform Conversation Transfer Packager (Section 10):
 * - Clearly distinguishes full raw transfers from generated context-efficient packages.
 * - Produces an explicit pre-transfer disclosure listing exact counts & attachments
 *   so the user authorizes before anything is transmitted to another AI provider.
 * - Hard-blocks protected sources from external transfer automatically.
 */
export function buildTransferPackage(req: TransferRequest): PreparedTransferPackage {
  const { conversation, destinationPlatform, mode } = req;

  if (req.isProtectedSource) {
    return {
      allowed: false,
      disclosure: {
        sourcePlatform: conversation.platform,
        destinationPlatform,
        mode,
        isGeneratedSummary: mode === 'context_efficient',
        messageCountIncluded: 0,
        artifactCountIncluded: 0,
        attachmentNamesIncluded: [],
        secretsRedactedCount: 0,
        blockedReason: 'Protected repository or private session cannot be transferred to an external AI provider.',
      },
      promptText: '',
    };
  }

  let includedMessages = conversation.messages;
  if (mode === 'selected' && req.selectedMessageIds && req.selectedMessageIds.length > 0) {
    const idSet = new Set(req.selectedMessageIds);
    includedMessages = conversation.messages.filter((m) => idSet.has(m.id));
  }

  let includedArtifacts = conversation.artifacts ?? [];
  if (mode === 'selected' && req.selectedArtifactIds) {
    const artSet = new Set(req.selectedArtifactIds);
    includedArtifacts = includedArtifacts.filter((a) => artSet.has(a.id));
  }

  const attachmentNames = (conversation.attachments ?? []).map((a) => a.originalFilename);
  let rawText = '';

  if (mode === 'full' || mode === 'selected') {
    const sliced: NormalizedConversation = {
      ...conversation,
      messages: includedMessages,
      artifacts: includedArtifacts,
    };
    rawText = [
      `[TRANSFERRED CONVERSATION — MODE: ${mode.toUpperCase()} | SOURCE: ${conversation.platform} -> DESTINATION: ${destinationPlatform}]`,
      'Note: Verbatim original archive excerpt below (not an AI summary).',
      '',
      formatConversationMarkdown(sliced),
    ].join('\n');
  } else if (mode === 'context_efficient') {
    const userGoals = includedMessages
      .filter((m) => m.role === 'user')
      .slice(0, 3)
      .map((m) => m.blocks.map((b) => ('text' in b ? b.text : 'markdown' in b ? b.markdown : '')).join(' ').trim())
      .filter(Boolean);
    const codeSnippets = includedMessages
      .flatMap((m) => m.blocks)
      .filter((b): b is Extract<typeof b, { type: 'code' }> => b.type === 'code')
      .slice(-4);
    const latestAssistant = [...includedMessages].reverse().find((m) => m.role === 'assistant');
    const latestText = latestAssistant
      ? latestAssistant.blocks
          .map((b) => ('text' in b ? b.text : 'markdown' in b ? b.markdown : ''))
          .join('\n')
          .trim()
          .slice(0, 1500)
      : '';

    rawText = [
      `[CONTEXT-EFFICIENT HANDOFF — GENERATED STRUCTURE (DISTINCT FROM ORIGINAL ARCHIVE)]`,
      `Source: ${conversation.platform} (${conversation.title ?? conversation.id}) -> Target: ${destinationPlatform}`,
      '',
      '## Objectives',
      ...userGoals.map((g) => `- ${g.slice(0, 280)}`),
      '',
      '## Latest Progress / Decisions',
      latestText || '(No assistant response recorded yet)',
      '',
      ...(codeSnippets.length > 0
        ? [
            '## Relevant Code Blocks',
            ...codeSnippets.map((c) => `\`\`\`${c.language ?? ''}\n${c.code}\n\`\`\``),
            '',
          ]
        : []),
      ...(includedArtifacts.length > 0
        ? [
            '## Referenced Artifacts',
            ...includedArtifacts.map((a) => `- ${a.title} (${a.kind}, rev ${a.currentRevision})`),
          ]
        : []),
    ].join('\n');
  } else if (mode === 'project') {
    const proj = req.project;
    rawText = [
      `[PROJECT TRANSFER PACKAGE | SOURCE: ${conversation.platform} -> DESTINATION: ${destinationPlatform}]`,
      `Project: ${proj?.title ?? conversation.projectId ?? 'Unnamed Project'}`,
      '',
      ...(proj?.instructions ? ['## Project Instructions', proj.instructions, ''] : []),
      ...(proj?.fileRefs?.length
        ? ['## Project Knowledge Files', ...proj.fileRefs.map((f) => `- ${f}`), '']
        : []),
      '## Conversation Context',
      formatConversationMarkdown({ ...conversation, messages: includedMessages, artifacts: includedArtifacts }),
    ].join('\n');
  }

  let secretsRedactedCount = 0;
  let finalPrompt = rawText;
  if (req.redactSecretsBeforeTransfer !== false) {
    const scrubbed = redactSecrets(rawText);
    finalPrompt = scrubbed.redacted;
    secretsRedactedCount = scrubbed.findingsCount;
  }

  return {
    allowed: true,
    disclosure: {
      sourcePlatform: conversation.platform,
      destinationPlatform,
      mode,
      isGeneratedSummary: mode === 'context_efficient',
      messageCountIncluded: includedMessages.length,
      artifactCountIncluded: includedArtifacts.length,
      attachmentNamesIncluded: attachmentNames,
      secretsRedactedCount,
    },
    promptText: finalPrompt,
  };
}
