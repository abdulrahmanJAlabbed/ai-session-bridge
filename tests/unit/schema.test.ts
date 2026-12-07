import { describe, expect, it } from 'vitest';
import {
  migrateLegacyCaptureToConversation,
  buildArchiveJsonSchema,
  validateConversation,
  validateArchiveManifest,
  isSafeArchiveRelativePath,
  RecoveryStatusSchema,
} from '@/core/schema';

describe('schema', () => {
  it('validates branched conversation with edits/regens', () => {
    const conv = {
      id: 'c1', platform: 'chatgpt', messages: [
        { id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
        { id: 'm2', role: 'assistant', parentId: 'm1', branchId: 'b1', siblingIndex: 0, revisionOf: 'm1', blocks: [{ type: 'text', text: 'hello' }] },
      ],
      branchGraph: { nodes: [{ id: 'n1', messageId: 'm1', children: ['n2'] }, { id: 'n2', parentId: 'n1', messageId: 'm2', children: [] }], activeBranchId: 'b1' },
    };
    const v = validateConversation(conv);
    expect(v.messages.length).toBe(2);
  });

  it('all 7 recovery statuses', () => {
    const statuses = ['original_recovered','reconstructed_from_text','visual_capture_only','metadata_only','file_unavailable','access_denied','download_failed'];
    for (const s of statuses) {
      expect(RecoveryStatusSchema.parse(s)).toBe(s);
    }
    expect(statuses.length).toBe(7);
  });

  it('path traversal rejection (incl. UNC backslash & dot segments)', () => {
    expect(isSafeArchiveRelativePath('a/b.txt')).toBe(true);
    expect(isSafeArchiveRelativePath('../x')).toBe(false);
    expect(isSafeArchiveRelativePath('/abs')).toBe(false);
    expect(isSafeArchiveRelativePath('\\\\server\\share\\x.txt')).toBe(false);
    expect(isSafeArchiveRelativePath('./x.txt')).toBe(false);
    expect(isSafeArchiveRelativePath('a\0b')).toBe(false);
    expect(isSafeArchiveRelativePath('C:\\x')).toBe(false);
  });

  it('legacy migration handles browser-chat-capture and v0 null blocks safely', () => {
    const out = migrateLegacyCaptureToConversation({ platform: 'chatgpt', url: 'https://chatgpt.com/c/1', title: 't', turns: [{ role: 'user', text: 'hi', timestamp: '2020' }] });
    expect(out.platform).toBe('chatgpt');
    expect(out.sourceUrl).toBe('https://chatgpt.com/c/1');

    const v0 = migrateLegacyCaptureToConversation({
      schemaVersion: '0.9',
      conversation: {
        platform: 'claude',
        messages: [{ role: 'assistant', text: 'recovered', blocks: null }],
      },
    });
    expect(v0.messages[0]?.blocks[0]).toEqual({ type: 'text', text: 'recovered' });
  });

  it('json schema contract', () => {
    const js = buildArchiveJsonSchema() as any;
    expect(js.$schema).toContain('2020-12');
    expect(js.required).toContain('id');
  });

  it('validate manifest enforces semver', () => {
    const m = validateArchiveManifest({ schemaVersion: '1.0.0', createdAt: 'now' });
    expect(m.schemaVersion).toBe('1.0.0');
    expect(() => validateArchiveManifest({ schemaVersion: 'not-semver', createdAt: 'now' })).toThrow();
  });
});
