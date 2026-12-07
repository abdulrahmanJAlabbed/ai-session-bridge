import { describe, expect, it } from 'vitest';
import {
  PLATFORM_REGISTRY,
  detectPlatformFromUrl,
  isAllowedAttachmentUrlForPlatform,
  isCapabilityAvailable,
  listPlatformsByPriority,
} from '@/core/capabilities/registry';

describe('Platform Capability Registry', () => {
  it('registers all 19 named AI platforms across Priorities 1-3 plus generic fallback', () => {
    const named = listPlatformsByPriority();
    expect(named.length).toBe(19);
    const p1 = named.filter((p) => p.priority === 1).map((p) => p.id);
    expect(p1).toEqual(['chatgpt', 'claude', 'gemini', 'grok']);
  });

  it('detects platform URLs accurately and isolates path-scoped platforms', () => {
    expect(detectPlatformFromUrl('https://chatgpt.com/c/abc-123')).toBe('chatgpt');
    expect(detectPlatformFromUrl('https://claude.ai/project/p_1')).toBe('claude');
    expect(detectPlatformFromUrl('https://gemini.google.com/app/xyz')).toBe('gemini');
    expect(detectPlatformFromUrl('https://x.com/i/grok?conversation=1')).toBe('grok');
    expect(detectPlatformFromUrl('https://x.com/home')).toBe('generic');
    expect(detectPlatformFromUrl('https://huggingface.co/chat/conversation/1')).toBe('huggingchat');
    expect(detectPlatformFromUrl('https://huggingface.co/models')).toBe('generic');
    expect(detectPlatformFromUrl('https://openrouter.ai/chat')).toBe('openrouter');
    expect(detectPlatformFromUrl('chrome://settings')).toBe('generic');
    expect(detectPlatformFromUrl('javascript:alert(1)')).toBe('generic');
  });

  it('honestly marks restricted voice injection and unsupported video generation', () => {
    expect(PLATFORM_REGISTRY.chatgpt.capabilities.nativeVoiceInjection).toBe('restricted_by_platform');
    expect(PLATFORM_REGISTRY.claude.capabilities.generateVideo).toBe('unsupported');
    expect(isCapabilityAvailable(PLATFORM_REGISTRY.claude.capabilities.generateVideo)).toBe(false);
    expect(isCapabilityAvailable(PLATFORM_REGISTRY.claude.capabilities.createArtifacts)).toBe(true);
  });

  it('enforces strict HTTPS attachment host allowlists and blocks unsafe data/credential URLs', () => {
    expect(isAllowedAttachmentUrlForPlatform('chatgpt', 'https://files.oaiusercontent.com/file-123.png')).toBe(true);
    expect(isAllowedAttachmentUrlForPlatform('chatgpt', 'https://evil.example.com/steal.png')).toBe(false);
    expect(isAllowedAttachmentUrlForPlatform('chatgpt', 'http://files.oaiusercontent.com/file-123.png')).toBe(false);
    expect(isAllowedAttachmentUrlForPlatform('chatgpt', 'https://user:pass@chatgpt.com/f.png')).toBe(false);
    expect(isAllowedAttachmentUrlForPlatform('claude', 'data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isAllowedAttachmentUrlForPlatform('claude', 'data:image/png;base64,iVBORw0KGgo=')).toBe(true);
  });
});
