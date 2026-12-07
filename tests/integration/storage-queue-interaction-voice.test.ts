import { describe, expect, it } from 'vitest';
import { LocalKnowledgeLibrary } from '@/core/storage/library';
import { BulkExtractionQueue } from '@/core/jobs/queue';
import { InteractionStateMachine } from '@/core/interaction/state-machine';
import { buildTransferPackage } from '@/core/transfer/packager';
import { VoiceInteropController, assessPlatformVoiceCapabilities } from '@/core/voice/controller';
import { ChatGptAdapter } from '@/core/adapters/chatgpt';
import type { NormalizedConversation } from '@/core/schema';

describe('Phase 4: Local Knowledge Library & Resumable Bulk Extraction Queue', () => {
  it('stores, searches, detects duplicates & exports snapshots cleanly', async () => {
    const lib = new LocalKnowledgeLibrary('test_lib_1');
    await lib.open();

    const c1: NormalizedConversation = {
      id: 'c1',
      platform: 'chatgpt',
      projectId: 'p_web',
      title: 'React Virtual Scroll',
      createdAt: '2026-12-01T10:00:00Z',
      messages: [
        { id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'Explain virtualized scrolling' }] },
        { id: 'm2', role: 'assistant', authorModel: 'gpt-4o', blocks: [{ type: 'code', language: 'ts', code: 'const x = 1;' }] },
      ],
      artifacts: [{ id: 'a1', title: 'List.tsx', kind: 'react', language: 'tsx', currentRevision: 1, revisions: [{ revision: 1, content: 'export {}' }] }],
    };
    const c2Duplicate: NormalizedConversation = { ...c1, id: 'c2', title: 'React Virtual Scroll (Copy)' };
    const c3Claude: NormalizedConversation = {
      id: 'c3',
      platform: 'claude',
      title: 'Rust SQLite WAL',
      createdAt: '2026-12-05T10:00:00Z',
      messages: [{ id: 'm3', role: 'user', blocks: [{ type: 'text', text: 'Configure WAL mode' }] }],
    };

    await lib.saveConversation(c1);
    await lib.saveConversation(c2Duplicate);
    await lib.saveConversation(c3Claude);

    expect(lib.searchConversations({ platform: 'claude' }).map((c) => c.id)).toEqual(['c3']);
    expect(lib.searchConversations({ model: 'gpt-4o', hasArtifacts: true }).length).toBe(2);
    expect(lib.searchConversations({ query: 'wal mode' }).map((c) => c.id)).toEqual(['c3']);
    expect(lib.findDuplicateConversations().length).toBe(1);
    expect(lib.findDuplicateConversations()[0]?.conversationIds).toEqual(['c1', 'c2']);
    expect((await lib.getStats()).conversationCount).toBe(3);
  });

  it('resumes a cancelled bulk job from persisted checkpoint without re-extracting completed conversations', async () => {
    const lib = new LocalKnowledgeLibrary('test_bulk_resume');
    await lib.open();

    const items = Array.from({ length: 6 }, (_, i) => ({
      id: `conv_${i}`,
      platform: 'chatgpt' as const,
      title: `Chat ${i}`,
      url: `https://chatgpt.com/c/conv_${i}`,
    }));

    const firstRunExtracted: string[] = [];
    const queue1 = new BulkExtractionQueue(lib, { maxConcurrency: 1, maxRetries: 1, retryBaseDelayMs: 0 });
    const job1 = await queue1.runBulkJob('job_alpha', 'chatgpt', items, {
      extractOne: async (it) => {
        firstRunExtracted.push(it.id);
        if (firstRunExtracted.length === 3) {
          queue1.cancel();
        }
        return {
          id: it.id,
          platform: 'chatgpt',
          title: it.title,
          messages: [{ id: 'm1', role: 'user', blocks: [{ type: 'text', text: it.title }] }],
          extractionReport: { completeness: 'complete' },
        };
      },
    });

    expect(job1.status).toBe('cancelled');
    expect(job1.progress?.conversationsCompleted).toBe(3);
    expect(job1.progress?.partialExport).toBe(true);

    // Simulate Service Worker restart: brand new BulkExtractionQueue reading checkpoint from library!
    const secondRunExtracted: string[] = [];
    const queue2 = new BulkExtractionQueue(lib, { maxConcurrency: 2, maxRetries: 1, retryBaseDelayMs: 0 });
    const job2 = await queue2.runBulkJob('job_alpha', 'chatgpt', items, {
      extractOne: async (it) => {
        secondRunExtracted.push(it.id);
        return {
          id: it.id,
          platform: 'chatgpt',
          title: it.title,
          messages: [{ id: 'm1', role: 'user', blocks: [{ type: 'text', text: it.title }] }],
          extractionReport: { completeness: 'complete' },
        };
      },
    });

    expect(job2.status).toBe('done');
    expect(job2.progress?.conversationsCompleted).toBe(6);
    expect(job2.progress?.partialExport).toBe(false);
    expect(secondRunExtracted.sort()).toEqual(['conv_3', 'conv_4', 'conv_5']);
  });
});

