import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BRAIN_OS_POLICY,
  authorizeBridgeCommand,
  buildNativeMessagingHostManifest,
  isStrictLoopbackEndpoint,
  pushConversationToBrainOs,
  type BrainOsPermissionPolicy,
} from '@/core/bridge/brain-os-bridge';
import type { NormalizedConversation } from '@/core/schema';

describe('Brain OS Bridge Security & Scoped Permissions', () => {
  it('blocks non-loopback, remote, 0.0.0.0, credentialed & privileged-port URLs strictly', () => {
    expect(isStrictLoopbackEndpoint('http://127.0.0.1:11436')).toBe(true);
    expect(isStrictLoopbackEndpoint('http://0.0.0.0:11436')).toBe(false);
    expect(isStrictLoopbackEndpoint('https://evil.example.com:11436')).toBe(false);
    expect(isStrictLoopbackEndpoint('http://192.168.1.5:11436')).toBe(false);
    expect(isStrictLoopbackEndpoint('http://user:pass@127.0.0.1:11436')).toBe(false);
    expect(isStrictLoopbackEndpoint('http://127.0.0.1:80')).toBe(false);
  });

  it('denies all bridge commands by default and blocks prompt-injected untrusted document triggers', () => {
    const def = authorizeBridgeCommand(DEFAULT_BRAIN_OS_POLICY, {
      protocolVersion: '1.0.0',
      requestId: 'r1',
      operation: 'export_conversation',
      platform: 'chatgpt',
    });
    expect(def.allowed).toBe(false);

    const enabled: BrainOsPermissionPolicy = {
      ...DEFAULT_BRAIN_OS_POLICY,
      enabled: true,
      token: 'tok_0123456789abcdef',
    };

    const injected = authorizeBridgeCommand(enabled, {
      protocolVersion: '1.0.0',
      requestId: 'r2',
      operation: 'export_conversation',
      platform: 'chatgpt',
      originatedFromUntrustedDocument: true,
    });
    expect(injected.allowed).toBe(false);
    expect(injected.reason).toContain('untrusted');

    // Extraction permission does NOT grant external transfer or file import!
    const xferDenied = authorizeBridgeCommand(enabled, {
      protocolVersion: '1.0.0',
      requestId: 'r3',
      operation: 'export_conversation',
      platform: 'chatgpt',
      isExternalTransfer: true,
    });
    expect(xferDenied.allowed).toBe(false);

    const fileDenied = authorizeBridgeCommand(enabled, {
      protocolVersion: '1.0.0',
      requestId: 'r4',
      operation: 'export_conversation',
      platform: 'chatgpt',
      includesFiles: true,
    });
    expect(fileDenied.allowed).toBe(false);
  });

  it('pushes redacted payload to 127.0.0.1 with X-Brain-Token when authorized', async () => {
    const policy: BrainOsPermissionPolicy = {
      ...DEFAULT_BRAIN_OS_POLICY,
      enabled: true,
      token: 'tok_0123456789abcdef',
    };
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, session_id: 's1' }), { status: 200 }));
    const conv: NormalizedConversation = {
      id: 'c_push',
      platform: 'claude',
      title: 'Architecture Review',
      messages: [{ id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'Secret ' + 'sk' + '-1234567890abcdefghijklmno' + '' }] }],
    };

    const res = await pushConversationToBrainOs(policy, conv, { fetchImpl: mockFetch as unknown as typeof fetch });
    expect(res.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:11436/v1/capture/chat');
    expect((init.headers as Record<string, string>)['X-Brain-Token']).toBe('tok_0123456789abcdef');
    expect(String(init.body)).not.toContain('sk-1234567890');
    expect(String(init.body)).toContain('[REDACTED]');

    const manifest = buildNativeMessagingHostManifest('abcdef123456') as { name: string; allowed_origins: string[] };
    expect(manifest.name).toBe('com.brain_os.session_bridge');
    expect(manifest.allowed_origins[0]).toBe('chrome-extension://abcdef123456/');
  });
});
