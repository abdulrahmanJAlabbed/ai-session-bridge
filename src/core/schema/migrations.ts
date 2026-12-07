import { NormalizedConversationSchema } from './validators';
import type { NormalizedConversation } from './types';

export function migrateLegacyCaptureToConversation(payload: Record<string, unknown>): NormalizedConversation {
  // Brain OS browser-chat-capture: {platform, url, title, turns:[{role,text,timestamp?}]}
  if (payload && Array.isArray(payload.turns)) {
    const conv = {
      id: (typeof payload.id === 'string' && payload.id) || `conv_${Date.now()}`,
      platform: (typeof payload.platform === 'string' && payload.platform) || 'generic',
      title: typeof payload.title === 'string' ? payload.title : undefined,
      sourceUrl: typeof payload.url === 'string' ? payload.url : undefined,
      messages: (payload.turns as Array<Record<string, unknown>>).map((t, i) => ({
        id: (typeof t.id === 'string' && t.id) || `msg_${i}`,
        role: t.role === 'assistant' || t.role === 'system' || t.role === 'tool' ? t.role : 'user',
        createdAt: typeof t.timestamp === 'string' ? t.timestamp : undefined,
        blocks: [{ type: 'text' as const, text: typeof t.text === 'string' ? t.text : '' }],
      })),
      extractionReport: { completeness: 'unverified' as const, warnings: ['Migrated from legacy browser-chat-capture payload'] },
      rawMeta: { sourceUrl: payload.url, legacy: true },
    };
    return NormalizedConversationSchema.parse(conv) as NormalizedConversation;
  }
  // v0.x archive object: {schemaVersion:'0.x', conversation?}
  if (payload && payload.conversation && typeof payload.conversation === 'object') {
    const c = payload.conversation as Record<string, unknown>;
    const rawMsgs = Array.isArray(c.messages) ? (c.messages as Array<Record<string, unknown>>) : [];
    const conv = {
      id: (typeof c.id === 'string' && c.id) || `conv_${Date.now()}`,
      platform: (typeof c.platform === 'string' && c.platform) || (typeof payload.platform === 'string' && payload.platform) || 'generic',
      title: typeof c.title === 'string' ? c.title : undefined,
      sourceUrl: typeof c.sourceUrl === 'string' ? c.sourceUrl : undefined,
      messages: rawMsgs.map((m, i) => ({
        ...m,
        id: (typeof m.id === 'string' && m.id) || `msg_${i}`,
        role: m.role === 'assistant' || m.role === 'system' || m.role === 'tool' ? m.role : 'user',
        blocks: Array.isArray(m.blocks)
          ? m.blocks
          : [{ type: 'text' as const, text: typeof m.text === 'string' ? m.text : '' }],
      })),
      rawMeta: { legacy: true, v0: true },
    };
    return NormalizedConversationSchema.parse(conv) as NormalizedConversation;
  }
  // already v1
  return NormalizedConversationSchema.parse(payload) as NormalizedConversation;
}

export function buildArchiveJsonSchema(): object {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'NormalizedConversation',
    type: 'object',
    required: ['id','platform','messages'],
    properties: {
      id: { type: 'string' },
      platform: { type: 'string' },
      title: { type: 'string' },
      messages: { type: 'array' },
    },
  };
}