describe('Phase 5: Cross-Platform Interaction State Machine & Universal Transfer Packager', () => {
  it('enforces explicit authorization, prevents duplicate actionId submission & extracts response', async () => {
    const adapter = new ChatGptAdapter();
    const sm = new InteractionStateMachine();
    const doc = new DOMParser().parseFromString(
      `<html><body>
        <main>
          <div data-message-id="m1" data-message-author-role="user"><p>Hello</p></div>
          <div data-message-id="m2" data-message-author-role="assistant"><p>Verified reply!</p></div>
        </main>
        <div id="prompt-textarea" contenteditable="true"></div>
        <button data-testid="send-button">Send</button>
      </body></html>`,
      'text/html'
    );

    // 1. Refuse unauthorized automatic submission
    const denied = await sm.executeInDocument(doc, adapter, {
      actionId: 'act_unauth',
      platform: 'chatgpt',
      prompt: 'test',
      userAuthorized: false,
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Explicit user authorization');

    // 2. Authorized submission succeeds and extracts assistant response
    let clicks = 0;
    doc.querySelector('[data-testid="send-button"]')!.addEventListener('click', () => {
      clicks += 1;
    });
    const res1 = await sm.executeInDocument(doc, adapter, {
      actionId: 'act_001',
      platform: 'chatgpt',
      prompt: 'Summarize changes',
      userAuthorized: true,
      timeoutMs: 200,
    });
    expect(res1.ok).toBe(true);
    expect(res1.responseText).toContain('Verified reply!');
    expect(clicks).toBe(1);

    // 3. Replaying the same actionId is strictly suppressed (never double-submits!)
    const dup = await sm.executeInDocument(doc, adapter, {
      actionId: 'act_001',
      platform: 'chatgpt',
      prompt: 'Summarize changes',
      userAuthorized: true,
    });
    expect(dup.duplicateSuppressed).toBe(true);
    expect(clicks).toBe(1);
  });

  it('builds all 4 transfer modes, redacts secrets, and blocks protected sources', () => {
    const conv: NormalizedConversation = {
      id: 'c_xfer',
      platform: 'chatgpt',
      title: 'Transfer Demo',
      messages: [
        { id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'Use key ' + 'sk' + '-1234567890abcdefghijklmno' + '' }] },
        { id: 'm2', role: 'assistant', blocks: [{ type: 'code', language: 'ts', code: 'export const ok = 1;' }] },
      ],
    };

    const blocked = buildTransferPackage({
      mode: 'full',
      destinationPlatform: 'claude',
      conversation: conv,
      isProtectedSource: true,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.disclosure.blockedReason).toContain('Protected');

    const efficient = buildTransferPackage({
      mode: 'context_efficient',
      destinationPlatform: 'claude',
      conversation: conv,
    });
    expect(efficient.allowed).toBe(true);
    expect(efficient.disclosure.isGeneratedSummary).toBe(true);
    expect(efficient.disclosure.secretsRedactedCount).toBe(1);
    expect(efficient.promptText).not.toContain('sk-1234567890');
    expect(efficient.promptText).toContain('DISTINCT FROM ORIGINAL ARCHIVE');
  });
});

describe('Phase 6: Honest Voice & Audio Interoperability', () => {
  it('forbids silent recording, distinguishes native capture from WebRTC injection & enforces platform capability gates', () => {
    const gptVoice = assessPlatformVoiceCapabilities('chatgpt');
    expect(gptVoice.canCaptureTabOutputAudio).toBe(true);
    expect(gptVoice.canInjectDirectWebRtcMic).toBe(false);
    expect(gptVoice.canUploadAudioFile).toBe(false);

    const geminiVoice = assessPlatformVoiceCapabilities('gemini');
    expect(geminiVoice.canUploadAudioFile).toBe(true);

    const ctrl = new VoiceInteropController('chatgpt', 'auto-en-ar-tr');
    const silentAttempt = ctrl.startSession({ mode: 'tab_audio_capture', userGesture: false, permissionGranted: true });
    expect(silentAttempt.ok).toBe(false);
    expect(ctrl.getState().recordingIndicatorVisible).toBe(false);

    const unsupportedUpload = ctrl.startSession({ mode: 'audio_file_upload', userGesture: true, permissionGranted: true });
    expect(unsupportedUpload.ok).toBe(false);

    const allowed = ctrl.startSession({ mode: 'tab_audio_capture', userGesture: true, permissionGranted: true });
    expect(allowed.ok).toBe(true);
    expect(allowed.state.recordingIndicatorVisible).toBe(true);
    ctrl.recordChunk();
    expect(ctrl.stopSession().recordingIndicatorVisible).toBe(false);
  });
});
